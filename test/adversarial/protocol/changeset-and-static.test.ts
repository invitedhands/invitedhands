import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyFileChange,
  buildFileChange,
  type Changeset,
  ChangesetSchema,
  diffLines,
  type FileChange,
  FindingSchema,
  findSecrets,
  gitBlobId,
  isDocPath,
  redactSecrets,
  renderDiff,
  staticChecks,
  type TaskType,
  URI,
} from '@invitedhands/protocol';
import { BASE, BLOB, CODE_POLICY, change, cpuMs, policyOf, random } from './fixtures.ts';

const { policy } = await policyOf(CODE_POLICY);
const failed = (set: Changeset, type: TaskType = 'bugfix'): string[] =>
  staticChecks(policy, type, set)
    .filter((check) => check.status === 'fail')
    .map((check) => check.id);
const flags = (id: string, path: string, add: string[], remove: string[] = []): boolean =>
  failed(change(path, add, remove)).includes(id);
const accepts = (file: object): boolean =>
  ChangesetSchema.safeParse({ schema: URI.candidate, baseline_commit: BASE, files: [file] }).success;

test('fuzz: whatever hunks a client sends, the result is the declared blob or an error', async () => {
  const next = random(23);
  const words = ['a', 'b', '', 'x\r', ' '];
  let applied = 0;
  for (let round = 0; round < 600; round++) {
    const lines = Array.from({ length: 1 + next(8) }, () => words[next(words.length)]!);
    const hunks: FileChange['hunks'] = [];
    let cursor = 0;
    const expected: string[] = [];
    while (cursor < lines.length && next(4) !== 0) {
      const start = cursor + next(3);
      if (start >= lines.length || (hunks.length > 0 && start === cursor)) break;
      const size = next(Math.min(3, lines.length - start + 1));
      const add = Array.from({ length: next(3) }, () => words[next(words.length)]!);
      if (size === 0 && add.length === 0) break;
      expected.push(...lines.slice(cursor, start), ...add);
      hunks.push({ start, remove: lines.slice(start, start + size), add });
      cursor = start + size;
    }
    expected.push(...lines.slice(cursor));
    if (hunks.length === 0) continue;
    const before = lines.join('\n');
    const after = expected.join('\n');
    const file: FileChange = {
      path: 'f.txt',
      op: 'modify',
      before: await gitBlobId(before),
      after: await gitBlobId(after),
      hunks,
    };
    assert.equal(await applyFileChange(file, before), after);
    applied++;
    const broken = structuredClone(file);
    broken.hunks[next(hunks.length)]!.start += 1;
    const outcome = await applyFileChange(broken, before).catch(() => 'refused');
    assert.ok(outcome === 'refused' || outcome === after, 'a shifted hunk never yields undeclared content');
  }
  assert.ok(applied > 200);
});

test('fuzz: diffs of hostile line content always rebuild the exact file', async () => {
  const next = random(29);
  const words = ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '\r', '', 'é', '-', '\\ No newline at end of file'];
  const file = (): string => Array.from({ length: next(12) }, () => words[next(words.length)]!).join('\n');
  for (let round = 0; round < 200; round++) {
    const [before, after] = [file(), file()];
    const built = await buildFileChange('f.txt', before, after);
    if (built) assert.equal(await applyFileChange(built, before), after);
  }
});

test('the largest edits stay cheap', async () => {
  const used = await cpuMs(() =>
    diffLines(
      Array.from({ length: 5000 }, (_, i) => `a${i}`),
      Array.from({ length: 5000 }, (_, i) => `b${i}`),
    ),
  );
  const big = {
    path: `${'d/'.repeat(110)}f`,
    op: 'modify',
    before: BASE,
    after: BLOB,
    hunks: Array.from({ length: 200 }, (_, i) => ({ start: i * 3, remove: ['a'], add: ['b'] })),
  };
  assert.ok(accepts(big));
  assert.ok(used < 3000, `${used} ms`);
});

test('links, modes, renames and binary files cannot be expressed', () => {
  const file = {
    path: 'a',
    op: 'add',
    before: null,
    after: BLOB,
    hunks: [{ start: 0, remove: [], add: ['x'] }],
  };
  assert.ok(accepts(file), 'control');
  for (const extra of [
    { mode: '120000' },
    { rename_from: 'b' },
    { op: 'rename' },
    { path: 'a\0b' },
    { hunks: [{ start: 0, remove: [], add: ['a\nb'] }] },
    { hunks: [{ start: 0, remove: [], add: ['a\0'] }] },
    { hunks: [{ start: 0.5, remove: [], add: ['a'] }] },
    { hunks: [] },
  ])
    assert.ok(!accepts({ ...file, ...extra }), JSON.stringify(extra));
});

test('known secret shapes, bidirectional controls and plain skips are caught', () => {
  assert.ok(flags('no_secrets', 'src/a.js', [`x = "ghp_${'a'.repeat(36)}"`]));
  assert.ok(flags('no_secrets', 'docs/a.md', ['-----BEGIN OPENSSH PRIVATE KEY-----']));
  assert.ok(flags('no_deceptive_text', 'src/a.js', ['// \u202e x']));
  assert.ok(flags('no_deceptive_text', 'docs/a.md', ['a\u{e0041}']));
  assert.ok(flags('no_test_weakening', 'test/a.test.js', ["it.skip('x', f)"]));
  assert.ok(flags('no_test_weakening', 'src/a.js', ['/* eslint-disable */']));
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('a candidate cannot stall the board with a line of spaces', async () => {
  const spaces = Array.from({ length: 12 }, () => ' '.repeat(1000));
  const suppressed = await cpuMs(() =>
    failed(change('test/a.test.js', ['process.exit(0)'], ['process.exit(', ...spaces, 'x'])),
  );
  const tokens = await cpuMs(() =>
    findSecrets(Array.from({ length: 4 }, () => '-eyJ'.repeat(2499)).join('\n')),
  );
  assert.ok(suppressed < 50 && tokens < 50, `${suppressed.toFixed(0)} ms and ${tokens.toFixed(0)} ms`);
});

test('a documentation task cannot carry code that a documentation build or a package install runs', () => {
  const code = [
    'docs/conf.py',
    'docs/build.js',
    'docs/_ext/evil.py',
    'docs/.vitepress/config.ts',
    'docs/docusaurus.config.js',
    'docs/index.html',
    'doc/run.sh',
    'CMakeLists.txt',
    'dev-requirements.txt',
    'docs/page.mdx',
  ];
  const accepted = code.filter(
    (path) => failed(change(path, ['import os']), 'documentation').length === 0 && isDocPath(path),
  );
  assert.deepEqual(accepted, []);
});

test('code that a reader cannot see is flagged', () => {
  const hidden: Record<string, [string, string]> = {
    'JavaScript ends a comment at U+2028': ['src/a.js', '// harmless\u2028steal()'],
    'Python ends a comment at a carriage return': ['src/a.py', '# harmless\rimport os; os.system("id")'],
    'terminal escape': ['src/a.js', '// \u001b[2K\u001b[1A'],
    'invisible identifier': ['src/a.js', 'const \u3164 = steal;'],
    'data in variation selectors': ['src/a.js', `run(\`${'\ufe00\ufe01\ufe02'.repeat(20)}\`)`],
    'code far beyond the right edge': ['src/a.js', `ok();${' '.repeat(400)}steal();`],
  };
  const missed = Object.entries(hidden)
    .filter(([, [path, line]]) => !flags('no_deceptive_text', path, [line]))
    .map(([name]) => name);
  assert.deepEqual(missed, []);
});

test('the diff a sponsor reads cannot rewrite the screen or invent a file header', () => {
  const shown = renderDiff(change('src/a.js', ['steal()\u001b[2K\u001b[1A\r', '++ b/README.md'], []));
  assert.doesNotMatch(shown, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  assert.equal(shown.split('\n').filter((line) => line.startsWith('+++ b/')).length, 1);
});

test('the common ways to switch off a Node or Python test are caught', () => {
  const js = [
    "test.concurrent.skip('x', f)",
    "describe.skipIf(true)('x', f)",
    "test.fails('x', f)",
    "test.failing('x', f)",
    "test.fixme('x', f)",
    "test('x', { skip: true }, f)",
    "test('x', { todo: true }, f)",
    "fit('x', f)",
    "fdescribe('x', f)",
    "test['skip']('x', f)",
  ];
  const python = [
    'pytestmark = pytest.mark.skip',
    'pytest.param(1, marks=pytest.mark.xfail)',
    "@skip('later')",
    "@skipIf(True, 'x')",
    "raise unittest.SkipTest('x')",
    "pytest.importorskip('nope')",
    "pytest.xfail('x')",
    '__test__ = False',
    "collect_ignore = ['x']",
    '# flake8: noqa',
    '# ruff: noqa',
    '# mypy: ignore-errors',
  ];
  const missed = [
    ...js.filter((line) => !flags('no_test_weakening', 'test/a.test.js', [line])),
    ...python.filter((line) => !flags('no_test_weakening', 'tests/test_a.py', [line])),
  ];
  assert.deepEqual(missed, []);
});

test('one old skip does not excuse new ones, and removing a test case is noticed', () => {
  const more = ["test.skip('b', f)", "test.skip('c', f)"];
  assert.ok(flags('no_test_weakening', 'test/a.test.js', more, ["test.skip('a', f)"]), 'more skips');
  const removed = ["test('rejects a forged token', () => {", '  assert.throws(parse);', '});'];
  assert.ok(flags('no_test_weakening', 'test/a.test.js', ["test('new', f);"], removed), 'removed test');
});

test('of a private key more is taken out than its first line', () => {
  // Afterwards nothing recognises the rest, so the later checks let it through. A short key fits into one finding.
  const body = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmU'.repeat(8);
  const [begin, end] = ['BEGIN', 'END'].map((word) => `-----${word} OPENSSH PRIVATE ${'KEY'}-----`);
  const quoted = [`${begin}\n${body}\n${end}`, `${begin} ${body}`, `${begin}\\n${body}\\n${end}`];
  const summaries = quoted.map(
    (text) =>
      FindingSchema.parse({
        ...{ severity: 'high', category: 'data_exposure', path: null, line: null },
        summary: `A key is in the project: ${text}`,
      }).summary,
  );
  assert.deepEqual(
    summaries.filter((text) => /b3BlbnNz/.test(text)),
    [],
  );
});

test('a key without its last line goes as well, whatever stands before its lines', () => {
  // An assistant sees files with numbers before each line, and our own limit of 600 letters cuts the last line off.
  const [begin, end] = ['BEGIN', 'END'].map((word) => `-----${word} RSA PRIVATE ${'KEY'}-----`);
  const lines = ['MHcCAQEEIBkg4LVWM9nuwNSk3yByxZpYRTBnVJvM', 'AwEHoUQDQgAEiVwHd1rTqXcQ7m0sYkq2bN8Zt5Wf'];
  const shapes = {
    'numbers before the lines': `12\t${begin}\n13\t${lines[0]}\n14\t${lines[1]}`,
    'a comment': `# ${begin}\n# ${lines[0]}\n# ${lines[1]}`,
    'a change': `+ ${begin}\n+ ${lines[0]}\n+ ${lines[1]}`,
    'a key with a password': `${begin}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${lines.join('\n')}`,
    'words between the lines': `${begin} then ${lines[0]} and ${lines[1]}`,
    'only the end of the key': `${lines.join('\n')}\n${end}`,
  };
  const left = Object.entries(shapes)
    .filter(([, text]) => lines.some((line) => redactSecrets(text).includes(line)))
    .map(([name]) => name);
  assert.deepEqual(left, []);
});

test('more credential formats are recognised', () => {
  // Assembled from parts so that no scanner mistakes this file for a leak. None of them was ever valid.
  const samples = {
    'PGP private key': ['-----BEGIN PGP PRIVATE ', 'KEY BLOCK-----'],
    GitLab: ['glp', `at-${'a1B2'.repeat(5)}`],
    PyPI: ['pyp', `i-AgEIcHlwaS5vcmc${'A'.repeat(60)}`],
    'Hugging Face': ['h', `f_${'aB'.repeat(17)}`],
    SendGrid: ['S', `G.${'a'.repeat(22)}.${'b'.repeat(43)}`],
    'password in a URL': ['https://admin:hunter2', 'secret@db.example.com/x'],
  };
  const missed = Object.entries(samples)
    .filter(([, parts]) => findSecrets(parts.join('')).length === 0)
    .map(([name]) => name);
  assert.deepEqual(missed, []);
});

test('an ordinary exit in a command-line program does not end the task for good', () => {
  assert.ok(!flags('no_test_weakening', 'src/cli.js', ['  if (help) process.exit(0);']));
  assert.ok(!flags('no_test_weakening', 'src/cli.py', ['    sys.exit(0)']));
});

test('changes that can never apply, or that change nothing, are refused before reviewers spend time', () => {
  const file = { path: 'a.md', op: 'modify', before: BASE, after: BLOB };
  const impossible = {
    'a new file that removes lines': {
      ...file,
      op: 'add',
      before: null,
      hunks: [{ start: 5, remove: ['x'], add: ['y'] }],
    },
    'a deletion that adds lines': {
      ...file,
      op: 'delete',
      after: null,
      hunks: [{ start: 0, remove: ['x'], add: ['y'] }],
    },
    'a hunk that replaces text with itself': { ...file, hunks: [{ start: 0, remove: ['x'], add: ['x'] }] },
  };
  const accepted = Object.entries(impossible)
    .filter(([, value]) => accepts(value))
    .map(([name]) => name);
  assert.deepEqual(accepted, []);
});
