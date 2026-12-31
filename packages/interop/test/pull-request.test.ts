import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyFileChange,
  changesetStats,
  checkPath,
  gitBlobId,
  PolicySchema,
  utf8,
} from '@invitedhands/protocol';
import {
  type PullFile,
  type PullFileSide,
  type PullRequestReading,
  pullRequestProblems,
} from '../src/index.ts';
import { assessPullRequest } from './helpers.ts';

/** Every pull request here is constructed. */

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

async function side(text: string, extra: Partial<PullFileSide> = {}): Promise<PullFileSide> {
  const content = utf8.encode(text);
  return { mode: '100644', id: await gitBlobId(text), size: content.length, content, ...extra };
}

const file = async (path: string, before: string | null, after: string | null): Promise<PullFile> => ({
  path,
  before: before === null ? null : await side(before),
  after: after === null ? null : await side(after),
});

function pull(files: PullFile[], extra: Partial<PullRequestReading> = {}): PullRequestReading {
  return {
    repo: { owner: 'octo-org', name: 'example', is_public: true, is_archived: false, is_disabled: false },
    number: 12,
    state: 'open',
    head_commit: HEAD,
    merge_base: BASE,
    changed_files: files.length,
    files,
    complete: true,
    ...extra,
  };
}

async function codes(reading: PullRequestReading): Promise<string[]> {
  const result = await assessPullRequest(reading);
  return result.checkable ? [] : result.problems.map((problem) => problem.code);
}

async function changeset(reading: PullRequestReading) {
  const result = await assessPullRequest(reading);
  assert.ok(result.checkable, JSON.stringify(result));
  return result.changeset;
}

test('an ordinary text change becomes a changeset that reproduces the exact files', async () => {
  const cases: [string, string | null, string | null][] = [
    ['src/a.ts', 'one\ntwo\nthree\n', 'one\n2\nthree\nfour\n'],
    ['src/new.ts', null, 'hello\n'],
    ['src/old.ts', 'gone\n', null],
    ['src/windows.ts', 'a\r\nb\r\n', 'a\r\nc\r\n'],
    ['src/bom.ts', '\ufeffx\n', '\ufeffy\n'],
    ['src/no-end.ts', 'x', 'x\n'],
    ['src/empty.ts', null, ''],
    ['docs/ünïcode.md', 'grün\n', 'grün 🌱\n'],
  ];
  const files = await Promise.all(cases.map(([path, before, after]) => file(path, before, after)));
  const change = await changeset(pull(files));
  assert.equal(change.baseline_commit, BASE);
  assert.equal(change.files.length, cases.length);
  for (const [index, [path, before, after]] of cases.entries()) {
    assert.equal(change.files[index]?.path, path);
    assert.equal(await applyFileChange(change.files[index]!, before), after);
  }
});

test('the changeset starts at the merge base', async () => {
  const mergeBase = 'c'.repeat(40);
  const files = [await file('a.md', 'x\n', 'y\n')];
  const result = await assessPullRequest(pull(files, { merge_base: mergeBase }));
  assert.ok(result.checkable);
  assert.equal(result.changeset.baseline_commit, mergeBase);
});

test('a renamed file is checked as one deleted and one added file', async () => {
  const change = await changeset(
    pull([await file('old.md', 'x\n', null), await file('new.md', null, 'x\n')]),
  );
  assert.deepEqual(
    change.files.map(({ path, op }) => [path, op]),
    [
      ['old.md', 'delete'],
      ['new.md', 'add'],
    ],
  );
});

test('a program file that keeps its permissions can be changed', async () => {
  const script = await file('bin/run.sh', 'echo 1\n', 'echo 2\n');
  script.before!.mode = '100755';
  script.after!.mode = '100755';
  assert.deepEqual(await codes(pull([script])), []);
});

test('a pull request that is not public, not open or in an archived repository is refused', async () => {
  const files = [await file('a.md', 'x\n', 'y\n')];
  const { repo } = pull(files);
  assert.deepEqual(await codes(pull(files, { repo: { ...repo, is_public: false } })), ['not_public']);
  assert.deepEqual(await codes(pull(files, { repo: { ...repo, is_archived: true } })), ['archived']);
  assert.deepEqual(await codes(pull(files, { repo: { ...repo, is_disabled: true } })), ['archived']);
  assert.deepEqual(await codes(pull(files, { state: 'closed' })), ['not_open']);
  assert.deepEqual(await codes(pull(files, { state: 'merged' })), ['not_open']);
});

test('submodules, links, unknown types and permission changes are each named, on either side', async () => {
  const plain = await side('x\n');
  const as = (mode: string): PullFileSide => ({ ...plain, mode });
  const cases: [string, PullFileSide | null, PullFileSide | null][] = [
    ['submodule', null, { mode: '160000', id: HEAD, size: null, content: null }],
    ['submodule', { mode: '160000', id: HEAD, size: null, content: null }, null],
    ['symlink', null, as('120000')],
    ['symlink', as('120000'), plain],
    ['unknown_file_type', plain, as('100600')],
    ['permissions', plain, as('100755')],
    ['permissions', as('100755'), plain],
    ['permissions', null, as('100755')],
    ['incomplete', null, null],
  ];
  for (const [code, before, after] of cases)
    assert.deepEqual(await codes(pull([{ path: 'lib/thing', before, after }])), [code]);
});

test('files that are not text are refused', async () => {
  const bytes = (...content: number[]): Uint8Array => Uint8Array.from(content);
  const raw = (content: Uint8Array): PullFileSide => ({
    mode: '100644',
    id: HEAD,
    size: content.length,
    content,
  });
  const binary = { path: 'logo.png', before: null, after: raw(bytes(0x89, 0x50, 0xff, 0xfe)) };
  const nul = { path: 'data.txt', before: null, after: raw(bytes(0x61, 0x00, 0x62)) };
  assert.deepEqual(await codes(pull([binary, nul])), ['not_text', 'not_text']);
  const lfs = await file(
    'model.txt',
    null,
    `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize 12\n`,
  );
  assert.deepEqual(await codes(pull([lfs])), ['git_lfs']);
});

test('content that is missing or belongs to another version is never accepted', async () => {
  const good = await file('a.md', 'x\n', 'y\n');
  assert.deepEqual(await codes(pull([{ ...good, after: { ...good.after!, content: null } }])), ['not_read']);
  assert.deepEqual(await codes(pull([{ ...good, before: { ...good.before!, content: null } }])), [
    'not_read',
  ]);
  const other = { ...good.after!, content: utf8.encode('z\n') };
  assert.deepEqual(await codes(pull([{ ...good, after: other }])), ['not_read']);
  assert.deepEqual(await codes(pull([await file('same.md', 'x\n', 'x\n')])), ['incomplete']);
});

test('a list that was cut short is refused', async () => {
  const files = [await file('a.md', 'x\n', 'y\n')];
  assert.deepEqual(await codes(pull(files, { complete: false })), ['incomplete']);
  assert.deepEqual(await codes(pull(files, { changed_files: 2 })), ['incomplete']);
  assert.deepEqual(await codes(pull([])), ['no_changes']);
});

test('more files than the limit are refused, even when the list was not supplied', async () => {
  const many = await Promise.all(Array.from({ length: 21 }, (_, i) => file(`f${i}.md`, null, 'x\n')));
  assert.deepEqual(await codes(pull(many)), ['too_many_files']);
  assert.deepEqual(await codes(pull([], { changed_files: 300, complete: false })), ['too_many_files']);
  assert.deepEqual(await codes(pull(many.slice(0, 20))), []);
});

test('the line limit counts the whole pull request', async () => {
  const text = (count: number): string => Array.from({ length: count }, (_, i) => `line ${i}`).join('\n');
  const halves = [await file('a.md', null, text(500)), await file('b.md', null, text(500))];
  assert.equal(changesetStats(await changeset(pull(halves))).lines, 1000);
  assert.deepEqual(await codes(pull([...halves, await file('c.md', null, 'x')])), ['too_many_lines']);
  assert.deepEqual(await codes(pull([await file('a.md', null, text(1001))])), ['too_many_lines']);
});

test('large files, long lines and scattered edits are named before the change format rejects them', async () => {
  const big = 'x\n'.repeat(262_145);
  const large = await file('big.txt', big, `${big}y`);
  large.after!.content = null;
  assert.deepEqual(
    pullRequestProblems(pull([large])).map(({ code }) => code),
    ['file_too_large'],
    'known before anything is downloaded',
  );
  // The size GitHub reports is not trusted on its own.
  const lying = await file('big.txt', 'x', big);
  lying.after!.size = 1;
  assert.deepEqual(await codes(pull([lying])), ['file_too_large']);
  assert.deepEqual(await codes(pull([await file('min.js', 'a', 'a'.repeat(10_001))])), ['long_line']);
  const every = (mark: string): string =>
    Array.from({ length: 402 }, (_, i) => (i % 2 ? `${mark}${i}` : `keep ${i}`)).join('\n');
  assert.deepEqual(await codes(pull([await file('a.ts', every('a'), every('b'))])), ['too_many_edits']);
});

test('a change over the size limit in bytes is refused', async () => {
  const wide = Array.from({ length: 60 }, (_, i) => `${i}`.padEnd(5_000, 'x')).join('\n');
  assert.deepEqual(await codes(pull([await file('wide.txt', null, wide)])), ['change_too_large']);
});

test('files that decide what runs or gets installed need a person', async () => {
  for (const path of ['.github/workflows/ci.yml', 'package.json', 'sub/AGENTS.md', 'uv.lock'])
    assert.deepEqual(await codes(pull([await file(path, 'x\n', 'y\n')])), ['protected_path'], path);
});

test('protected files are the same ones that the release gate protects everywhere', async () => {
  const policy = PolicySchema.parse({ version: 1, enabled: true, tasks: { types: ['documentation'] } });
  const paths = [
    'Makefile',
    'a/Dockerfile',
    'Dockerfile/notes.md',
    '.github/x.md',
    'docs/guide.md',
    'src/package.json',
    // Ordinary files whose names only look like the others.
    'src/app/app.config.ts',
    'src/license.ts',
    'docs/agents-overview.md',
  ];
  for (const path of paths) {
    const refused = (await codes(pull([await file(path, 'x\n', 'y\n')]))).includes('protected_path');
    assert.equal(refused, !checkPath(policy, path).allowed, path);
  }
});

test('hostile file names are refused and shown without invisible characters', async () => {
  const names = ['../up.md', '/etc/passwd', '.git/config', 'a\u202egpj.md', 'a\nb.md', 'con', 'a//b'];
  for (const path of names) {
    const result = await assessPullRequest(pull([await file(path, null, 'x\n')]));
    assert.ok(!result.checkable);
    assert.deepEqual(
      result.problems.map(({ code }) => code),
      ['unsafe_path'],
      path,
    );
    assert.doesNotMatch(result.problems[0]!.message, /[\n\u202e]/);
  }
});

test('two files that collide on some computers are refused', async () => {
  const collide = [await file('Readme.md', 'x\n', null), await file('README.md', null, 'x\n')];
  assert.deepEqual(await codes(pull(collide)), ['path_conflict']);
  const nested = [await file('docs', 'x\n', null), await file('docs/a.md', null, 'x\n')];
  assert.deepEqual(await codes(pull(nested)), ['path_conflict']);
});

test('every problem is listed at once, and the early check needs no contents', async () => {
  const link = await file('link', null, 'target');
  link.after!.mode = '120000';
  const image = { path: 'package.json', before: null, after: { ...(await side('{}')), content: null } };
  const reading = pull([link, image], { state: 'closed' });
  assert.deepEqual(
    pullRequestProblems(reading).map(({ code }) => code),
    ['not_open', 'symlink', 'protected_path'],
  );
  for (const { message } of pullRequestProblems(reading)) assert.match(message, /^[^\n]+\.$/);
  const ordinary = await file('a.md', 'x\n', 'y\n');
  ordinary.before!.content = null;
  ordinary.after!.content = null;
  assert.deepEqual(pullRequestProblems(pull([ordinary])), []);
});

test('the most expensive comparison stays cheap', async () => {
  const text = (mark: string): string => Array.from({ length: 60_000 }, (_, i) => `${mark}${i}`).join('\n');
  const files = await Promise.all(
    Array.from({ length: 20 }, (_, i) => file(`f${i}.txt`, text('a'), text('b'))),
  );
  const start = process.cpuUsage();
  assert.deepEqual(await codes(pull(files)), ['too_many_lines']);
  const { user, system } = process.cpuUsage(start);
  assert.ok((user + system) / 1000 < 3_000, `${(user + system) / 1000} ms of CPU`);
});
