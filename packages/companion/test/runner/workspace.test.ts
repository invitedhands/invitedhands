import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Computer } from '../../src/platform/index.ts';
import {
  collectChangeset,
  createStartFolder,
  createTempRoot,
  githubUrl,
  judgeRights,
  loadProject,
  type MemoryTree,
  namelessBase,
  type Rights,
  readRegular,
  sweepStaleRoots,
  TREE_LIMITS,
  whyNoStart,
  withheldPaths,
} from '../../src/workspace/index.ts';
import { planTree } from '../../src/workspace/listing.ts';
import { linkFile, linkFolder, NO_FILE_LINKS, NO_MODES, NO_PIPES, restoreEnvironment } from '../system.ts';
import { memory, plainRepo, type RawEntry, rawRepo, tempDir, textsOf, tree } from './helpers.ts';

const COMMIT = '1'.repeat(40);
const text = (content: string, mode: RawEntry['mode'] = '100644'): RawEntry => ({ mode, content });

async function load(repo: { url: string; commit: string }, limits = {}) {
  const project = await loadProject({ ...repo, limits, allow_this_computer: true });
  const reasons = Object.fromEntries(project.skipped.map(({ path, reason }) => [path, reason]));
  return { ...project, texts: await textsOf(project.tree), reasons };
}

test('only plain GitHub addresses are fetched, and file addresses only in a rehearsal', async () => {
  for (const url of [
    'http://github.com/a/b',
    'https://github.com.evil.example/a/b',
    'https://user:pass@github.com/a/b',
    'https://github.com/a/b/../../c',
    'https://github.com/a/..',
    'ssh://git@github.com/a/b',
    'ext::sh -c id',
    '--upload-pack=id',
    'file:///etc',
  ])
    await assert.rejects(loadProject({ url, commit: COMMIT }), /only https/, url);
  assert.equal(githubUrl({ owner: 'octo', name: 'demo.js' }), 'https://github.com/octo/demo.js');
  assert.throws(() => githubUrl({ owner: 'octo', name: '../x' }));
  assert.throws(() => githubUrl({ owner: '-oProxyCommand', name: 'x' }));
});

test('a commit becomes plain files, and which of them are programs is known', async (t) => {
  const repo = rawRepo(t, [
    ['a.txt', text('hello\n')],
    ['bin', { content: [['run.sh', text('#!/bin/sh\n', '100755')]] }],
    ['empty', text('')],
  ]);
  const { tree: project, texts, files, skipped } = await load(repo);
  assert.deepEqual(texts, { 'a.txt': 'hello\n', 'bin/run.sh': '#!/bin/sh\n', empty: '' });
  const walked = (await project.walk()).files;
  assert.deepEqual(
    ['a.txt', 'bin/run.sh'].map((path) => walked.get(path)!.executable),
    [false, true],
  );
  assert.equal(files.size, 3);
  assert.deepEqual(skipped, []);
});

test('links, submodules, Git metadata and escaping names are recorded and never part of the project', async (t) => {
  const repo = rawRepo(t, [
    ['.gitmodules', text('[submodule "x"]\n\tpath = sub\n\turl = https://example.com/x\n')],
    [
      '.git',
      { content: [['hooks', { content: [['post-checkout', text('#!/bin/sh\ntouch pwned\n', '100755')]] }]] },
    ],
    ['GIT~1', { content: [['config', text('[core]\n')]] }],
    ['..', { content: [['escaped.txt', text('x')]] }],
    ['../flat.txt', text('x')],
    ['/abs.txt', text('x')],
    ['home', text('/etc', '120000')],
    ['ok.txt', text('fine')],
    ['sub', { mode: '160000', content: COMMIT }],
    [Buffer.from([0x62, 0xff, 0x64]), text('x')],
    ['con.txt', text('x')],
    ['back\\slash', text('x')],
    ['new\nline', text('x')],
  ]);
  const { texts, reasons } = await load(repo);
  assert.deepEqual(Object.keys(texts), ['.gitmodules', 'ok.txt']);
  assert.equal(reasons.home, 'symlink');
  assert.equal(reasons.sub, 'submodule');
  assert.equal(Object.values(reasons).filter((reason) => reason === 'unsafe_path').length, 9);
});

test('nothing below a link gets into the project, also when there is a folder of the same name', async (t) => {
  const repo = rawRepo(t, [
    ['lib', text('/tmp', '120000')],
    ['lib', { content: [['evil.txt', text('x')]] }],
    ['ok.txt', text('fine')],
  ]);
  const { texts, reasons } = await load(repo);
  assert.deepEqual(texts, { 'ok.txt': 'fine' });
  assert.deepEqual(reasons, { lib: 'symlink', 'lib/evil.txt': 'case_collision' });
});

test('names that collide on a case-insensitive disk are all left out', async (t) => {
  const repo = rawRepo(t, [
    ['README.md', text('one')],
    ['Src', text('a file')],
    ['readme.md', text('two')],
    ['src', { content: [['x.js', text('x')]] }],
  ]);
  const { texts, reasons } = await load(repo);
  assert.deepEqual(texts, { Src: 'a file' });
  assert.deepEqual(reasons, {
    'README.md': 'case_collision',
    'readme.md': 'case_collision',
    'src/x.js': 'case_collision',
  });
});

test('repository hooks, filters, attributes and LFS pointers have no effect', async (t) => {
  const canary = join(tempDir(t), 'ran');
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 5\n`;
  const repo = plainRepo(t, {
    '.gitattributes': '* filter=evil diff=evil text eol=crlf ident\n*.bin filter=lfs\n',
    '.gitconfig': `[filter "evil"]\n\tsmudge = touch ${canary}\n`,
    'a.txt': 'one\ntwo $Id$\n',
    'big.bin': pointer,
  });
  writeFileSync(join(repo.dir, 'hooks/post-checkout'), `#!/bin/sh\ntouch ${canary}\n`, { mode: 0o755 });
  const { texts } = await load(repo);
  assert.deepEqual([texts['a.txt'], texts['big.bin']], ['one\ntwo $Id$\n', pointer]);
  assert.equal(existsSync(canary), false);
});

test("the person's own Git settings are not used for a repository on this computer", async (t) => {
  const canary = join(tempDir(t), 'ran');
  const home = tree(t, {
    '.gitconfig': `[url "file:///nonexistent/"]\n\tinsteadOf = file:///\n[credential]\n\thelper = "!touch ${canary}"\n[core]\n\tfsmonitor = "touch ${canary}"\n`,
  });
  restoreEnvironment((restore) => t.after(restore));
  Object.assign(process.env, { HOME: home, GIT_SSH_COMMAND: `touch ${canary}`, GIT_CONFIG_COUNT: '1' });
  Object.assign(process.env, { GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: home });
  const { texts } = await load(plainRepo(t, { 'a.txt': 'x' }));
  assert.deepEqual(texts, { 'a.txt': 'x' });
  assert.equal(existsSync(canary), false);
});

test('one oversized file is left out and named', async (t) => {
  const repo = plainRepo(t, { 'big.txt': 'x'.repeat(5000), 'small.txt': 'ok', 'c.txt': 'c' });
  const { texts, reasons } = await load(repo, { file_bytes: 1000 });
  assert.deepEqual(Object.keys(texts), ['c.txt', 'small.txt']);
  assert.deepEqual(reasons, { 'big.txt': 'too_large' });
});

const BASE = { 'a.txt': 'one\ntwo\n', 'b.bin': new Uint8Array([0, 1, 2]), 'src/c.js': 'c\n' };

test('edits, additions and deletions become one changeset that applies to exactly the same result', async () => {
  const before = memory(BASE);
  const after = memory({
    'a.txt': 'one\nTWO\n',
    'b.bin': BASE['b.bin'],
    'src/d.js': '\ufeffd\r\n',
    empty: '',
  });
  const collected = await collectChangeset(before, after, COMMIT);
  assert.ok(collected.kind === 'changed');
  assert.deepEqual(
    collected.changeset.files.map((file) => [file.path, file.op]),
    [
      ['a.txt', 'modify'],
      ['empty', 'add'],
      ['src/c.js', 'delete'],
      ['src/d.js', 'add'],
    ],
  );
  await before.apply(collected.changeset);
  assert.deepEqual(await collectChangeset(before, after, COMMIT), { kind: 'unchanged' });
  assert.equal((await textsOf(before))['src/d.js'], '\ufeffd\r\n');
});

test('a change with a file that nobody can read as text is refused, and names the file', async () => {
  const cases: [name: string, RegExp, Record<string, string | Uint8Array>][] = [
    ['new binary', /^x\.png: it is no text$/, { 'x.png': Buffer.from([137, 0]) }],
    ['changed binary', /^b\.bin: it is no text$/, { 'b.bin': Buffer.from([9, 0]) }],
    ['huge file', /^huge: it is too large$/, { huge: 'x\n'.repeat(400_000) }],
    ['long line', /^long: it has a line that is too long$/, { long: 'x'.repeat(20_000) }],
    [
      'bidi name',
      /: its name cannot be used \(contains control or invisible characters\)$/,
      { 'a\u202etxt': 'x' },
    ],
  ];
  for (const [name, expected, files] of cases) {
    const collected = await collectChangeset(memory(BASE), memory({ ...BASE, ...files }), COMMIT);
    assert.ok(collected.kind === 'refused', name);
    assert.match(collected.problems.join('\n'), expected, name);
  }
});

test('what could lead out of a folder of the person is never read', async (t) => {
  const cases: [name: string, RegExp, (dir: string) => void, missing?: string | false][] = [
    [
      'link to another file',
      /ELOOP|a\.txt: is a symbolic link/,
      (dir) => linkFile(t, '/etc/passwd', join(dir, 'a.txt')),
      NO_FILE_LINKS,
    ],
    [
      'named pipe',
      /a\.txt: is a named pipe/,
      (dir) => execFileSync('mkfifo', [join(dir, 'a.txt')]),
      NO_PIPES,
    ],
    ['folder', /a\.txt: is not a regular file/, (dir) => mkdirSync(join(dir, 'a.txt'))],
  ];
  for (const [name, expected, change, missing] of cases) {
    if (missing) {
      t.diagnostic(`${name} left out: ${missing}`);
      continue;
    }
    const folder = tree(t, {});
    change(folder);
    await assert.rejects(readRegular(folder, 'a.txt'), expected, name);
  }
  const outside = tree(t, { 'a.txt': 'private' });
  const folder = tree(t, { 'b.txt': 'mine' });
  linkFolder(outside, join(folder, 'dir'));
  await assert.rejects(readRegular(folder, 'dir/a.txt'), /not a plain directory/);
  assert.equal(String(await readRegular(folder, 'b.txt')), 'mine');
  await assert.rejects(readRegular(folder, 'b.txt', 3), /larger than 3 bytes/);
});

test('a new file must not have a name that some systems take for one that is already there', async () => {
  const there = memory({ 'docs/\u00c9.md': 'x\n', 'Stra\u00dfe/a.md': 'x\n' });
  const nothing: MemoryTree = memory({});
  for (const path of ['docs/\u00e9.md', 'STRASSE/A.md', 'docs/\u00c9.md/x.md']) {
    const collected = await collectChangeset(nothing, memory({ [path]: 'y\n' }), COMMIT);
    assert.ok(collected.kind === 'changed');
    await assert.rejects(there.apply(collected.changeset), /already exists|not a plain directory/, path);
  }
});

test('a file that was left out is found in a change, whatever its letters look like', async () => {
  const files = { 'Vendor/x.js': 'x\n', 'claude.md': 'x\n', 'src/ok.js': 'x\n' };
  const collected = await collectChangeset(memory({}), memory(files), COMMIT);
  assert.ok(collected.kind === 'changed');
  assert.deepEqual(withheldPaths(collected.changeset, ['CLAUDE.md', 'vendor']).sort(), [
    'Vendor/x.js',
    'claude.md',
  ]);
});

test('temporary folders are private and removed even when files inside resist', async (t) => {
  const base = tempDir(t);
  const root = await createTempRoot(base);
  if (!NO_MODES) assert.equal(lstatSync(root.path).mode & 0o777, 0o700);
  const outside = tree(t, { 'stays.txt': 'x' });
  const locked = await root.directory('locked');
  writeFileSync(join(locked, 'x'), 'x');
  linkFolder(outside, join(locked, 'link'));
  chmodSync(locked, 0o000);
  await root.dispose();
  assert.deepEqual(readdirSync(base), []);
  assert.deepEqual(readdirSync(outside), ['stays.txt'], 'only the link is removed');
});

test('the folder in which an assistant starts is empty, names nobody and has no home folder in it', async (t) => {
  const on = (platform: NodeJS.Platform, env: Record<string, string>): Computer => ({ platform, env });
  // Also when the person has their temporary files in their own folder.
  assert.equal(namelessBase(on('linux', { TMPDIR: '/home/annalena/tmp' })), '/tmp');
  assert.equal(namelessBase(on('darwin', {})), '/tmp');
  const windows = { USERPROFILE: 'C:\\Users\\Annalena', PROGRAMDATA: 'D:\\ProgramData' };
  assert.equal(namelessBase(on('win32', windows)), 'D:\\ProgramData');
  assert.equal(namelessBase(on('win32', { PROGRAMDATA: 'relative' })), 'C:\\ProgramData');

  const start = await createStartFolder();
  assert.deepEqual(readdirSync(start.path), []);
  if (!NO_MODES) assert.equal(lstatSync(dirname(start.path)).mode & 0o777, 0o700);
  assert.equal(await whyNoStart(start.path), null);
  await start.dispose();
  assert.equal(existsSync(dirname(start.path)), false);

  const place = tempDir(t);
  mkdirSync(join(place, 'above', 'home'), { recursive: true });
  mkdirSync(join(place, 'home'));
  assert.match((await whyNoStart(join(place, 'above')))!, /not empty/);
  assert.match((await whyNoStart(join(place, 'home'), join(place, 'home')))!, /home folder is inside/);
  assert.match((await whyNoStart(join(place, 'home'), join(place, 'home', 'not-there')))!, /inside/);
  assert.equal(await whyNoStart(join(place, 'home'), join(place, 'above', 'home')), null);
});

test('no assistant starts in a folder that has the home folder in it, and that folder does not stay', async (t) => {
  const ours = (): string[] => readdirSync(namelessBase()).filter((name) => name.startsWith('invitedhands-'));
  const before = new Set(ours());
  const made: string[] = [];
  // The folder gets its name by chance, so the home folder of this test moves into it.
  t.mock.method(os, 'homedir', () => {
    const [name] = ours().filter(
      (one) => !before.has(one) && existsSync(join(namelessBase(), one, 'project')),
    );
    made.push(join(namelessBase(), name!));
    return join(made[0]!, 'project');
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await assert.rejects(createStartFolder(), /home folder is inside/);
  assert.equal(made.length, 1);
  assert.equal(existsSync(made[0]!), false);
});

test('a file of a kind that nobody knows is left out and named', () => {
  const entry = (mode: string, name: string) => ({
    ...{ mode, is_blob: true, oid: 'a'.repeat(40), size: 1 },
    path: Buffer.from(name),
  });
  const { files, skipped } = planTree([entry('100644', 'a.txt'), entry('060000', 'disk')], TREE_LIMITS);
  assert.deepEqual([...files.keys()], ['a.txt']);
  assert.deepEqual(
    skipped.map(({ path, detail }) => [path, detail]),
    [['disk', 'unsupported file mode 060000']],
  );
});

test('folders of a crashed run are swept, folders of others are not', async (t) => {
  const base = tempDir(t);
  const live = await createTempRoot(base);
  const make = (name: string, marker: string | null): void => {
    mkdirSync(join(base, name));
    if (marker !== null) writeFileSync(join(base, name, '.invitedhands-temp.json'), marker);
  };
  const dead = Number(execFileSync(process.execPath, ['-p', 'process.pid']).toString());
  const marker = (pid: number, created_at = Date.now()): string =>
    JSON.stringify({ owner: 'invitedhands', pid, created_at });
  make('invitedhands-crashed', marker(dead));
  make('invitedhands-old', marker(process.pid, Date.now() - 48 * 3600_000));
  make('invitedhands-running', marker(process.ppid));
  make('invitedhands-unmarked', null);
  make('invitedhands-forged', '{"owner":"someone"}');
  make('other-crashed', marker(dead));
  linkFolder(tree(t, { '.invitedhands-temp.json': marker(dead) }), join(base, 'invitedhands-link'));
  utimesSync(join(base, 'invitedhands-unmarked'), 0, 0);
  const removed = await sweepStaleRoots(base);
  assert.deepEqual(removed.map((path) => path.slice(base.length + 1)).sort(), [
    'invitedhands-crashed',
    'invitedhands-old',
  ]);
  await live.dispose();
});

const ME = 'S-1-5-21-1-2-3-1001';
const answer = (owner: string, aces = `(A;OICI;FA;;;${ME})(A;OICI;FA;;;SY)`, attributes = 16): string =>
  `${ME}\r\n${attributes}\r\nO:${owner}D:PAI${aces}\r\n`;

/** Windows as far as these functions ask it. */
const windowsRights = (tell: (path: string) => string | null, onLock = (_folder: string) => {}): Rights => ({
  platform: 'win32',
  async powershell(script, path) {
    if (!script.includes('SetAccessControl')) return tell(path);
    onLock(path);
    return '';
  },
});

test('only what belongs to this account and is open to nobody else counts as private', () => {
  assert.deepEqual(judgeRights(answer(ME)), { ours: true, private: true });
  assert.deepEqual(judgeRights(answer('BA')), { ours: true, private: true });
  assert.deepEqual(judgeRights(answer(ME, '(A;OICIID;0x1200a9;;;BU)')), { ours: true, private: false });
  assert.deepEqual(judgeRights(answer('S-1-5-21-9-9-9-1002')), { ours: false, private: false });
  assert.deepEqual(judgeRights(answer(ME, undefined, 16 + 1024)), { ours: false, private: false });
  for (const strange of ['', answer(ME, '(XA;;FA;;;WD;(x))'), answer(ME, 'NO_ACCESS_CONTROL')])
    assert.equal(judgeRights(strange).private, false, strange);
});

test('on Windows the start folder is closed to others, and nothing starts where that cannot be shown', async () => {
  const locked: string[] = [];
  const good = windowsRights(
    () => answer(ME),
    (folder) => locked.push(folder),
  );
  const start = await createStartFolder(good);
  assert.deepEqual(locked, [dirname(start.path)]);
  assert.equal(await whyNoStart(start.path, os.homedir(), good), null);
  for (const told of [answer('S-1-5-21-9-9-9-1002'), answer(ME, '(A;;FA;;;WD)'), null]) {
    const bad = windowsRights(() => told);
    assert.match((await whyNoStart(start.path, os.homedir(), bad))!, /other users/);
    await assert.rejects(createStartFolder(bad), /other users/);
  }
  await start.dispose();
  const planted = windowsRights(
    () => answer(ME),
    (folder) => writeFileSync(join(folder, 'CLAUDE.md'), 'x'),
  );
  await assert.rejects(createStartFolder(planted), /something was put into/);
});

test('on Windows the sweep removes only folders that belong to this account and are no links', async (t) => {
  const base = tempDir(t);
  const dead = Number(execFileSync(process.execPath, ['-p', 'process.pid']).toString());
  for (const name of ['ours', 'foreign', 'foreign-marker', 'junction', 'unknown']) {
    mkdirSync(join(base, `invitedhands-${name}`));
    writeFileSync(
      join(base, `invitedhands-${name}`, '.invitedhands-temp.json'),
      JSON.stringify({ owner: 'invitedhands', pid: dead, created_at: Date.now() }),
    );
  }
  const other = 'S-1-5-21-9-9-9-1002';
  const rights = windowsRights((path) => {
    if (path.includes('unknown')) return null;
    if (path.endsWith('invitedhands-foreign') || /foreign-marker.\./.test(path)) return answer(other);
    return answer(ME, undefined, path.endsWith('junction') ? 1040 : 16);
  });
  const removed = await sweepStaleRoots(base, Date.now(), rights);
  assert.deepEqual(
    removed.map((path) => basename(path)),
    ['invitedhands-ours'],
  );
  assert.equal(readdirSync(base).length, 4);
});

test('a folder in use never looks left behind', async (t) => {
  const base = tempDir(t);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1000 });
  const root = await createTempRoot(base);
  t.mock.timers.tick(48 * 3600_000);
  const marker = JSON.parse(readFileSync(join(root.path, '.invitedhands-temp.json'), 'utf8'));
  assert.ok(marker.created_at > 47 * 3600_000);
  await root.dispose();
});

test('folders that differ only in case collide like files do', () => {
  const entry = (name: string) => ({
    ...{ mode: '100644', is_blob: true, oid: 'a'.repeat(40), size: 1 },
    path: Buffer.from(name),
  });
  const { files, skipped } = planTree(['a/b', 'A/c', 'd/e/f', 'd/E/g', 'd/h'].map(entry), TREE_LIMITS);
  assert.deepEqual([...files.keys()], ['d/h']);
  assert.deepEqual(
    skipped.map(({ path, reason }) => [path, reason]),
    ['a/b', 'A/c', 'd/e/f', 'd/E/g'].map((path) => [path, 'case_collision']),
  );
});

test('very many entries with one name do not take much longer each than a few', () => {
  const entries = Array.from({ length: 20_000 }, (_, index) => ({
    ...{ mode: '100644', is_blob: true, oid: 'a'.repeat(40), size: 1 },
    path: Buffer.from([...index.toString(2).padStart(15, '0')].map((bit) => 'a\uff21'[Number(bit)]).join('')),
  }));
  const started = performance.now();
  const { files, skipped } = planTree(entries, TREE_LIMITS);
  assert.deepEqual([files.size, skipped.length], [0, 20_000]);
  // Copying the list for each entry took seconds.
  assert.ok(performance.now() - started < 1500);
});
