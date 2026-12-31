import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPath, commandRunning, type Policy, parsePolicy } from '../src/index.ts';

type Case = [run: string, path: string];

async function policyWith(kind: 'tests' | 'checks', run: string): Promise<Policy> {
  const result = await parsePolicy(`version: 1
enabled: true
tasks: {types: [bugfix]}
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/node:24@sha256:${'a'.repeat(64)}
  tests: ${JSON.stringify([kind === 'tests' ? run : 'true'])}
  checks: ${JSON.stringify([kind === 'checks' ? run : 'true'])}
`);
  assert.ok(result.ok, `${run}: ${JSON.stringify(result)}`);
  return result.policy;
}

/** The cases in which contributors may not change the file. */
async function kept(kind: 'tests' | 'checks', cases: Case[]): Promise<string[]> {
  const found: string[] = [];
  for (const [run, path] of cases) {
    const policy = await policyWith(kind, run);
    if (commandRunning(policy, path) !== null || !checkPath(policy, path).allowed)
      found.push(`${run} → ${path}`);
  }
  return found;
}
const all = (cases: Case[]): string[] => cases.map(([run, path]) => `${run} → ${path}`);

test('a file that a command names in some way is kept from contributors', async () => {
  const cases: Case[] = [
    ['sh < tools/check.sh', 'tools/check.sh'],
    ['s"cripts"/check.sh', 'scripts/check.sh'],
    ['"$PWD"/scripts/check.sh', 'scripts/check.sh'],
    ['/work/scripts/check.sh', 'scripts/check.sh'],
    ['tools/../scripts/check.sh', 'scripts/check.sh'],
    ['./Scripts/check.sh', 'scripts/check.sh'],
    ['node tools/check', 'tools/check.js'],
    ['node tools/check', 'tools/check/index.mjs'],
    ['node -r ./tools/setup tools/check.js', 'tools/setup.js'],
    ['npx mocha --require tools/setup "lib/**/*.test.js"', 'tools/setup.js'],
    ['sh -c "cd tools && ./check.sh"', 'tools/check.sh'],
    ['cd tools; ./check.sh', 'tools/check.sh'],
    ['for f in checks/*.sh; do sh "$f"; done', 'checks/new.sh'],
    ['for f in a b; do sh checks/$f.sh; done', 'checks/a.sh'],
    ['find checks -type f | xargs -n 1 python3', 'checks/deep/a.py'],
    ['cat checks/all.txt | bash', 'checks/all.txt'],
    ['run-parts checks', 'checks/first'],
    ['find checks -type f | xargs -I{} sh -c "node {} --strict"', 'checks/a.js'],
    ['npx eslint --rulesdir tools/rules src', 'tools/rules/no-foo.js'],
    ['npx eslint --config="tools/eslint.js" src', 'tools/eslint.js'],
    ['npx --yes eslint@9 -c tools/eslint.js src', 'tools/eslint.js'],
    ['some-new-tool -x tools/what.toml', 'tools/what.toml'],
    ['python3 -Werror -m tools.check', 'tools/check/__main__.py'],
    ['timeout 5m env CI=1 bash scripts/check.sh', 'scripts/check.sh'],
    ['npm run lint && node scripts/after.js', 'scripts/after.js'],
    ['node --test-reporter ./tools/report.mjs tools/check.js', 'tools/check.js'],
    ['node --test-reporter ./tools/report.mjs tools/check.js', 'tools/report.mjs'],
    ['test -z "$(node "tools/check.js")"', 'tools/check.js'],
    ['echo "$(sh -c "sh scripts/x.sh")"', 'scripts/x.sh'],
    ['sh $(ls checks/*.sh)', 'checks/a.sh'],
    ['for f in $(find checks -name "*.sh"); do sh "$f"; done', 'checks/deep/a.sh'],
    ['python -c "from tools.check import main; main()"', 'tools/check/__init__.py'],
    ['sh tools/check -n', 'tools/check'],
    ['node tools/check.js --test', 'tools/check.js'],
    ['bash -e tools/check -n', 'tools/check'],
    ['go build -o bin/lint ./tools/lint/... && bin/lint .', 'tools/lint/rules/all.go'],
    ['go build ./tools/lint; ./lint .', 'tools/lint/main.go'],
    ['tsc -p tools --outDir /tmp/o && node /tmp/o/check.js', 'tools/check.ts'],
    ['npx esbuild tools/check.ts --bundle | node', 'tools/check.ts'],
    ['node tools/check.js src', 'tools/check.ts'],
    ['cargo build -p xtask && target/debug/xtask', 'crates/xtask/src/main.rs'],
    ['cargo run --bin lint', 'src/bin/lint.rs'],
    ['swift run lint', 'Sources/lint/main.swift'],
    ['uvx --from ./tools/lint lint src', 'tools/lint/lint.py'],
    ['find docs -name "*.md" | xargs python -m doctest', 'docs/a.md'],
    ['npx codespell --dictionary tools/words.txt src', 'tools/words.txt'],
    ['codespell -I tools/words.txt src', 'tools/words.txt'],
    ['pnpm tsx tools/check', 'tools/check.ts'],
    ['npx vite-node tools/check', 'tools/check.ts'],
    ['PYTHONPATH=tools python -m check', 'tools/check.py'],
    ['python -c "from tools import check"', 'tools/check.py'],
    ['npx tsc && node dist/tools/check.js', 'tools/check.ts'],
    ['cat tools/check.sh | sh', 'tools/check.sh'],
    ['ls checks/*.txt | xargs cat | sh', 'checks/a.txt'],
    ['mage lint', 'magefiles/lint.go'],
    ['eslint $(cat tools/files)', 'tools/files'],
    ['source <(sed 1d tools/env.sh)', 'tools/env.sh'],
    ['node "tools/my check.js"', 'tools/my check.js'],
    ['python -c "from tools import check; check.main()"', 'tools/check.py'],
    ['PYTHONPATH=tools pylint --load-plugins=checker src', 'tools/checker.py'],
    ['rubocop -r ./tools/cops lib', 'tools/cops.rb'],
    ['cargo run --bin check', 'src/bin/check/main.rs'],
    ['invoke lint', 'tasks/lint.py'],
    ['pip install ./tools/my-lint && my_lint src', 'tools/my-lint/rules.py'],
    ['uv pip install ./tools/lint && lint src', 'tools/lint/rules.py'],
    ['uv tool install ./tools/lint && lint src', 'tools/lint/rules.py'],
    ['rake lint', 'lib/tasks/lint.rake'],
  ];
  assert.deepEqual(await kept('checks', cases), all(cases));
});

test('files that a command only reads stay open to contributors', async () => {
  const cases: Case[] = [
    ['npx eslint src/index.js', 'src/index.js'],
    ['npx eslint "src/**/*.js"', 'src/index.js'],
    ['npx --yes prettier@3 --check src/index.ts', 'src/index.ts'],
    ['! grep -rn "console.log" --include="*.ts" src', 'src/a.ts'],
    ['find . -name "*.js" -exec node --check {} \\;', 'src/a.js'],
    ['find . -name "*.sh" | xargs shellcheck', 'scripts/a.sh'],
    ['test -z "$(gofmt -l .)"', 'main.go'],
    ['go vet ./...', 'main.go'],
    ['tsc --project src', 'src/index.ts'],
    ['python -m compileall src', 'src/__init__.py'],
    ['sh -c "npx eslint src/index.js"', 'src/index.js'],
    ['npm run lint', 'src/lint.js'],
    ['node tools/check.js src src/a.js', 'src/index.js'],
    ['node tools/check.js src src/a.js', 'src/a.js'],
    ['test -f docs/index.html', 'docs/index.html'],
    ['npx eslint --fix-dry-run src/a.js', 'src/a.js'],
    ['npx eslint --ignore-pattern="src/gen/**" src', 'src/gen/a.js'],
    ['go build ./...', 'cmd/app/main.go'],
    ['cargo build -p core', 'crates/core/src/lib.rs'],
    ['cargo clippy -p core -- -D warnings', 'crates/core/src/lib.rs'],
    ['bandit -r src', 'src/__init__.py'],
    ['python -m coverage run -m pytest tests', 'src/run.py'],
    ['git diff --exit-code --ignore-all-space -- src/gen.ts', 'src/gen.ts'],
    ['./scripts/check.sh README.md', 'README.md'],
    ['pnpm prettier --check "src/**/*.ts"', 'src/a.ts'],
    ['node node_modules/.bin/eslint src/*.js', 'src/a.js'],
    ['eslint --no-eslintrc src/*.js', 'src/a.js'],
    ['gcc -Wall -c src/a.c -o /tmp/a.o', 'src/a.c'],
    ['perl -c lib/A.pm', 'lib/A.pm'],
    ['npx ajv validate -s schema.json -d "data/*.json"', 'data/a.json'],
    ["awk 'length > 120 {exit 1}' src/*.c", 'src/a.c'],
    ['head -1 src/a.c | grep -q License', 'src/a.c'],
    ['test "$(head -1 src/a.c)" = "/* License */"', 'src/a.c'],
    ['diff <(sort docs/words.txt) docs/words.txt', 'docs/words.txt'],
    ['pip install -e ./backend && mypy backend', 'backend/app.py'],
    ['npm install && npx eslint src', 'src/a.js'],
    ['celery -A app inspect', 'tasks/mail.py'],
    ['python -c "import app"', 'app.py'],
    [`node -e "require('./src/index.js')"`, 'src/index.js'],
  ];
  assert.deepEqual(await kept('checks', cases), []);
});

test('contributors add to tests, not to what runs them', async () => {
  const open: Case[] = [
    ['npx mocha test/parser.js', 'test/parser.js'],
    ['node --test', 'test/a.test.js'],
    ['node test/parser.test.js', 'test/parser.test.js'],
    ['for f in test/*.js; do node "$f"; done', 'test/parser.js'],
    ['python -m unittest tests.test_parser', 'tests/test_parser.py'],
    ['python -m coverage run -m pytest tests/parser.py', 'tests/parser.py'],
    ['go build -o /tmp/app ./cmd/app && ./tests/try.sh /tmp/app', 'cmd/app/main.go'],
    ['npx jest --testPathPattern=test/parser.js', 'test/parser.js'],
  ];
  assert.deepEqual(await kept('tests', open), []);
  const closed: Case[] = [
    ['npx mocha tools/all.js', 'tools/all.js'],
    ['npx mocha --require test/setup.js', 'test/setup.js'],
    ['node test/run.test.js', 'test/run.test.js'],
    ['python tests/test_runner.py', 'tests/test_runner.py'],
    ['for f in test/*.sh; do sh "$f"; done', 'test/a.sh'],
    ['npx mocha --reporter test/report.js test/parser.js', 'test/report.js'],
    ['npx jest --globalSetup=test/start.js', 'test/start.js'],
  ];
  assert.deepEqual(await kept('tests', closed), all(closed));
});

test('a program that one command builds and a check runs is kept from contributors', async () => {
  const parsed = await parsePolicy(`version: 1
enabled: true
tasks: {types: [documentation]}
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/node:24@sha256:${'a'.repeat(64)}
  prepare: [go build -o /tmp/lint ./tools/lint, go build -o /tmp/app ./cmd/app]
  tests: ['/tmp/app --version']
  checks: [/tmp/lint src]
`);
  assert.ok(parsed.ok);
  assert.notEqual(commandRunning(parsed.policy, 'tools/lint/main.go'), null);
  assert.equal(commandRunning(parsed.policy, 'cmd/app/main.go'), null, 'only the tests run it');
});

test('the longest commands are read and compared in a moment', async () => {
  for (const unit of [
    'a/',
    '$a/',
    '"a" ',
    '; sh ',
    '-c "',
    "'",
    '\\',
    '*',
    '../',
    'x=',
    '{',
    '-r a ',
    '"$(',
    '--a=b.c ',
    '(./',
    'cc -o a a;',
  ]) {
    const run = `sh ${unit.repeat(400)}`.slice(0, 390).trim();
    const plan = { tests: Array(10).fill(run), checks: Array(10).fill(run) };
    const policy = { ...(await policyWith('checks', 'true')), test_plan: plan } as Policy;
    const start = process.cpuUsage();
    for (let file = 0; file < 20; file++) commandRunning(policy, `${'folder/'.repeat(30)}${file}.js`);
    const { user, system } = process.cpuUsage(start);
    assert.ok((user + system) / 1000 < 150, `${JSON.stringify(unit)}: ${(user + system) / 1000} ms`);
  }
});

test('a command with the name of something that every object has is a command like any other', async () => {
  const cases = ['constructor', 'toString', '__proto__', 'hasOwnProperty'].map(
    (name): Case => [`${name} tools/a.js`, 'tools/a.js'],
  );
  assert.deepEqual(await kept('checks', cases), all(cases));
});

test('a script is kept however the command names its folder', async () => {
  const cases: Case[] = [
    ['pnpm --dir tools exec node check.js', 'tools/check.js'],
    ['pnpm --dir=tools exec node check.js', 'tools/check.js'],
    ['pnpm -Ctools exec node check.js', 'tools/check.js'],
    ['pnpm --dir tools exec node check', 'tools/check.js'],
    ['pnpm --filter ./tools exec node check.js', 'tools/check.js'],
    ['pnpm -F lint exec node check.js', 'tools/check.js'],
    ['env -Ctools node check.js', 'tools/check.js'],
    ['env -C tools node check', 'tools/check.js'],
    ['test -z "`cd tools && node check.js`"', 'tools/check.js'],
  ];
  assert.deepEqual(await kept('checks', cases), all(cases));
});

test('a module that the test command loads first is no test, whatever its name says', async () => {
  const file = 'tests/setup.test.js';
  const cases: Case[] = [
    ['node --require ./tests/setup.test.js --test', file],
    ['node -r ./tests/setup.test --test', file],
    ['node --import=./tests/setup.test.js --test', file],
    ['node --loader ./tests/setup.test.js --test', file],
    ['NODE_OPTIONS="--require ./tests/setup.test.js" node --test', file],
    ['npx mocha -r tests/setup.test.js "tests/**/*.test.js"', file],
  ];
  assert.deepEqual(await kept('tests', cases), all(cases));
  assert.deepEqual(await kept('tests', [['node --require ./tests/setup.js --test', 'tests/a.test.js']]), []);
});
