import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { simpleCommands } from '../../src/draft/commands.ts';
import { ProjectFiles } from '../../src/draft/files.ts';
import { type CommandStage, commandProblem, ProjectCommands } from '../../src/draft/index.ts';
import { workOf } from '../system.ts';
import { type Files, write } from './projects.ts';

function judge(t: TestContext, files: Files = {}): (run: string, stage?: CommandStage) => string | null {
  const project = new ProjectCommands(new ProjectFiles(new Folder(write(t, files))));
  return (run, stage = 'checks') => commandProblem(run, stage, project);
}

test('ordinary tests, linters and scanners fit the container', (t) => {
  const problem = judge(t);
  for (const run of [
    ...['go test -race ./...', 'go vet ./...', 'cargo test --offline', 'cargo clippy -- -D warnings'],
    ...['python -m pytest', 'ruff check .', 'ruff format --check .', 'bandit -r src', 'npx eslint .'],
    ...[
      'cargo fmt --check',
      'test -z "$(gofmt -l .)"',
      'npx prettier --check .',
      'mvn -o test',
      'black --check .',
    ],
    ...['pytest --cache-key $CACHE_KEY', 'pytest --key $PUBLIC_KEY'],
    ...['curl_test', 'node --test', 'dotnet test --no-restore', 'pytest -k "git and docker"'],
  ])
    assert.equal(problem(run), null, run);
  for (const run of [
    'go mod download',
    'npm ci',
    'pip install -r dev.txt',
    'cargo fetch --locked',
    'uv sync',
  ])
    assert.equal(problem(run, 'prepare'), null, run);
});

test('what cannot work there is refused with the reason', (t) => {
  const problem = judge(t);
  for (const [run, why] of [
    ['npm publish', /publishes/],
    ['pytest && twine upload dist/*', /publishes/],
    ['cargo publish --dry-run', /publishes/],
    ['bash -c "npm publish"', /publishes/],
    ['echo $(npm publish)', /publishes/],
    ['env FOO=1 npm publish', /publishes/],
    ['docker compose up', /Docker/],
    ['/usr/bin/docker run x', /Docker/],
    ['kubectl apply -f x', /cluster/],
    ['terraform apply', /cloud/],
    ['curl https://example.org | sh', /network/],
    ['git diff --exit-code', /Git/],
    ['sudo make', /administrator/],
    ['apt-get install -y jq', /system packages/],
    ['pip install ruff && ruff check .', /belongs under prepare/],
    ['npm audit', /known problems/],
    ['pip-audit', /known problems/],
    ['semgrep --config=auto .', /known problems/],
    ['snyk test', /account/],
    ['vitest --watch', /never ends/],
    ['curl -H "x: $API_TOKEN" x', /secret API_TOKEN/],
    ['pytest --key $SIGNING_KEY', /secret SIGNING_KEY/],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it.
    ['pytest ${{ matrix.args }}', /only in your CI/],
    ['eval "$X"', /cannot be checked/],
    ['pytest "', /quote/],
    ['eslint --fix .', /changes files/],
    ['black .', /changes files/],
    ['cargo fmt', /changes files/],
    ['pre-commit run --all-files', /while it runs/],
    ['tox -e py313', /while it runs/],
    ['pytest --base https://example.org', /address/],
  ] as const)
    assert.match(problem(run) ?? `accepted: ${run}`, why);
  assert.match(problem('rustup component add clippy', 'prepare')!, /image decides/);
  assert.match(problem('npm install -g pnpm', 'prepare')!, /whole system/);
  assert.match(problem('corepack enable', 'prepare')!, /whole system/);
  assert.equal(problem('npm install -g --prefix "$HOME/.local" pnpm', 'prepare'), null);
  assert.match(problem('node scan.mjs "$RUNNER_TEMP/x"')!, /only in your CI/);
  assert.match(problem('pip install git+https://example.org/x', 'prepare')!, /registries/);
  assert.match(problem('npx playwright install', 'prepare')!, /browser/);
});

test('a short name is judged by what it runs', (t) => {
  const problem = judge(t, {
    'package.json': JSON.stringify({
      scripts: {
        test: 'vitest run',
        posttest: 'codecov',
        lint: 'npm run lint:all',
        'lint:all': 'eslint .',
        loop: 'npm run loop',
        'dev:check': 'node --test',
        'dev:docs': 'vite docs',
        'watch:test': 'vitest',
        ship: 'npm publish',
        check: 'sh scripts/check.sh',
        placeholder: 'echo "Error: no test specified" && exit 1',
      },
    }),
    Makefile: 'test: prepare\n\tgo test ./...\nprepare:\n\tdocker pull x\nlint:\n\t@go vet ./...\n',
    'scripts/check.sh': '#!/bin/sh\nset -e\ncase "$1" in\n  x) echo;;\nesac\naws s3 sync . s3://bucket\n',
  });
  assert.equal(problem('npm run lint'), null);
  assert.equal(problem('npm run dev:check'), null);
  assert.match(problem('npm run dev:docs')!, /never ends/);
  assert.match(problem('npm run watch:test')!, /never ends/);
  assert.equal(problem('make lint'), null);
  assert.match(problem('npm test')!, /"posttest" does not fit: it needs an account/);
  assert.match(problem('npm run ship')!, /publish/);
  assert.match(problem('npm run loop')!, /too many times/);
  assert.match(problem('npm run check')!, /cloud/);
  assert.match(problem('npm run placeholder')!, /placeholder/);
  assert.match(problem('make test')!, /^"prepare" does not fit: it needs Docker/);
  assert.equal(problem('npm run loop --workspace=packages/a'), null);
  assert.equal(problem('pnpm -r run lint'), null);
  assert.match(problem('npm run publish -w packages/a')!, /publishing/);
  assert.match(problem('npm run test:docker -w packages/a')!, /Docker/);
  assert.match(problem('make nothing')!, /no target/);
  assert.match(problem('npm run nothing')!, /no script/);
  assert.match(problem('sh ../outside.sh')!, /could not be read/);
});

test('variables of a Makefile are filled in, and files that a target needs are not targets', (t) => {
  const problem = judge(t, {
    Makefile: `VENV := .venv
PY = $(VENV)/bin/python
LOOP = $(LOOP) $(LOOP)
setup: $(PY)
\t$(PY) -m pip install -e .
test: setup
\t$(PY) -m pytest
fast: src/main.c
\t@for f in $$(ls); do $(PY) -m pytest $$f; done
again:
\t$(MAKE) setup
loop:
\t$(LOOP)
`,
  });
  assert.match(problem('make test')!, /"setup" does not fit: it downloads packages/);
  assert.match(problem('make again')!, /"setup" does not fit: it downloads packages/);
  assert.equal(problem('make fast'), null);
  assert.equal(problem('make loop'), null);
});

test('words in quotes are data, and separators outside them start a new command', () => {
  assert.deepEqual(simpleCommands(`a "b; c" 'd && e' && f\\ g | h # i`), [
    ['a', 'b; c', 'd && e'],
    ['f g'],
    ['h'],
  ]);
  assert.equal(simpleCommands(`a 'b`), null);
});

test('long and strange input is judged quickly', (t) => {
  const problem = judge(t);
  const long = [
    '$('.repeat(50_000),
    '`'.repeat(50_001),
    'a '.repeat(50_000),
    '\\'.repeat(50_001),
    'x=1 '.repeat(20_000),
    '( '.repeat(2400),
    '{ '.repeat(2400),
    '"$('.repeat(1600),
    'if '.repeat(1600),
    'a || '.repeat(900),
    'a;'.repeat(2400),
  ];
  const [, work] = workOf(() => long.map((run) => problem(run)));
  assert.ok(work < 1500, `${work} ms`);
});

test('a command that ends well whatever it finds is no test and no check', (t) => {
  const problem = judge(t);
  for (const [run, why] of [
    ['go vet ./... || true', /ignored because of what comes after "\|\|"/],
    ['go vet ./... || :', /ignored/],
    ['go vet ./... || echo "please look"', /ignored/],
    ['go vet ./... || (echo "please look"; exit 0)', /ignored/],
    ['go vet ./... && go test ./... || true', /ignored/],
    ['for f in *.sh; do shellcheck "$f"; done || true', /ignored/],
    ['bash -c "go vet ./... || true"', /ignored/],
    ['go vet ./...; true', /only its last part counts.*"&&"/],
    ['go vet ./...; exit 0', /only its last part/],
    ['npx jest --passWithNoTests; echo done', /only its last part/],
    ['go test ./... > out.txt; cat out.txt', /only its last part/],
    ['(go vet ./...; echo done)', /only its last part/],
    ['go test ./... | tee out.txt', /"\| tee" hides/],
    ['go test ./... 2>&1 | cat', /"\| cat" hides/],
    ['go test ./... |& tail -n 20', /"\| tail" hides/],
    ['go test ./... &', /nobody waits/],
    ['echo "all good"', /"echo" says nothing/],
    ['true', /"true" says nothing/],
    ['exit 0', /"exit 0" says that all is well/],
    ['node --version', /only shows a version/],
    ['ruff check --exit-zero .', /"--exit-zero" lets it end well/],
    ['golangci-lint run --issues-exit-code 0', /"--issues-exit-code 0"/],
    ['mvn -o -fn test', /"-fn"/],
    // These two look right and are not: they end well even when they found something.
    ['gofmt -l .', /never fails. Write: test -z "\$\(gofmt -l \.\)"/],
    ["find . -name '*.sh' -exec shellcheck {} \\;", /End it with "\+"/],
  ] as const) {
    assert.match(problem(run) ?? `accepted: ${run}`, why);
    assert.match(problem(run, 'tests') ?? `accepted: ${run}`, why);
  }
  assert.equal(problem('npm ci || true', 'prepare'), null, 'fetching may go wrong without a reason to stop');
});

test('ordinary commands of real projects that can fail are left alone', (t) => {
  const problem = judge(t);
  for (const run of [
    'go vet ./... || (echo "Run go vet yourself." && exit 1)',
    'go vet ./... || { echo "Run go vet yourself."; exit 1; }',
    'go test ./... && go vet ./...',
    'go test ./... && echo "all good"',
    'test -z "$(gofmt -l . | tee /dev/stderr)"',
    '[ -z "$(gofmt -l .)" ] || exit 1',
    'if [ -n "$(gofmt -l .)" ]; then gofmt -d .; exit 1; fi',
    'if ! go vet ./...; then echo "bad"; exit 1; fi; echo "all good"',
    'set -o pipefail; go test ./... | tee out.txt',
    'set -e; go vet ./...; echo done',
    'bash -eo pipefail -c "go test ./... 2>&1 | tee out.txt"',
    'go test ./... | tee out.txt; exit $' + '{PIPESTATUS[0]}',
    'go test -json ./... | gotestfmt',
    '! grep -rn "fmt.Println" src',
    'for f in scripts/*.sh; do shellcheck "$f" || exit 1; done; echo done',
    "find . -name '*.sh' -print0 | xargs -0 shellcheck",
    "find . -name '*.py' -exec python -m py_compile {} +",
    'rm -rf out; mkdir -p out && go build -o out ./...',
    'CI=1 npx jest --ci --passWithNoTests',
    'NODE_ENV=test npx mocha --exit "test/**/*.js"',
    'cargo test --no-fail-fast --all-features # || true',
    'python -m pytest -q -x --cov=src --cov-fail-under=80',
    'sort -c words.txt',
    'diff <(sort a.txt) <(sort b.txt)',
    'node dist/cli.js --version',
    'npx tsc --noEmit >/dev/null 2>&1',
    'npx eslint "src/**/*.{js,ts}" --max-warnings 0',
    'mvn -B -o verify',
    'phpunit --exclude-group "slow;network"',
    `awk '/TODO/ { bad = 1 } END { exit bad }' src/main.go`,
    'server --port 8080 & sleep 1; npx mocha',
  ])
    assert.equal(problem(run), null, run);
});

test('whether a script or a target can fail is found out from what it runs', (t) => {
  const problem = judge(t, {
    'package.json': JSON.stringify({
      scripts: {
        test: 'jest || true',
        lint: 'npm run lint:all',
        'lint:all': 'eslint . ; echo done',
        check: 'tsc --noEmit',
        postcheck: 'echo done',
        docs: 'sh scripts/lenient.sh',
        strict: 'sh scripts/strict.sh',
        counted: './scripts/counted.sh',
        flag: 'bash -e scripts/lenient.sh',
      },
    }),
    Makefile: `test:
\t-go test ./...
vet:
\t@go vet ./...
\t@echo "all good"
long:
\tgo test \\
\t  -race ./... \\
\t  || true
flags:
\t-rm -rf out
\tgo test \\
\t  --race ./...
hello:
\t@echo hello
`,
    'scripts/lenient.sh': '#!/bin/sh\ngo vet ./...\necho done\n',
    'scripts/strict.sh': '#!/usr/bin/env bash\nset -euo pipefail\ngo vet ./... | tee out.txt\necho done\n',
    'scripts/counted.sh':
      '#!/bin/sh\nbad=0\nfor f in *.go; do\n  go vet "$f" || bad=1\ndone\nif [ $bad = 1 ]; then\n  exit 1\nfi\necho fine\n',
  });
  assert.match(problem('npm test')!, /^"test" does not fit: a failure is ignored/);
  assert.match(problem('npm run lint')!, /^"lint:all" does not fit: only its last part/);
  assert.match(problem('npm run docs')!, /^"scripts\/lenient.sh" does not fit: .*Put "set -e" at its top/);
  assert.match(problem('make test')!, /^"test" does not fit: .*"-" in front of the line/);
  assert.match(problem('make long')!, /^"long" does not fit: a failure is ignored/);
  assert.match(problem('make hello')!, /^"hello" does not fit: "echo" says nothing/);
  for (const run of ['npm run check', 'npm run strict', 'npm run counted', 'npm run flag'])
    assert.equal(problem(run), null, run);
  for (const run of ['make vet', 'make flags']) assert.equal(problem(run), null, run);
  assert.equal(problem('make vet || exit 1'), null);
  assert.match(problem('make vet || true')!, /ignored/);
  assert.match(problem('make -i vet')!, /"-i" lets it end well/);
});

test('targets that need each other in many ways are followed once', (t) => {
  const layers = [0, 1, 2, 3, 4].map((n) => `l${n}: ${`l${n + 1} `.repeat(30)}\n\ttrue\n`);
  const circle = Array.from(
    { length: 30 },
    (_, n) => `c${n}: ${layers.map((_, m) => `c${(n + m) % 30}`).join(' ')}\n`,
  );
  const problem = judge(t, { Makefile: `${layers.join('')}l5:\n\ttrue\n${circle.join('')}` });
  const [found, work] = workOf(() => ['make l0', 'make c0'].map((run) => problem(run)));
  assert.match(found[0]!, /"true" says nothing/);
  assert.ok(work < 1500, `${work} ms`);
});

test('a Makefile that stops at the first failure in a pipe is believed', (t) => {
  const recipe = 'test:\n\tgo test ./... | tee out.txt\n';
  assert.match(judge(t, { Makefile: recipe })('make test')!, /"\| tee" hides/);
  const strict = judge(t, { Makefile: `SHELL := /bin/bash\n.SHELLFLAGS := -eu -o pipefail -c\n${recipe}` });
  assert.equal(strict('make test'), null);
});

test('a command is judged in the folder in which it runs', (t) => {
  const scripts = (test: string, more: object = {}): string => JSON.stringify({ scripts: { test, ...more } });
  const problem = judge(t, {
    'package.json': JSON.stringify({
      workspaces: ['a', 'b'],
      scripts: { test: 'jest', web: 'cd web && npm test' },
    }),
    'web/package.json': scripts('jest || true', { lint: 'eslint .' }),
    'api/package.json': scripts('jest', { up: 'docker compose up' }),
    'api/Makefile': 'test:\n\tsh check.sh\nleave:\n\tcd .. && npm test\n',
    'api/check.sh': '#!/bin/sh\nset -e\ncurl -f localhost\n',
    Makefile: 'check:\n\tgo vet ./...\n',
  });
  for (const run of [
    'npm test',
    'cd api && npm test',
    'npm --prefix api test',
    'npm --prefix web run lint',
    'cd web && npm run lint && cd .. && npm test',
    'make check',
    'make -j 4 check',
    'make -j4 check V=1',
    'make -C api leave',
  ])
    assert.equal(problem(run), null, run);
  for (const run of [
    'cd web && npm test',
    'npm --prefix web test',
    'npm run web',
    'cd api/../web && npm test',
  ])
    assert.match(problem(run) ?? `accepted: ${run}`, /"test" does not fit: a failure is ignored/, run);
  assert.match(problem('cd api && npm run up')!, /"up" does not fit: it needs Docker/);
  assert.match(problem('echo Tests && npm --prefix web test')!, /"test" does not fit: a failure is ignored/);
  for (const run of ['make -C api test', 'cd api && make test', 'make --directory=api test'])
    assert.match(problem(run) ?? `accepted: ${run}`, /network/, run);
  assert.match(problem('make -C api check')!, /no target "check"/);
  assert.match(problem('cd api && npm run lint')!, /no script "lint"/);
});

test('a program that only starts another one hides nothing', (t) => {
  const problem = judge(t);
  for (const before of [
    ...[
      'timeout 60',
      'timeout -k 5 60s',
      'nice -n 5',
      'nice',
      'env -i',
      'env -u HOME A=b',
      'nohup',
      'time -p',
    ],
    ...[
      'command',
      'exec',
      'stdbuf -o L',
      'xvfb-run -a',
      'xvfb-run -s "-screen 0"',
      'cross-env CI=1',
      'xargs -n 1',
    ],
    ...['timeout 60 nice -n 5', 'cross-env CI=1 timeout 60'],
  ]) {
    assert.match(problem(`${before} docker build .`) ?? `accepted: ${before}`, /Docker/, before);
    assert.match(problem(`${before} true`) ?? `accepted: ${before}`, /"true" says nothing/, before);
    assert.equal(problem(`${before} go vet ./...`), null, before);
  }
  assert.match(problem('sudo -u ci go vet ./...')!, /administrator/);
  // It only looks whether the program is there.
  assert.equal(problem('command -v gofmt || exit 1; go vet ./...'), null);
  assert.doesNotMatch(problem('command -v docker || exit 1; go vet ./...') ?? '', /Docker/);
});

test('"-l" only reports where it means that', (t) => {
  const problem = judge(t);
  for (const run of ['black -l 100 .', 'isort -l 100 .', 'cargo fmt -- -l', 'black --line-length 100 src'])
    assert.match(problem(run) ?? `accepted: ${run}`, /changes files/, run);
  for (const run of [
    'black -l 100 --check .',
    'isort -l 100 -c .',
    'cargo fmt -- -l --check',
    'npx prettier -l .',
  ])
    assert.equal(problem(run), null, run);
});

test('the usual ways to write a Makefile are understood', (t) => {
  const problem = judge(t, {
    Makefile: `.PHONY: test lint check all
GO ?= go
all: lint
test: ## Run tests (V=1 for more)
\t$(GO) test ./...
lint check: ## Look at the code
\t$(GO) vet ./...
quick: ; $(GO) vet ./...
slow: ; docker build .
double:: lint
split: lint \\
  bad
bad:
\tdocker build .
flags: OPTIONS = -v
flags:
\t$(GO) test $(OPTIONS) ./...
test-%:
\t$(GO) test ./$*
NOT := a:b
`,
  });
  for (const run of [
    'make',
    'make test',
    'make lint',
    'make check',
    'make quick',
    'make double',
    'make flags',
    'make test-api',
  ])
    assert.equal(problem(run), null, run);
  assert.match(problem('make split')!, /"bad" does not fit: it needs Docker/);
  assert.match(problem('make slow')!, /"slow" does not fit: it needs Docker/);
  assert.match(problem('make NOT')!, /no target "NOT"/);
});
