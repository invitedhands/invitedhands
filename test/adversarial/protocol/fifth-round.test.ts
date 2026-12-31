import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  checkPath,
  type Policy,
  staticChecks,
  URI,
  verificationCodes,
} from '@invitedhands/protocol';
import { commandRunning } from '../../../packages/protocol/src/commands.ts';
import { BASE, CODE_POLICY, digest, policyOf } from './fixtures.ts';

/**
 * Fifth round: the lists of `command-files.ts` and the other fixes of the fourth round, from both sides. A gap lets a
 * contributor decide what a check says. A false alarm refuses honest work, and costs a volunteer as much.
 */

const { policy } = await policyOf(CODE_POLICY);

// ---------------------------------------------------------------- which files a command protects

type Kind = 'tests' | 'checks';
type Command = [run: string, path: string];

async function planned(kind: Kind, run: string): Promise<Policy> {
  const lists: Record<Kind, string[]> = { tests: ['true'], checks: ['true'] };
  lists[kind] = [run];
  const yaml = `version: 1
enabled: true
tasks: {types: [bugfix, tests, documentation]}
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/node:24@${digest}
  tests: ${JSON.stringify(lists.tests)}
  checks: ${JSON.stringify(lists.checks)}
`;
  return (await policyOf(yaml)).policy;
}
const line = ([run, path]: Command): string => `${run} → ${path}`;
/** The commands whose file a contributor may change. */
async function open(kind: Kind, list: Command[]): Promise<string[]> {
  const found: string[] = [];
  for (const command of list) {
    const rules = await planned(kind, command[0]);
    const [, path] = command;
    if (commandRunning(rules, path) === null && checkPath(rules, path).allowed) found.push(line(command));
  }
  return found;
}
async function refused(kind: Kind, list: Command[]): Promise<string[]> {
  const free = await open(kind, list);
  return list.map(line).filter((item) => !free.includes(item));
}

test('a command inside double quotes runs its file, too', async () => {
  assert.deepEqual(
    await open('checks', [['test -z $(node tools/check.js)', 'tools/check.js']]),
    [],
    'control',
  );
  const hidden: Command[] = [
    ['test -z "$(node tools/check.js)"', 'tools/check.js'],
    ['[ "$(./scripts/count.sh)" = 0 ]', 'scripts/count.sh'],
    ['echo "$(sh scripts/x.sh)" | grep -q ok', 'scripts/x.sh'],
    ['test -z "`sh scripts/x.sh`"', 'scripts/x.sh'],
  ];
  assert.deepEqual(await open('checks', hidden), []);
});

test('code that is given as text protects the files that it loads', async () => {
  const text: Command[] = [
    [`node -e "require('./tools/check.js')"`, 'tools/check.js'],
    [`node -e 'import("./tools/check.mjs")'`, 'tools/check.mjs'],
    ['python -c "import tools.check"', 'tools/check.py'],
    ['python -c "from tools.check import main; main()"', 'tools/check.py'],
    [`ruby -e 'load "tools/x.rb"'`, 'tools/x.rb'],
  ];
  assert.deepEqual(await open('checks', text), []);
});

test('a file that decides what a linter or a test program says is protected', async () => {
  const control: Command[] = [['eslint --config ./tools/eslint.js src', 'tools/eslint.js']];
  assert.deepEqual(await open('checks', control), [], 'control');
  const decides: Command[] = [
    ['mocha --reporter=./tools/r.js test', 'tools/r.js'],
    ['jest --globalSetup=./tools/g.js', 'tools/g.js'],
    ['jest --runner=./tools/run.js', 'tools/run.js'],
    ['vitest run --reporter=./tools/r.ts', 'tools/r.ts'],
    ['node --test --test-reporter=./tools/r.mjs', 'tools/r.mjs'],
    ['prove --exec=./tools/run.sh t', 'tools/run.sh'],
    ['eslint --format=./tools/f.js src', 'tools/f.js'],
    ['eslint --parser ./tools/p.js src', 'tools/p.js'],
    ['pylint --load-plugins=tools.plugin src', 'tools/plugin.py'],
    ['pytest -p tools.plugin', 'tools/plugin.py'],
    // What is on these lists is not reported any more.
    ['bandit --baseline tools/base.json -r src', 'tools/base.json'],
    ['detekt --baseline tools/b.xml', 'tools/b.xml'],
    ['eslint --ignore-path tools/ignore src', 'tools/ignore'],
    ['cppcheck --suppressions-list=tools/s.txt src', 'tools/s.txt'],
    ['semgrep -f rules src', 'rules/a.yml'],
  ];
  assert.deepEqual(await open('checks', decides), []);
});

test('a program that a command builds first is protected', async () => {
  assert.deepEqual(await open('checks', [['go run ./tools/check', 'tools/check/main.go']]), [], 'control');
  const built: Command[] = [
    ['go build -o /tmp/c ./tools/check && /tmp/c', 'tools/check/main.go'],
    ['cargo run -p xtask -- lint', 'xtask/src/main.rs'],
    ['cargo xtask lint', 'xtask/src/main.rs'],
    ['cargo run --manifest-path tools/lint/Cargo.toml', 'tools/lint/src/main.rs'],
    ['dotnet run --project tools/Check', 'tools/Check/Program.cs'],
  ];
  assert.deepEqual(await open('checks', built), []);
});

test('an option of a script is not taken for the module that Python runs', async () => {
  const strict: Command[] = [
    ['python tools/check.py --mode strict src', 'tools/check.py'],
    ['python tools/check.py -m strict src', 'tools/check.py'],
  ];
  assert.deepEqual(await open('checks', strict), []);
});

// Only "python -m doctest" and the like really run a page, so there the protection is right.
test('a page that a check of links or language reads can be improved by volunteers', async () => {
  const pages: Command[] = [
    ['npx markdown-link-check README.md docs/a.md', 'README.md'],
    ['lychee README.md "docs/**/*.md"', 'docs/guide.md'],
    ['npx linkinator README.md', 'README.md'],
    ['npx remark README.md docs --frail', 'README.md'],
    ['npx textlint "docs/**/*.md"', 'docs/a.md'],
    ['npx doctoc --check README.md', 'README.md'],
    ['npx alex README.md', 'README.md'],
    ['doc8 docs/a.rst', 'docs/a.rst'],
    ['cat README.md | grep -q Install', 'README.md'],
    ["git ls-files '*.md' | xargs markdownlint", 'docs/a.md'],
  ];
  assert.deepEqual(await refused('checks', pages), []);
});

test('code that a check only reads can be changed', async () => {
  assert.deepEqual(await refused('checks', [['shellcheck src/a.sh', 'src/a.sh']]), [], 'control');
  const read: Command[] = [
    ["git ls-files '*.sh' | xargs shellcheck", 'src/a.sh'],
    ["git ls-files '*.py' | xargs black --check", 'src/a.py'],
    ["git ls-files '*.js' | xargs npx eslint", 'src/a.js'],
    ['find src -name "*.php" -print0 | xargs -0 -n1 php -l', 'src/a.php'],
    ['php -l src/a.php', 'src/a.php'],
    ['ruby -wc lib/a.rb', 'lib/a.rb'],
    ['bash -n lib/a.sh', 'lib/a.sh'],
    ['python -m pyflakes src/a.py', 'src/a.py'],
    ['npx -p typescript tsc --noEmit src/a.ts', 'src/a.ts'],
    ['npx esbuild src/index.ts --bundle --outfile=/tmp/x.js', 'src/index.ts'],
    ['jq . data/a.json', 'data/a.json'],
    ['git diff --exit-code -- src/gen.ts', 'src/gen.ts'],
  ];
  assert.deepEqual(await refused('checks', read), []);
});

test('a bug can be fixed, and a test added, whatever runs the tests', async () => {
  const usual: Command[] = [
    ['npx mocha "test/**/*.js"', 'test/a.js'],
    ['npx vitest run src', 'src/a.ts'],
  ];
  assert.deepEqual(await refused('tests', usual), [], 'control');
  const honest: Command[] = [
    ['npx tape "test/**/*.js"', 'test/a/new.js'],
    ['npx qunit test/*.js', 'test/a.js'],
    ['npx tsx --test test/*.ts', 'test/a.ts'],
    ['npx c8 node --test test/a.js', 'test/a.js'],
    ['npx nyc mocha test/*.js', 'test/a.js'],
    ['coverage run -m pytest tests/a.py', 'tests/a.py'],
    ['python tests/test_main.py', 'tests/test_main.py'],
    ['ruby -Itest -Ilib test/parser_test.rb', 'test/parser_test.rb'],
    ['npx cucumber-js features/a.feature', 'features/a.feature'],
    ['gcc -o /tmp/t src/*.c test/*.c && /tmp/t', 'src/a.c'],
    ['gcc -o /tmp/t src/*.c test/*.c && /tmp/t', 'test/a.c'],
    ['javac -d /tmp/o src/A.java && java -cp /tmp/o A', 'src/A.java'],
    ['rustc --test src/lib.rs -o /tmp/t && /tmp/t', 'src/lib.rs'],
    ['zig test src/main.zig', 'src/main.zig'],
  ];
  assert.deepEqual(await refused('tests', honest), []);
});

// ---------------------------------------------------------------- tests that no longer test

const JS = "const x = 1;\ntest('a', () => {\n  assert.equal(f(1), 2);\n});\n";
const PY = 'def test_a():\n    assert f(1) == 2\n';

/** Whether the gate refuses the change for good. A note for reviewers would be something else. */
async function refusedAsWeaker(path: string, before: string | null, after: string): Promise<boolean> {
  const file = (await buildFileChange(path, before, after))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
  const checks = staticChecks(policy, 'bugfix', changeset);
  return checks.some(({ id, status }) => id === 'no_test_weakening' && status === 'fail');
}

test('a skipped or removed test stays a final refusal', async () => {
  assert.ok(await refusedAsWeaker('test/a.test.js', JS, JS.replace('test(', 'test.skip(')));
  assert.ok(await refusedAsWeaker('test/a.test.js', JS, 'const x = 1;\n'));
  assert.equal(await refusedAsWeaker('test/a.test.js', JS, `${JS}// more\n`), false);
});

test('ordinary code in a test file is not refused for good', async () => {
  const honest: Record<string, [string, string | null, string]> = {
    'macro of C': [
      'test/util.h',
      null,
      '#define CHECK(x) \\\n  do { \\\n    if (!(x)) fail(#x); \\\n  } while (0)\n',
    ],
    'loop that runs once': ['test/a.js', JS, `${JS}do {\n  n++;\n} while (false);\n`],
    'text over several lines': [
      'test/a.js',
      JS,
      `${JS}function page() {\n  return \`\n  <div>a</div>\n  \`;\n}\n`,
    ],
    'text over several lines in Python': [
      'tests/a.py',
      PY,
      `${PY}def page():\n    return """\n    <div>a</div>\n    """\n`,
    ],
    'function behind a return': [
      'test/a.js',
      JS,
      `${JS}function api() {\n  return { run };\n  function run() {}\n}\n`,
    ],
    'case in a shell script': [
      'test/lib.sh',
      null,
      'check() {\n  case "$1" in\n    a)\n      return 0\n      ;;\n  esac\n}\n',
    ],
    'two versions in C': [
      'test/a.c',
      null,
      'int f(void) {\n#ifdef A\n  return 1;\n#else\n  return 2;\n#endif\n}\n',
    ],
    'expected error in Python': [
      'tests/a.py',
      PY,
      `${PY}def test_b():\n    try:\n        x()\n        assert False, "no error"\n    except ValueError:\n        pass\n`,
    ],
  };
  const wrong: string[] = [];
  for (const [name, change] of Object.entries(honest)) if (await refusedAsWeaker(...change)) wrong.push(name);
  assert.deepEqual(wrong, []);
});

// ---------------------------------------------------------------- what counts as a forged code

test('a pull request that only mentions a verification code claims nothing', () => {
  const hex = 'a1b2c3d4'.repeat(8);
  assert.equal(verificationCodes(`Verification code: \`sha256:${hex}\``).length, 1, 'control');
  assert.equal(verificationCodes('Adds a verification code to the login form.').length, 0, 'control');
  const honest = [
    `Fixes the verification code\n\n${hex.slice(0, 40)}`,
    `Stores the verification code = ${hex.slice(0, 32)} in the test data.`,
    `Adds the field \`verification_code\` (sha256:${hex.slice(0, 32)}) to the model.`,
  ];
  assert.deepEqual(
    honest.filter((text) => verificationCodes(text).length > 0),
    [],
  );
});
