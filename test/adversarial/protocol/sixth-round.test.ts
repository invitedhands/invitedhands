import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFileChange, type Changeset, checkPath, staticChecks, URI } from '@invitedhands/protocol';
import { commandRunning } from '../../../packages/protocol/src/commands.ts';
import { BASE, CODE_POLICY, digest, policyOf } from './fixtures.ts';

/** Sixth round: the rewritten `command-files.ts` and `static-checks.ts`, again from both sides. */

// ---------------------------------------------------------------- which files a command protects

type Kind = 'prepare' | 'tests' | 'checks';
type Command = [commands: string | Partial<Record<Kind, string>>, path: string];

async function isOpen(commands: Partial<Record<Kind, string>>, path: string): Promise<boolean> {
  const plan = { tests: ['true'], ...Object.fromEntries(Object.entries(commands).map(([k, v]) => [k, [v]])) };
  const { policy } = await policyOf(`version: 1
enabled: true
tasks: {types: [bugfix, tests, documentation]}
quality: {test_profile: custom}
test_plan: ${JSON.stringify({ image: `docker.io/library/node:24@${digest}`, ...plan })}
`);
  return commandRunning(policy, path) === null && checkPath(policy, path).allowed;
}
/** Those of the commands whose file is open to contributors, or is not. */
async function which(open: boolean, kind: Kind, list: Command[]): Promise<string[]> {
  const found: string[] = [];
  for (const [given, path] of list) {
    const commands = typeof given === 'string' ? { [kind]: given } : given;
    if ((await isOpen(commands, path)) === open) found.push(`${JSON.stringify(given)} → ${path}`);
  }
  return found;
}

test('a script without its ending is protected, whatever starts it', async () => {
  assert.deepEqual(await which(true, 'checks', [['npx tsx tools/check', 'tools/check.ts']]), [], 'control');
  const starts: Command[] = [
    ['pnpm tsx tools/check', 'tools/check.ts'],
    ['yarn ts-node tools/check', 'tools/check.ts'],
    ['yarn node tools/check', 'tools/check.js'],
    ['npx jiti tools/check', 'tools/check.ts'],
    ['npx vite-node tools/check', 'tools/check.ts'],
    ['npx babel-node tools/check', 'tools/check.js'],
  ];
  assert.deepEqual(await which(true, 'checks', starts), []);
});

test('a module of Python is protected wherever Python finds it', async () => {
  const modules: Command[] = [
    ['python -m mypkg.lint src', 'src/mypkg/lint.py'],
    ['PYTHONPATH=tools python -m check', 'tools/check.py'],
    [`python -c "import sys; sys.path.insert(0, 'tools'); import check; check.main()"`, 'tools/check.py'],
  ];
  assert.deepEqual(await which(true, 'checks', modules), []);
});

test('a check that starts a program from a folder for results protects its source', async () => {
  const built: Command[] = [
    [{ prepare: 'npx tsc -p tools/tsconfig.json', checks: 'node tools/dist/check.js' }, 'tools/src/check.ts'],
    [{ prepare: 'npx tsc', checks: 'node dist/tools/check.js' }, 'tools/check.ts'],
    [{ prepare: 'cargo build --release', checks: 'target/release/xtask lint' }, 'xtask/src/main.rs'],
  ];
  assert.deepEqual(await which(true, 'checks', built), []);
});

test('short options and the usual files of task runners are protected', async () => {
  const files: Command[] = [
    ['codespell -I tools/ignore.txt src', 'tools/ignore.txt'],
    ['bandit -r src -b tools/base.json', 'tools/base.json'],
    ['phpstan analyse -a tools/boot.php src', 'tools/boot.php'],
    ['mage lint', 'magefiles/lint.go'],
    ['bundle exec rake lint', 'lib/tasks/lint.rake'],
    ['doit lint', 'dodo.py'],
    ['npx jake lint', 'Jakefile.js'],
  ];
  assert.deepEqual(await which(true, 'checks', files), []);
});

test('a command protects what it installs, reads out or starts in one more way', async () => {
  const install = { prepare: 'pip install ./tools/mylint', checks: 'mylint src' };
  const commands: Command[] = [
    [install, 'tools/mylint/mylint.py'],
    [{ prepare: 'npm install ./tools/mylint', checks: 'npx mylint src' }, 'tools/mylint/index.js'],
    ['eval "$(cat tools/checks)"', 'tools/checks'],
    ['eslint $(cat tools/files)', 'tools/files'],
    ['source <(sed 1d tools/env.sh)', 'tools/env.sh'],
    ['node "tools/my check.js"', 'tools/my check.js'],
    ['python -c "from tools import check; check.main()"', 'tools/check.py'],
    ['PYTHONPATH=tools pylint --load-plugins=checker src', 'tools/checker.py'],
    ['rubocop -r ./tools/cops lib', 'tools/cops.rb'],
    ['cargo run --bin check', 'src/bin/check/main.rs'],
  ];
  assert.deepEqual(await which(true, 'checks', commands), []);
});

test('a check that only loads the product leaves it open, and other installers count like pip', async () => {
  const loads: Command[] = [
    ['python -c "import app"', 'app/__init__.py'],
    ['python -c "from app import main"', 'app/main.py'],
  ];
  const installs: Command[] = [
    [{ prepare: 'uv pip install ./tools/mylint', checks: 'mylint src' }, 'tools/mylint/rules.py'],
    [{ prepare: 'uv tool install ./tools/mylint', checks: 'mylint src' }, 'tools/mylint/rules.py'],
  ];
  assert.deepEqual([await which(false, 'checks', loads), await which(true, 'checks', installs)], [[], []]);
});

test('the files of other task runners are protected, too', async () => {
  const files: Command[] = [
    ['npx danger ci', 'dangerfile.ts'],
    ['npx nx lint app', 'apps/app/project.json'],
    ['sbt check', 'project/Check.scala'],
    ['invoke lint', 'tasks/lint.py'],
    ['fab lint', 'fabfile/__init__.py'],
    ['melos run lint', 'melos.yaml'],
    ['phing lint', 'phing.xml'],
    ['robo lint', 'RoboFile.php'],
    ['ninja lint', 'build.ninja'],
  ];
  assert.deepEqual(await which(true, 'checks', files), []);
});

test('a linter that a package manager starts only reads', async () => {
  assert.deepEqual(
    await which(false, 'checks', [['npx prettier --check "src/**/*.ts"', 'src/a.ts']]),
    [],
    'control',
  );
  const checks: Command[] = [
    ['pnpm prettier --check "src/**/*.ts"', 'src/a.ts'],
    ['yarn prettier --check "src/**/*.ts"', 'src/a.ts'],
    ['pnpm eslint src/*.ts', 'src/a.ts'],
    ['pipx run black --check src/*.py', 'src/a.py'],
    ['php vendor/bin/phpcs src/*.php', 'src/a.php'],
    ['node node_modules/.bin/eslint src/*.js', 'src/a.js'],
  ];
  assert.deepEqual(await which(false, 'checks', checks), []);
  const tests: Command[] = [
    ['yarn mocha "test/**/*.js"', 'test/a.js'],
    ['pnpm vitest run "test/**/*.ts"', 'test/a.ts'],
    ['c8 -r text mocha "test/**/*.js"', 'test/a.js'],
    ['nyc --reporter text mocha test/*.js', 'test/a.js'],
  ];
  assert.deepEqual(await which(false, 'tests', tests), []);
});

test('an option without a value does not take the checked files for its settings', async () => {
  const checks: Command[] = [
    ['clang-format --dry-run --Werror src/*.c', 'src/a.c'],
    ['npx eslint --report-unused-disable-directives "src/**/*.js"', 'src/a.js'],
    ['eslint --no-eslintrc src/*.js', 'src/a.js'],
    ['mypy --install-types --non-interactive src/*.py', 'src/a.py'],
    ['flake8 --count --statistics src/*.py', 'src/a.py'],
    ['pylint --errors-only src/*.py', 'src/a.py'],
    ['ruff check --preview src/*.py', 'src/a.py'],
    ['ktlint --relative "src/**/*.kt"', 'src/a.kt'],
    ['markdownlint --dot "docs/**/*.md"', 'docs/a.md'],
    ['gcc -Wall -Werror -c src/a.c -o /tmp/a.o', 'src/a.c'],
  ];
  assert.deepEqual(await which(false, 'checks', checks), []);
});

test('data, pages and texts that some other checker reads can be changed', async () => {
  const checks: Command[] = [
    ['xmllint --noout data/*.xml', 'data/a.xml'],
    ['npx ajv validate -s schema.json -d "data/*.json"', 'data/a.json'],
    ['npx htmlhint "src/**/*.html"', 'src/a.html'],
    ['sqlfluff lint models/*.sql', 'models/a.sql'],
    ['msgfmt --check po/*.po', 'po/de.po'],
    ['kubeconform k8s/*.yaml', 'k8s/a.yaml'],
    ['npx svgo --dry assets/*.svg', 'assets/a.svg'],
    ['for f in data/*.json; do python -m json.tool $f > /dev/null; done', 'data/a.json'],
    ["awk 'length > 120 {exit 1}' src/*.c", 'src/a.c'],
    ['head -1 src/a.c | grep -q License', 'src/a.c'],
    ['luacheck src/*.lua', 'src/a.lua'],
    ['perl -c lib/A.pm', 'lib/A.pm'],
  ];
  assert.deepEqual(await which(false, 'checks', checks), []);
  // These hand on what they read, so here the protection is right.
  const handedOn: Command[] = [
    ['cat tools/check.sh | sh', 'tools/check.sh'],
    ['sh -c "$(cat tools/check.sh)"', 'tools/check.sh'],
    [{ prepare: 'cp tools/check.sh /tmp/x.sh', checks: 'sh /tmp/x.sh' }, 'tools/check.sh'],
  ];
  assert.deepEqual(await which(true, 'checks', handedOn), []);
});

// ---------------------------------------------------------------- tests that no longer test

const { policy } = await policyOf(CODE_POLICY);

async function weakening(path: string, before: string, after: string): Promise<string> {
  const file = (await buildFileChange(path, before, after))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
  return staticChecks(policy, 'bugfix', changeset).find(({ id }) => id === 'no_test_weakening')!.status;
}

test('a guess about a test reaches the people who review, and does not get lost', async () => {
  const before = "test('a', () => {\n  const x = f(1);\n  assert.equal(x, 2);\n});\n";
  const guesses = {
    'a return before the assertion': before.replace('  assert', '  return;\n  assert'),
    'a condition that is never true': before.replace('  assert', '  if (0) assert'),
    'an empty catch': before.replace(/ {2}(assert.*;)/, '  try {\n    $1\n  } catch {}'),
  };
  for (const [name, after] of Object.entries(guesses))
    assert.notEqual(await weakening('test/a.test.js', before, after), 'pass', name);
});

test('a line with nothing but a return is not refused for good', async () => {
  const honest: Record<string, [string, string, string]> = {
    'a mock': ['test/util.js', 'function render() {\n}\n', 'function render() {\n  return null;\n}\n'],
    'a helper that ends early': [
      'test/util.js',
      'function log(a) {\n  if (!a) {\n  }\n  print(a);\n}\n',
      'function log(a) {\n  if (!a) {\n    return;\n  }\n  print(a);\n}\n',
    ],
    'the same in Python': [
      'tests/util.py',
      'def f(a):\n    if not a:\n        x()\n    g(a)\n',
      'def f(a):\n    if not a:\n        x()\n        return None\n    g(a)\n',
    ],
  };
  const refused: string[] = [];
  for (const [name, change] of Object.entries(honest))
    if ((await weakening(...change)) === 'fail') refused.push(name);
  assert.deepEqual(refused, []);
});
