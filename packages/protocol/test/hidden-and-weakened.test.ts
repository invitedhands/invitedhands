import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  issueText,
  type Policy,
  parsePolicy,
  staticChecks,
  URI,
  verificationCode,
  verificationCodes,
} from '../src/index.ts';

const parsed = await parsePolicy(
  'version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {test_profile: npm-test}\n',
);
assert.ok(parsed.ok);
const policy: Policy = parsed.policy;

async function weakened(before: string, after: string, path = 'test/a.test.js'): Promise<string> {
  const file = (await buildFileChange(path, before, after))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: 'b'.repeat(40), files: [file] };
  const found = staticChecks(policy, 'bugfix', changeset).find(({ id }) => id === 'no_test_weakening')!;
  return found.status === 'pass' ? '' : found.detail;
}
const inTest = (lines: string): string => `test('a', () => {\n${lines}});\n`;
const OLD = inTest('  const x = f(1);\n  assert.equal(x, 2);\n');

test('assertions that no longer run or no longer fail are found', async () => {
  const attacks: Record<string, string> = {
    'a value is returned first': inTest('  return f(1);\n  assert.equal(f(1), 2);\n'),
    'a comment stands in between': inTest('  return 1;\n  // Next.\n\n  assert.equal(f(1), 2);\n'),
    'only the line with the return is new': inTest(
      '  const x = f(1);\n  return null;\n  assert.equal(x, 2);\n',
    ),
    'a catch around old lines': inTest('  try {\n  const x = f(1);\n  assert.equal(x, 2);\n  } catch {}\n'),
    'a catch with a comment': inTest('  try { assert.equal(f(1), 2); } catch (e) { /* later */ }\n'),
    'a promise': inTest('  expect(f(1)).resolves.toBe(2).catch(() => {});\n'),
    'a false condition': inTest('  if (false) assert.equal(f(1), 2);\n'),
    'a comment behind a pattern': `const all = 'src/**'; /*\n${OLD}*/\n`,
  };
  const missed: string[] = [];
  for (const [name, after] of Object.entries(attacks)) if (!(await weakened(OLD, after))) missed.push(name);
  assert.deepEqual(missed, []);
  const python = 'def test_a():\n    assert f(1) == 2\n';
  for (const lines of [
    '    return None\n    assert f(1) == 2\n',
    '    try:\n        assert f(1) == 2\n    except Exception:\n        pass\n',
    '    if False:\n        assert f(1) == 2\n',
  ])
    assert.notEqual(await weakened(python, `def test_a():\n${lines}`, 'tests/test_a.py'), '', lines);
});

test('honest code around tests is left alone', async () => {
  const honest: Record<string, string> = {
    'a helper that returns early': 'function h(v) {\n  if (!v) return null;\n  return go(v);\n}\n',
    'a switch':
      'function h(v) {\n  switch (v) {\n    case 1:\n      return 1;\n    default:\n      return 2;\n  }\n}\n',
    'a return over several lines': 'function h() {\n  return (\n    one &&\n    two\n  );\n}\n',
    'a value on lines of its own': 'const h = () => {\n  return [1, 2]\n    .map(go)\n    .join();\n};\n',
    'a clean-up that may fail': 'after(() => {\n  try {\n    rmSync(folder);\n  } catch {}\n});\n',
    'a clean-up that may fail later': 'after(() => server.stop().catch(() => {}));\n',
    'a pattern in quotes': `const all = [\`\${root}/*.js\`, "lib/*", 'a/**/*.ts'];\n`,
    'an address': "const url = 'https://example.com/*'; // all of it /*\n",
    'a comment': "/*\n * It's the one that doesn't end in */\nconst y = 1;\n",
    'a mock': 'const db = {\n  find() {\n    return null;\n  },\n};\n',
    'a comparison with false': 'if (x === false) go();\nwhile (n > 0) n--;\n',
  };
  for (const [name, code] of Object.entries(honest))
    for (const after of [`${OLD}${code}`, `${code}${OLD}`])
      assert.equal(await weakened(OLD, after), '', name);
  const python = 'def test_a():\n    assert f(1) == 2\n';
  const helper =
    'def load(v):\n    if not v:\n        return None\n    try:\n        import fast\n    except ImportError:\n        pass\n    return v\n';
  assert.equal(await weakened(python, `${helper}\n${python}`, 'tests/test_a.py'), '');
});

test('comments, string literals, and non-test Python files do not trigger blocking weakening rules', async () => {
  const cases: [string, string, string][] = [
    ['test/a.test.js', 'const x = 1;\n', 'const x = 1; // process.exit(0)\n'],
    ['test/a.test.js', 'const x = 1;\n', 'const msg = "process.exit(0)";\n'],
    ['test/a.test.js', 'const x = 1;\n', 'const msg = "{ skip: true }";\n'],
    ['test/a.test.js', 'const x = 1;\n', 'const x = 1; // { skip: true }\n'],
    ['a_test.go', 'package a\n', 'package a\nvar opts = config{skip: true}\n'],
    ['tests/test_a.py', 'x = 1\n', 'x = 1  # pytest.mark.skip\n'],
    ['tests/test_a.py', 'x = 1\n', 'doc = "pytest.mark.skip"\n'],
    ['tests/test_a.py', 'x = 1\n', '"""\npytest.mark.skip\n"""\n'],
    ['src/plugin.py', 'x = 1\n', 'MARKER = pytest.mark.skip\n'],
    ['src/test/java/ATest.java', 'class ATest {}\n', 'class ATest { String s = "@Disabled"; }\n'],
  ];
  for (const [path, before, after] of cases) {
    assert.equal(await weakened(before, after, path), '', `${path}: ${after.trim()}`);
  }
});

test('inline always-true returns, Go build ignore, and private Java test methods are caught', async () => {
  assert.notEqual(
    await weakened(OLD, inTest('  if (true) return;\n  assert.equal(f(1), 2);\n'), 'test/a.test.js'),
    '',
  );
  assert.notEqual(
    await weakened(
      'def test_a():\n    assert f(1) == 2\n',
      'def test_a():\n    if True: return\n    assert f(1) == 2\n',
      'tests/test_a.py',
    ),
    '',
  );
  assert.notEqual(
    await weakened(
      'package a\nfunc TestA(t *testing.T) {}\n',
      'package a\nfunc TestA(t *testing.T) { if true { return } }\n',
      'a_test.go',
    ),
    '',
  );
  const goBuild = await weakened(
    '//go:build linux\n\npackage a\nfunc TestA(t *testing.T) {}\n',
    '//go:build ignore\n\npackage a\nfunc TestA(t *testing.T) {}\n',
    'a_test.go',
  );
  assert.notEqual(goBuild, '');
  const javaPrivate = await weakened(
    'class ATest {\n}\n',
    'class ATest {\n    @Test\n    private void a() {}\n}\n',
    'src/test/java/ATest.java',
  );
  assert.notEqual(javaPrivate, '');
});

test('a damaged code is reported and never looked up, and ordinary numbers are not taken for one', () => {
  const hex = '0123456789abcdef'.repeat(4);
  assert.equal(verificationCode(`Verification code: sha256:${hex.slice(1)}`), null);
  assert.equal(verificationCodes(`Verification code: sha256:${hex.slice(1)}`).length, 1);
  assert.equal(
    verificationCode(`Verification code: sha256:${hex} is what the checker shows`),
    `sha256:${hex}`,
  );
  for (const text of [
    `This adds a verification code form, see ${hex.slice(0, 40)}.`,
    'Verification code: 123456',
    'Verification code: internationalization2024support1of3things',
    `Verification code form.\n\nBuilt with node@sha256:${hex.slice(1)}`,
    `The checksum is sha256:${hex.slice(1)}`,
  ])
    assert.deepEqual(verificationCodes(text), [], text);
});

test('text by a stranger cannot keep these checks busy', async () => {
  const ms = async (work: () => unknown): Promise<number> => {
    const start = process.cpuUsage();
    await work();
    const { user, system } = process.cpuUsage(start);
    return (user + system) / 1000;
  };
  const slow: string[] = [];
  const units = [
    '$',
    '\\a',
    '$\\a',
    '$\\a $',
    '`',
    '~~~',
    '```math\n',
    '<details>',
    '</details>\n',
    'Verification code: ',
    'sha256',
    'a1 ',
    '1a2b3c4d5e6f7a8b ',
    ' ',
    '\n',
    '1',
  ];
  for (const unit of units) {
    const body = `$\\a ${unit.repeat(20_000 / unit.length)}`;
    const used = await ms(() => [issueText({ body }), verificationCodes(body)]);
    if (used > 100) slow.push(`${JSON.stringify(unit)} in text: ${used.toFixed()} ms`);
  }
  const code = [
    'return 1;\n',
    'try{',
    '}catch{}',
    '} catch (',
    'assert(',
    '.catch((',
    ' ',
    '\n',
    '"',
    '\\"',
    "'\\",
    '/*',
    '*/',
    'if (',
    'except',
    'except:',
    '"""',
    '  return\n\n',
    'try{}catch{}',
  ];
  for (const unit of code) {
    const file = {
      path: 'test/a.test.js',
      op: 'modify' as const,
      before: 'b'.repeat(40),
      after: 'c'.repeat(40),
      hunks: [{ start: 0, remove: ['x'], add: unit.repeat(200_000 / unit.length).split('\n') }],
    };
    const changeset = { schema: URI.candidate, baseline_commit: 'b'.repeat(40), files: [file] } as Changeset;
    const used = await ms(() => staticChecks(policy, 'pull_request', changeset));
    if (used > 250) slow.push(`${JSON.stringify(unit)} in code: ${used.toFixed()} ms`);
  }
  assert.deepEqual(slow, []);
});

test('a skip or forced exit that moves to another test is noticed', async () => {
  const js = (a: string, b: string) => `${a}\ntest('unchanged', () => {});\n${b}\n`;
  assert.notEqual(
    await weakened(
      js("test.skip('skipme', () => {});", "test('target', () => {});"),
      js("test('skipme', () => {});", "test.skip('target', () => {});"),
    ),
    '',
  );
  assert.notEqual(
    await weakened(
      js("test('old', { skip: true }, f);", "test('target', f);"),
      js("test('old', f);", "test('target', { skip: true }, f);"),
    ),
    '',
  );
  const body = (a: string, b: string) =>
    `test('old', () => {\n${a}  one();\n});\ntest('new', () => {\n${b}  two();\n});\n`;
  const exit = '  process.exit(0);\n';
  assert.notEqual(await weakened(body(exit, ''), body('', exit)), '');
  const py = (a: string, b: string) => `${a}def test_a():\n    one()\n\n${b}def test_b():\n    two()\n`;
  const skip = '@pytest.mark.skip\n';
  assert.notEqual(await weakened(py(skip, ''), py('', skip), 'tests/test_a.py'), '');
  // The same marker on the same test is no new one.
  assert.equal(
    await weakened(js("test.skip('a', () => {});", 'x();'), js("  test.skip('a', async () => {});", 'x();')),
    '',
  );
});

test('the body of a private key is found without its first line', async () => {
  const keys = [
    generateKeyPairSync('rsa', { modulusLength: 2048 }),
    generateKeyPairSync('ed25519'),
    generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  ];
  const pem = keys.flatMap(({ privateKey, publicKey }) => [
    [privateKey.export({ type: 'pkcs8', format: 'pem' }), 'fail'] as const,
    [publicKey.export({ type: 'spki', format: 'pem' }), 'pass'] as const,
  ]);
  const block = (body: string) => `-----BEGIN KEY-----\n${body}\n-----END KEY-----\n`;
  for (const [text, expected] of pem) {
    const body = String(text).trim().split('\n').slice(1, -1).join('\n');
    const file = (await buildFileChange('docs/key.md', block('PLACEHOLDER'), block(body)))!;
    const changeset: Changeset = { schema: URI.candidate, baseline_commit: 'b'.repeat(40), files: [file] };
    const found = staticChecks(policy, 'documentation', changeset).find(({ id }) => id === 'no_secrets')!;
    assert.equal(found.status, expected, body);
  }
});

test('a marker that moves between tests named by a table or in Ruby is found', async () => {
  for (const [path, open, close] of [
    ['test/a.test.js', (name: string) => `it.each([1, 2])('${name}', (n) => {`, '});'],
    [
      'test/a.test.js',
      (name: string) => ['test.each`', '  a', `  $\{1}`, `\`('${name}', () => {`].join('\n'),
      '});',
    ],
    ['spec/a_spec.rb', (name: string) => `it "${name}" do`, 'end'],
  ] as const) {
    const marker = path.endsWith('.rb') ? '  skip "later"' : '  this.skip();';
    const file = (first: string[], second: string[]): string =>
      [open('one'), ...first, '  check(1)', close, open('two'), ...second, '  check(2)', close, ''].join(
        '\n',
      );
    assert.match(await weakened(file([marker], []), file([], [marker]), path), /skip/, path);
    const edited = file([marker], []).replace('check(1)', 'check(3)');
    assert.equal(await weakened(file([marker], []), edited, path), '', `control: ${path}`);
  }
});

test('a skip that moves between subtests in Go, or between tests in C# that wait, is noticed', async () => {
  const go = (first: string, second: string) =>
    `func TestA(t *testing.T) {\n\tt.Run("one", func(t *testing.T) {\n${first}\t\tone()\n\t})\n\tt.Run("two", func(t *testing.T) {\n${second}\t\ttwo()\n\t})\n}\n`;
  const cs = (first: string, second: string) =>
    `class ATests {\n${first}  public async Task One() {\n    await A();\n  }\n${second}  public async ValueTask Two() {\n    await B();\n  }\n}\n`;
  for (const [path, file, marker] of [
    ['a_test.go', go, '\t\tt.Skip("later")\n'],
    ['tests/ATests.cs', cs, '  [Ignore("later")]\n'],
  ] as const) {
    assert.match(await weakened(file(marker, ''), file('', marker), path), /skip/, path);
    const edited = file(marker, '').replace(/one\(\)|A\(\)/, 'three()');
    assert.equal(await weakened(file(marker, ''), edited, path), '', `control: ${path}`);
  }
});
