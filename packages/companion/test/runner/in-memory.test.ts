import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { type TestContext, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { buildFileChange, type Changeset, URI } from '@invitedhands/protocol';
import { createClaudeCodeAdapter } from '../../src/adapters/index.ts';
import type { AgentAdapter } from '../../src/contracts.ts';
import { changeBetween } from '../../src/own/pull-change.ts';
import {
  collectChangeset,
  isBinaryAsset,
  loadProject,
  MemoryTree,
  MissingCommit,
  type Tree,
} from '../../src/workspace/index.ts';
import { readPack } from '../../src/workspace/pack.ts';
import { restoreEnvironment } from '../system.ts';
import {
  type Fake,
  type FakeConfig,
  GIT_ENV,
  installFake,
  memory,
  PROJECT,
  plainRepo,
  type RawEntry,
  rawRepo,
  sharedRepo,
  tempDir,
  testConfig,
  textsOf,
} from './helpers.ts';
import { EDITS, finished, run } from './job-helpers.ts';

/** The project only in memory: read without the Git program, whatever somebody put into the repository. */

const text = (content: string | Uint8Array, mode: RawEntry['mode'] = '100644'): RawEntry => ({
  mode,
  content,
});
const COMMIT = '1'.repeat(40);
const local = { allow_this_computer: true };

/** Names, links and folders that somebody can put into a repository, and that no program should follow. */
const HOSTILE: [string | Uint8Array, RawEntry][] = [
  ['.git', { content: [['config', text('[core]\n')]] }],
  ['..', { content: [['escaped.txt', text('x')]] }],
  ['../flat.txt', text('x')],
  ['/abs.txt', text('x')],
  ['README.md', text('one')],
  ['Src', text('a file')],
  ['big.txt', text('x'.repeat(5000))],
  ['bin', { content: [['run.sh', text('#!/bin/sh\n', '100755')]] }],
  ['empty', text('')],
  ['home', text('/etc', '120000')],
  ['lib', text('/tmp', '120000')],
  ['lib', { content: [['evil.txt', text('x')]] }],
  ['new\nline', text('x')],
  ['picture.png', text(new Uint8Array([0, 255, 1]))],
  ['readme.md', text('two')],
  ['src', { content: [['x.js', text('x')]] }],
  ['sub', { mode: '160000', content: COMMIT }],
  [Buffer.from([0x62, 0xff, 0x64]), text('x')],
];

/** What `HOSTILE` has and nobody gets. */
const SKIPPED = [
  'case_collision "README.md"',
  'case_collision "lib/evil.txt"',
  'case_collision "readme.md"',
  'case_collision "src/x.js"',
  'submodule "sub"',
  'symlink "home"',
  'symlink "lib"',
  'too_large "big.txt"',
  'unsafe_path "../escaped.txt"',
  'unsafe_path "../flat.txt"',
  'unsafe_path ".git/config"',
  'unsafe_path "/abs.txt"',
  'unsafe_path "b\u00ffd"',
  'unsafe_path "new\\nline"',
];

async function contentOf(project: Tree): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const [path, { executable }] of (await project.walk()).files)
    found[path] = `${executable} ${(await project.read(path)).toString('hex')}`;
  return found;
}

test('whatever somebody put into the repository, only plain files are in the project, and the rest is named', async (t) => {
  const asked = { ...rawRepo(t, HOSTILE), ...local, limits: { file_bytes: 1000 } };
  const {
    tree: project,
    files,
    skipped,
    published,
  } = await loadProject({
    ...asked,
    published: ['README.md', 'picture.png', 'bin', 'none/x'],
  });
  const text = (content: string | Buffer, executable = false): string =>
    `${executable} ${Buffer.from(content as string).toString('hex')}`;
  const expected = {
    Src: text('a file'),
    'bin/run.sh': text('#!/bin/sh\n', true),
    empty: text(''),
    'picture.png': text(Buffer.from([0, 255, 1])),
  };
  assert.deepEqual(await contentOf(project), expected);
  assert.deepEqual([...files.keys()], Object.keys(expected));
  assert.deepEqual(skipped.map(({ path, reason }) => `${reason} ${JSON.stringify(path)}`).sort(), SKIPPED);
  assert.deepEqual(
    [...published],
    [
      ['README.md', 'one'],
      ['picture.png', null],
      ['bin', null],
      ['none/x', null],
    ],
  );
});

test('files that Git sends only as differences arrive as they are, and only those that were asked for', async (t) => {
  // Many versions of one long text.
  const lines = Array.from({ length: 400 }, (_, index) => `line ${index} ${(index * 7919) % 1000}`);
  const alike = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [
      `docs/${index}.md`,
      lines.with(index * 9, `changed ${index}`).join('\n'),
    ]),
  );
  const repo = plainRepo(t, { ...alike, 'a/b/c/d.txt': 'deep\n' });
  execFileSync('git', ['--git-dir', repo.dir, 'repack', '-adfq', '--depth=20'], { env: GIT_ENV });
  const all = await loadProject({ ...repo, ...local });
  assert.deepEqual(await textsOf(all.tree), { ...alike, 'a/b/c/d.txt': 'deep\n' });
  const only = (path: string): boolean => path.startsWith('docs/1');
  const some = await loadProject({ ...repo, ...local, only });
  assert.deepEqual([...some.files], [...all.files], 'the others are listed all the same');
  assert.deepEqual(Object.keys(await textsOf(some.tree)), Object.keys(alike).filter(only).sort());
});

test('the newest version of a file is read next to an older version of the project', async (t) => {
  const repo = plainRepo(t, { 'rules.yml': 'old\n', 'a.txt': 'x' });
  const git = (...args: string[]): string =>
    execFileSync('git', ['--git-dir', repo.dir, ...args], { env: GIT_ENV, encoding: 'utf8' }).trim();
  const next = plainRepo(t, { 'rules.yml': 'new\n' });
  git('fetch', '-q', next.dir, 'main:next');
  git('symbolic-ref', 'HEAD', 'refs/heads/next');
  const { tree: project, published } = await loadProject({ ...repo, ...local, published: ['rules.yml'] });
  assert.equal(published.get('rules.yml'), 'new\n');
  assert.equal(String(await project.read('rules.yml')), 'old\n');
});

test('what is too large, missing or stopped ends the download with a reason', async (t) => {
  const repo = plainRepo(t, { 'big.txt': 'x'.repeat(5000), 'small.txt': 'ok', 'c/c.txt': 'c' });
  const load = (over: object, commit = repo.commit) => loadProject({ ...repo, ...local, commit, ...over });
  const git = (id: string): string =>
    execFileSync('git', ['--git-dir', repo.dir, 'rev-parse', id], { encoding: 'utf8' }).trim();
  await Promise.all([
    assert.rejects(load({ limits: { files: 2 } }), /more than 2 files/),
    assert.rejects(load({ limits: { total_bytes: 100 } }), /limit 100/),
    assert.rejects(load({ limits: { download_bytes: 50 } }), /more than 0 MB to download, which is too much/),
    // `whole.ts` knows by this that a version is gone for good.
    assert.rejects(load({}, COMMIT), { constructor: MissingCommit, commit: COMMIT }),
    assert.rejects(load({}, git(`${repo.commit}^{tree}`)), /no such commit/),
    assert.rejects(load({ signal: AbortSignal.abort() }), /cancelled/),
    assert.rejects(load({ limits: { wall_clock_ms: 0 } }), /took too long/),
    assert.rejects(load({ url: 'https://github.com.evil.example/a/b' }), /only https/),
  ]);
});

/** Bytes that do not get smaller on the way. */
const heavy = (): Buffer => randomBytes(200_000);

test('without binary assets a project full of them fits, and everything else is as careful as before', async (t) => {
  const repo = {
    ...rawRepo(t, [
      ['README.md', text('hello\n')],
      ['big.txt', text('x'.repeat(5000))],
      ['home', text('/etc', '120000')],
      ['icon.PNG', text(heavy())],
      ['level.glb', text(heavy())],
      ['main.gd', text('extends Node\n')],
      ['model.glb', text('the same words\n')],
      ['notes.md', text('the same words\n')],
      ['readme.md', text('two')],
      ['rules.bin', text('published\n')],
      ['run.exe', text(heavy(), '100755')],
      ['song.wav', text(heavy())],
      ['tune.WAV', text('x')],
      ['Tune.wav', text('y')],
    ]),
    ...local,
    limits: { download_bytes: 100_000, file_bytes: 1000 },
    published: ['rules.bin', 'big.txt', 'level.glb.none'],
  };
  const with_them = loadProject({ ...repo, limits: { download_bytes: 100_000 } });
  await assert.rejects(with_them, /which is too much/);
  const found = await loadProject({ ...repo, skip_binary: true, with_newest: true });
  const expected = {
    'main.gd': 'extends Node\n',
    'notes.md': 'the same words\n',
    'rules.bin': 'published\n',
  };
  assert.deepEqual(await textsOf(found.tree), expected);
  assert.deepEqual(await textsOf(found.newest!.tree), expected);
  assert.deepEqual([...found.files.keys()], Object.keys(expected));
  assert.deepEqual(
    found.skipped.map(({ path, reason }) => `${reason} ${path}`).sort(),
    [
      'binary_asset icon.PNG',
      'binary_asset level.glb',
      'binary_asset model.glb',
      'binary_asset run.exe',
      'binary_asset song.wav',
      'case_collision README.md',
      'case_collision readme.md',
      'symlink home',
      // Both are left out for what they are, before anybody compares their names.
      'binary_asset Tune.wav',
      'binary_asset tune.WAV',
      'too_large big.txt',
    ].sort(),
  );
  assert.deepEqual([...found.skipped_ids.keys()].sort(), found.skipped.map(({ path }) => path).sort());
  assert.deepEqual(
    [...found.published],
    [
      ['rules.bin', 'published\n'],
      ['big.txt', null],
      ['level.glb.none', null],
    ],
  );
  const only = (path: string): boolean => path === 'main.gd';
  const some = await loadProject({ ...repo, skip_binary: true, only });
  assert.deepEqual([...some.files], [...found.files], 'the others are listed all the same');
  assert.deepEqual(Object.keys(await textsOf(some.tree)), ['main.gd']);
});

test('binary assets are known by how their names end', () => {
  for (const path of ['a.glb', 'b/c.Png', '.bin', 'x.tar.gz']) assert.ok(isBinaryAsset(path), path);
  for (const path of ['a.gltf', 'a.obj', 'a.stl', 'a.dat'])
    assert.ok(!isBinaryAsset(path), `${path} is often text`);
  for (const path of ['a.gd', 'png', 'a.png/readme', 'a.png.import', 'a.tscn', 'a.svg'])
    assert.ok(!isBinaryAsset(path), path);
});

test('files are asked for in several requests, which share one limit for the download', async (t) => {
  const many = Object.fromEntries(
    Array.from({ length: 4100 }, (_, index) => [`${index}.gd`, `${randomBytes(32).toString('hex')}\n`]),
  );
  const repo = { ...plainRepo(t, many), ...local, skip_binary: true };
  assert.equal((await loadProject(repo)).files.size, 4100);
  // The folders and the first request for files fit, all of it together does not.
  await assert.rejects(loadProject({ ...repo, limits: { download_bytes: 300_000 } }), /which is too much/);
  await assert.rejects(loadProject({ ...repo, limits: { files: 4099 } }), /more than 4099 files/);
});

test('a pull request that changes a binary asset says so, and one that leaves it alone says nothing', async (t) => {
  const load = (files: Record<string, string>) =>
    loadProject({ ...plainRepo(t, files), ...local, skip_binary: true });
  const before = await load({ 'a.gd': 'one\n', 'kept.png': 'k', 'changed.png': 'c', 'gone.png': 'g' });
  const after = await load({ 'a.gd': 'two\n', 'kept.png': 'k', 'changed.png': 'C', 'new.png': 'n' });
  const found = await changeBetween(before, after);
  assert.ok('not_shown' in found);
  assert.deepEqual(
    found.changeset?.files.map(({ path }) => path),
    ['a.gd'],
  );
  assert.deepEqual(found.not_shown, [
    { path: 'changed.png', why: 'it is a binary file' },
    { path: 'new.png', why: 'it is a binary file' },
    { path: 'gone.png', why: 'it is a binary file, and it is deleted' },
  ]);
});

test('a file that was asked for and did not come is not called too large', async (t) => {
  const repo = plainRepo(t, { 'a.txt': 'hello\n', 'b.txt': 'there\n' });
  await asGitHub(t, (body) => {
    const args = ['-c', 'uploadpack.allowFilter=true', '-c', 'uploadpack.allowAnySHA1InWant=true'];
    const env = { ...GIT_ENV, GIT_PROTOCOL: 'version=2' };
    // One of the two files is left out of the request, so the answer lacks it.
    const input = body.includes('filter blob:limit') ? body.replace(/0032want [0-9a-f]{40}\n/, '') : body;
    return new Response(
      execFileSync('git', [...args, 'upload-pack', '--stateless-rpc', repo.dir], { env, input }),
    );
  });
  const url = 'https://github.com/org/project';
  await assert.rejects(
    loadProject({ url, commit: repo.commit, skip_binary: true }),
    /not complete: a file is missing/,
  );
});

test('a file that can no longer be shown is named and not called deleted', async (t) => {
  const load = (files: Record<string, string>) =>
    loadProject({ ...plainRepo(t, files), ...local, limits: { file_bytes: 100 } });
  const before = await load({ 'a.gd': 'one\n', 'grows.txt': 'small\n' });
  const after = await load({ 'a.gd': 'two\n', 'grows.txt': 'x'.repeat(200) });
  const found = await changeBetween(before, after);
  assert.ok('not_shown' in found);
  assert.deepEqual(
    found.changeset?.files.map(({ path }) => path),
    ['a.gd'],
  );
  assert.deepEqual(found.not_shown, [{ path: 'grows.txt', why: 'it is too large' }]);
});

/** A repository as GitHub would send it. */
async function asGitHub(t: TestContext, answer: (body: string) => Response | Promise<Response>) {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  const asked: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init = {}) => {
    asked.push({ url: String(url), init });
    return answer(String(init.body));
  };
  return asked;
}

test('GitHub is asked without a login, at one address, and no other address is followed', async (t) => {
  const repo = plainRepo(t, { 'a.txt': 'hello\n' });
  const url = 'https://github.com/org/project';
  // In pieces of a few bytes, because an answer can break anywhere.
  const inPieces = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7));
        controller.close();
      },
    });
  const asked = await asGitHub(t, (body) => {
    const args = ['-c', 'uploadpack.allowFilter=true', 'upload-pack', '--stateless-rpc', repo.dir];
    const env = { ...GIT_ENV, GIT_PROTOCOL: 'version=2' };
    return new Response(inPieces(execFileSync('git', args, { env, input: body })));
  });
  const { tree: project } = await loadProject({ url, commit: repo.commit, published: [] });
  assert.equal(String(await project.read('a.txt')), 'hello\n');
  assert.equal(asked.length, 2);
  for (const { url: address, init } of asked) {
    assert.equal(address, `${url}.git/git-upload-pack`);
    assert.equal(init.redirect, 'manual');
    assert.ok(!Object.keys(init.headers!).some((name) => /authorization|cookie/i.test(name)));
  }
  for (const [status, why] of [
    [301, /moved/],
    [401, /no public project/],
    [404, /no public project/],
    [429, /limiting requests/],
    [500, /answered 500/],
  ] as const) {
    await asGitHub(t, () => new Response(null, { status, headers: { location: 'https://evil.example/' } }));
    await assert.rejects(loadProject({ url, commit: repo.commit }), why);
  }
  for (const [said, why] of [
    ['0020ERR too bad', /ended too early/],
    ['0010ERR too bad\n', /too bad$/],
    ['nonsense', /a length is missing/],
    ['0000', /no pack/],
    ['', /no pack/],
    ['000dpackfile\n000c\x03too bad', /could not download the commit: too bad$/],
    // What a stranger says goes to a terminal. Only plain signs of it do.
    ['0017ERR \x1b[2Jno\u202e\x07 way\n', /could not download the commit: \[2Jno {2}way$/],
  ] as const) {
    await asGitHub(t, () => new Response(said));
    await assert.rejects(loadProject({ url, commit: repo.commit }), why);
  }
});

// ---------------------------------------------------------------- a pack that somebody made by hand

const number = (value: number): number[] =>
  value > 127 ? [(value & 127) | 128, ...number(Math.floor(value / 128))] : [value];
const part = (kind: number, content: Uint8Array, { says = content.length, back = [] as number[] } = {}) => {
  const first = (kind << 4) | (says & 15);
  const more = Math.floor(says / 16);
  return Buffer.from([
    ...(more > 0 ? [first | 128, ...number(more)] : [first]),
    ...back,
    ...deflateSync(content),
  ]);
};
function packOf(parts: Buffer[], count = parts.length): Buffer {
  const head = Buffer.from([...Buffer.from('PACK'), 0, 0, 0, 2, 0, 0, 0, count]);
  const body = Buffer.concat([head, ...parts]);
  return Buffer.concat([body, createHash('sha1').update(body).digest()]);
}
const ROOM = { objects: 10, object_bytes: 1000, unpacked_bytes: 5000 };

test('a pack counts only when every byte of it fits, and it cannot take more memory than it may', async () => {
  const base = part(3, Buffer.from('hello world'));
  const patch = (steps: number[], from = 11, to = 5): Buffer =>
    part(6, Buffer.from([...number(from), ...number(to), ...steps]), { back: [base.length] });
  const read = async (parts: Buffer[], count?: number) =>
    [...(await readPack(packOf(parts, count), ROOM)).values()].map(({ data }) => String(data));
  assert.deepEqual(await read([base, patch([0x90, 5])]), ['hello world', 'hello'], 'control: a copy');
  assert.deepEqual(
    await read([base, patch([2, 72, 105], 11, 2)]),
    ['hello world', 'Hi'],
    'control: new text',
  );

  const wrong: Record<string, [RegExp, Buffer[], number?]> = {
    'a copy from behind the end': [/leads outside/, [base, patch([0x91, 9, 5])]],
    'a copy that is longer than the result': [/leads outside/, [base, patch([0x90, 9])]],
    'a result that is not filled': [/not complete/, [base, patch([0x90, 3])]],
    'a step without a meaning': [/step is unknown/, [base, patch([0, 0x90, 5])]],
    'new text that is not there': [/leads outside/, [base, patch([5, 72])]],
    'a base of another size': [/does not fit/, [base, patch([0x90, 5], 12)]],
    'a base that is not there': [/not there/, [part(6, Buffer.from([11, 5, 0x90, 5]), { back: [9] })]],
    'a base by its name, which nobody asked for': [/damaged|not there/, [part(7, Buffer.from('x'))]],
    'a kind that does not exist': [/not there/, [part(5, Buffer.from('x'))]],
    'less than it says': [/another size/, [part(3, Buffer.from('x'), { says: 5 })]],
    'more than it says': [/another size|damaged/, [part(3, Buffer.from('xxxxx'), { says: 1 })]],
    'one part more than there is': [/ends too early|damaged/, [base], 2],
    'one part less than there is': [/left over/, [base, base], 1],
    'far too many': [/more than 10 parts/, [base], 200],
    'a part that is too large': [/more than 1000 bytes/, [part(3, Buffer.alloc(1001))]],
    'a result that is too large': [/more than 1000 bytes/, [base, patch([0x90, 5], 11, 1001)]],
    'too much together': [
      /more than 0 MB in all, which is too much/,
      Array.from({ length: 6 }, (_, index) => part(3, Buffer.alloc(999, index))),
    ],
  };
  for (const [name, [why, parts, count]] of Object.entries(wrong))
    await assert.rejects(read(parts, count), why, name);
  const damaged = packOf([base]);
  damaged[14]! ^= 1;
  await assert.rejects(readPack(damaged, ROOM), /checksum/);
});

test('folders that name each other again and again do not grow into endless files', async (t) => {
  const git = (args: string[], input: Uint8Array | string = ''): string =>
    execFileSync('git', args, { env: { ...GIT_ENV, GIT_DIR: repo.dir }, input })
      .toString()
      .trim();
  const repo = plainRepo(t, { 'a.txt': 'x' });
  let id = git(['rev-parse', `${repo.commit}^{tree}`]);
  const wrap = (names: string[]): void => {
    const lines = names.map((name) =>
      Buffer.concat([Buffer.from(`40000 ${name}\0`), Buffer.from(id, 'hex')]),
    );
    id = git(['hash-object', '-w', '-t', 'tree', '--stdin'], Buffer.concat(lines));
  };
  // Ten folders in each of nine levels are a billion files, in less than three thousand bytes.
  for (let level = 0; level < 9; level++) wrap(Array.from({ length: 10 }, (_, index) => `${index}`));
  const bomb = git(['commit-tree', id, '-m', 'x']);
  const started = performance.now();
  await assert.rejects(loadProject({ ...repo, ...local, commit: bomb }), /too many folders|more than/);
  assert.ok(performance.now() - started < 10_000);
});

// ---------------------------------------------------------------- jobs

test('no file of the project is on this computer during a job whose assistant gets it from our functions', async (t) => {
  const mark = '// a line of this project\n';
  const marked = (files: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [path, mark + text]));
  const { 'package.json': settings, ...rest } = PROJECT;
  const files = { ...marked(rest), 'package.json': settings };
  const repo = sharedRepo(files);
  const temp = tempDir(t);
  restoreEnvironment((restore) => t.after(restore));
  Object.assign(process.env, { TMPDIR: temp, TEMP: temp, TMP: temp });
  const folders = new Set<string>();
  const found = new Set<string>();
  const look = (): void => {
    for (const name of readdirSync(temp, { recursive: true }).map(String)) {
      // Folders of the test itself, with the log of the job and with the notes of the made up assistant.
      if (name.startsWith('hands-test-')) continue;
      folders.add(name.split(sep)[0]!);
      // A file can be gone again before it is read.
      const text = attempt(() => readFileSync(join(temp, name), 'utf8')) ?? '';
      if (text.includes(mark.trim())) found.add(name);
    }
  };
  /** Looks all the time while the assistant works. */
  const watched = (fake: Fake): AgentAdapter => {
    const adapter = createClaudeCodeAdapter({ test_executable: fake.executable });
    return {
      ...adapter,
      start: (job) => {
        const timer = setInterval(look, 20);
        const started = adapter.start(job);
        return { ...started, result: started.result.finally(() => clearInterval(timer)).finally(look) };
      },
    };
  };
  const fakeOf = (config: FakeConfig): Fake => installFake(tempDir(t), 'claude', config);
  const options = { config: testConfig({ roles: ['implementer', 'correctness'] }) };
  const writer = fakeOf({ edits: marked(EDITS) });
  const written = await run(t, { repo, adapter: watched(writer), options });
  const { changeset } = finished(written.result);
  assert.deepEqual(
    changeset?.files.map((file) => file.path),
    Object.keys(EDITS),
  );
  const reader = fakeOf({});
  const read = await run(t, {
    ...{ repo, options, role: 'correctness', adapter: watched(reader) },
    ...(changeset ? { changeset } : {}),
  });
  assert.equal(finished(read.result).predicate.verdict, 'pass');
  for (const fake of [writer, reader]) {
    assert.ok(
      fake.asked().some(({ text }) => text.includes(mark.trim())),
      'the assistant did read the project',
    );
    assert.deepEqual(fake.calls()[0]!.found, [], 'and it starts in an empty folder');
  }
  assert.ok(folders.size >= 2, 'each start of the assistant had a folder, and they were looked through');
  assert.deepEqual([...found], []);
});

function attempt<T>(ask: () => T): T | null {
  try {
    return ask();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- changes

const BEFORE = {
  'a.txt': 'one\ntwo\n',
  'b.bin': new Uint8Array([0, 1, 2]),
  'src/c.js': 'c\n',
  'x.sh': 'x\n',
};

test('a change goes into a copy and not into the project, and one that does not fit changes nothing', async () => {
  const before = (): MemoryTree =>
    new MemoryTree(
      Object.entries(BEFORE).map(([path, content]) => [
        path,
        { bytes: Buffer.from(content), executable: path === 'x.sh' },
      ]),
    );
  const changeTo = async (
    files: Record<string, string | Uint8Array>,
    from: Record<string, string | Uint8Array> = BEFORE,
  ) => {
    const collected = await collectChangeset(memory(from), memory(files), COMMIT);
    assert.ok(collected.kind === 'changed', JSON.stringify(collected));
    return collected.changeset;
  };
  const after = { 'a.txt': 'one\n2\n', 'b.bin': BEFORE['b.bin'], 'new/d.js': 'd\n', 'x.sh': 'y\n' };
  const good = await changeTo(after);
  const project = before();
  const edited = project.copy();
  await edited.apply(good);
  assert.deepEqual(await contentOf(project), await contentOf(before()), 'a copy is a project of its own');
  assert.equal(String(await edited.read('a.txt')), 'one\n2\n');
  assert.equal((await edited.walk()).files.get('x.sh')!.executable, true);
  const collected = await collectChangeset(project, edited, COMMIT);
  assert.deepEqual(collected.kind === 'changed' && collected.changeset, good, 'and it is found again');

  const added = (path: string): Promise<Changeset> => changeTo({ ...BEFORE, [path]: 'x\n' });
  const other = { ...BEFORE, 'a.txt': 'another\n' };
  const wrong: Record<string, Changeset> = {
    'another text': await changeTo({ ...other, 'a.txt': 'more\n' }, other),
    'a file that is not there': await changeTo(BEFORE, { ...BEFORE, 'gone.txt': 'x\n' }),
    'a file that is there': renamed(await added('q.txt'), 'a.txt'),
    'the same name in capitals': renamed(await added('q.txt'), 'A.TXT'),
    'a folder in capitals': renamed(await added('q.txt'), 'SRC/d.js'),
    'below a file': renamed(await added('q.txt'), 'a.txt/b'),
    'a folder with this name': renamed(await added('q.txt'), 'src'),
  };
  for (const [name, changeset] of Object.entries(wrong)) {
    await assert.rejects(project.apply(changeset), name);
    assert.deepEqual(await contentOf(project), await contentOf(before()), `${name} changes nothing`);
  }
  // One file fits and the other does not.
  const both = await changeTo(
    { ...other, 'a.txt': 'more\n', 'src/c.js': 'C\n' },
    { ...other, 'src/c.js': BEFORE['src/c.js'] },
  );
  await assert.rejects(project.apply(both), /does not match its blob id/);
  assert.deepEqual(await contentOf(project), await contentOf(before()));
});

const renamed = (changeset: Changeset, path: string): Changeset => ({
  ...changeset,
  files: changeset.files.map((file) => ({ ...file, path })),
});

test('only the answer of the protocol says that a commit is gone, not words like it', async (t) => {
  const line = (text: string): string => `${(text.length + 5).toString(16).padStart(4, '0')}${text}\n`;
  let text = '';
  await asGitHub(t, () => new Response(`${line(text)}0000`));
  const load = () => loadProject({ url: 'https://github.com/a/b', commit: COMMIT });
  text = `ERR upload-pack: not our ref ${COMMIT}`;
  await assert.rejects(load(), { constructor: MissingCommit, commit: COMMIT });
  for (const other of [
    `ERR proxy: not our ref ${COMMIT}`,
    'ERR upload-pack: not our ref',
    'ERR not our ref',
  ]) {
    text = other;
    await assert.rejects(load(), (error: Error) => !(error instanceof MissingCommit), other);
  }
});

test('two new files of one change cannot spell their folder in two ways', async () => {
  const files = await Promise.all(['x/a', 'X/b'].map((path) => buildFileChange(path, null, 'x\n')));
  const change: Changeset = {
    schema: URI.candidate,
    baseline_commit: COMMIT,
    files: files.map((one) => one!),
  };
  await assert.rejects(new MemoryTree([]).apply(change), /letter case|already exists/);
});
