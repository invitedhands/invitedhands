import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { manualDefaults, survey } from '../../src/draft/index.ts';
import { linkFile, linkFolder, NO_MODES, workOf } from '../system.ts';
import { GO, NEARLY_NOTHING, NPM, PYTHON, RUST, write } from './projects.ts';

const runs = (found: ReturnType<typeof survey>, problem: boolean): string[] =>
  found.commands.filter((item) => (item.problem !== null) === problem).map(({ run }) => run);

test('an npm project: commands of CI with their places, tools, labels and versions', (t) => {
  const found = survey(write(t, NPM));
  assert.deepEqual(runs(found, false), [
    'npm ci',
    'npm run lint',
    'npm run format:check',
    'npm run typecheck',
    'npm test',
  ]);
  assert.deepEqual(found.commands.find(({ run }) => run === 'npm run lint')?.source, {
    path: '.github/workflows/ci.yml',
    line: 11,
    quote: '- run: npm run lint',
  });
  assert.match(found.commands.find(({ run }) => run === 'npm run release')!.problem!, /publish/);
  assert.match(found.commands.find(({ run }) => run === 'npm audit')!.problem!, /no network/);
  assert.deepEqual(
    ['npm test', 'npm run lint', 'npm run format:check', 'npm run typecheck', 'npm ci'].map(
      (run) => found.commands.find((item) => item.run === run)?.kind,
    ),
    ['test', 'lint', 'format', 'types', 'install'],
  );
  const tools = found.tools.map(({ name }) => name);
  for (const name of ['ESLint', 'Prettier', 'TypeScript', 'Vitest']) assert.ok(tools.includes(name), name);
  assert.deepEqual(
    found.labels.map(({ name, type, source }) => [name, type, source.line]),
    [['kind/bug', 'bugfix', 3]],
  );
  assert.deepEqual(
    found.versions.map(({ language, version }) => [language, version]),
    [['Node.js', '24']],
  );
  assert.equal(found.sign_off, null);
  assert.equal(found.coverage.complete, true);
});

test('Python, Go and Rust projects: every fact names the line it comes from', (t) => {
  const python = survey(write(t, PYTHON));
  assert.deepEqual(python.sign_off?.source, {
    path: 'CONTRIBUTING.rst',
    line: 4,
    quote: 'Sign your commits with git commit -s. We use the DCO.',
  });
  assert.ok(python.commands.some(({ run, kind }) => run.startsWith('bandit') && kind === 'security'));
  assert.ok(python.protect.some(({ glob }) => glob === 'ledger/migrations/**'));

  const go = survey(write(t, GO));
  assert.deepEqual(runs(go, false).slice(0, 2), ['make test', 'make lint']);
  assert.match(go.commands.find(({ run }) => run === 'docker build .')!.problem!, /Docker/);
  assert.match(go.commands.find(({ run }) => run === 'govulncheck ./...')!.problem!, /known problems/);

  const rust = survey(write(t, RUST));
  assert.deepEqual(runs(rust, false), ['cargo test --all']);
  assert.match(
    rust.commands.find(({ run }) => run.startsWith('cargo clippy'))!.problem!,
    /clippy is not part of the official images/,
  );
  assert.match(rust.commands.find(({ run }) => run === 'cargo publish')!.problem!, /publishes/);
});

test('a project with one page is described without any invention', (t) => {
  const found = survey(write(t, NEARLY_NOTHING));
  assert.deepEqual(found.documents, [{ path: 'README.md', kind: 'readme' }]);
  for (const key of ['commands', 'tools', 'versions', 'manifests', 'languages', 'labels', 'protect'] as const)
    assert.deepEqual(found[key], [], key);
  assert.equal(found.licence, null);
  assert.equal(found.commits, null);
});

test('links are not followed, neither to files nor to folders', (t) => {
  const outside = write(t, { 'CONTRIBUTING.md': 'We use the DCO.\n', 'package.json': NPM['package.json']! });
  const root = write(t, NEARLY_NOTHING);
  linkFolder(outside, path.join(root, 'docs'));
  linkFolder(outside, path.join(root, 'more'));
  const files = ['CONTRIBUTING.md', 'package.json'].filter((name) =>
    linkFile(t, path.join(outside, name), path.join(root, name)),
  );
  const found = survey(root);
  assert.equal(found.sign_off, null);
  assert.deepEqual(found.commands, []);
  assert.deepEqual(found.manifests, []);
  assert.ok(
    found.coverage.notes.some((note) => note.startsWith(`${files.length + 2} links were not followed`)),
  );
});

test('a very large file is skipped, said so, and costs no time', (t) => {
  const root = write(t, { ...NEARLY_NOTHING, 'CONTRIBUTING.md': '' });
  truncateSync(path.join(root, 'CONTRIBUTING.md'), 100 * 1024 * 1024);
  const [found, work] = workOf(() => survey(root));
  assert.ok(work < 1000, `${work} ms`);
  assert.ok(found.coverage.bytes < 1000);
  assert.ok(found.coverage.notes.includes('CONTRIBUTING.md was not read: it is too large.'));
});

test('a large lock file is not read again for each script', (t) => {
  const names = Array.from({ length: 300 }, (_, index) => [`lint:${index}`, 'eslint .']);
  const root = write(t, {
    'package.json': JSON.stringify({ scripts: Object.fromEntries(names) }, null, 1),
    'pnpm-lock.yaml': '',
  });
  truncateSync(path.join(root, 'pnpm-lock.yaml'), 60 * 1024 * 1024);
  const [found, work] = workOf(() => survey(root));
  assert.ok(work < 2000, `${work} ms`);
  assert.equal(found.commands[0]?.run, 'pnpm run lint:0');
});

test('one folder without read rights and one impossible name do not end the survey', {
  skip: NO_MODES,
}, (t) => {
  const root = write(t, {
    ...NPM,
    'package.json': JSON.stringify({
      scripts: { lint: './closed/lint.sh', format: `./${'x'.repeat(300)}`, typecheck: 'tsc' },
    }),
    'closed/lint.sh': 'true\n',
  });
  chmodSync(path.join(root, 'closed'), 0o000);
  let found: ReturnType<typeof survey>;
  try {
    found = survey(root);
  } finally {
    // The folder could not be removed after the test otherwise.
    chmodSync(path.join(root, 'closed'), 0o700);
  }
  assert.deepEqual(
    found.documents.map(({ kind }) => kind),
    ['contributing', 'issue_template'],
  );
  assert.ok(found.commands.some(({ run }) => run === 'npm run typecheck'));
  assert.equal(found.coverage.complete, true);
});

test('files that may hold secrets are never opened, and a secret in another file is not quoted', (t) => {
  const key = ['ghp', 'a1B2'.repeat(9)].join('_');
  const root = write(t, {
    '.env': 'signed-off-by\n',
    '.npmrc': `//registry.npmjs.org/:_authToken=${key}\n`,
    'secrets/contributing.md': 'We use the DCO.\n',
    'CONTRIBUTING.md': `The DCO bot uses ${key}\n`,
    '.github/workflows/ci.yml': `on: push\njobs:\n  a:\n    steps:\n      - run: TOKEN=${key} npm test\n`,
  });
  const text = JSON.stringify(survey(root));
  assert.ok(!text.includes(key));
  assert.ok(!text.includes('.env'));
});

test('reading stops at each limit and says that something may be missing', (t) => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`src/file${index}.ts`, 'x\n']));
  const root = write(t, { ...many, ...NPM });
  mkdirSync(path.join(root, 'a/b/c/d'), { recursive: true });
  writeFileSync(path.join(root, 'a/b/c/d/deep.py'), '');
  const files = survey(root, { limits: { files: 20 } });
  assert.equal(files.coverage.complete, false);
  assert.ok(files.coverage.files <= 20);
  const depth = survey(root, { limits: { depth: 2 } });
  assert.equal(depth.coverage.complete, false);
  assert.ok(!depth.languages.some(({ name }) => name === 'Python'));
  const bytes = survey(root, { limits: { total_bytes: 10 } });
  assert.equal(bytes.coverage.complete, false);
  let now = 0;
  const late = survey(root, { clock: () => (now += 400), limits: { ms: 1000 } });
  assert.equal(late.coverage.complete, false);
  assert.ok(late.coverage.notes.some((note) => note.includes('stopped after 1 seconds')));
});

test('only pages that ask contributors for something count as a request to sign', (t) => {
  const line = '| `etiquette.py` | anti-AI / CLA / opt-out |\n';
  const pages = { 'docs/ARCHITECTURE.md': line, 'AGENTS.md': 'Look for a CLA.\n' };
  assert.equal(survey(write(t, pages)).sign_off, null);
  assert.equal(survey(write(t, { 'CONTRIBUTING.md': 'There is no CLA.\n' })).sign_off, null);
  assert.equal(survey(write(t, { 'CONTRIBUTING.md': 'Please sign our CLA first.\n' })).sign_off?.kind, 'cla');
});

test('a script over several lines is not torn into single commands', (t) => {
  const workflow = `on: push
jobs:
  a:
    steps:
      - run: |
          jq '.runs[] |= (
            npm test
          )' out.json
      - run: |
          cat <<EOF > x
          npm run lint
          EOF
      - run: |
          cd packages/a
          npm test
      - run: |
          pytest \\
            --strict
      - run: npm test
        working-directory: packages/b
`;
  assert.deepEqual(
    survey(write(t, { '.github/workflows/ci.yml': workflow })).commands.map(({ run, source }) => [
      run,
      source.line,
    ]),
    [
      ['cd packages/a && npm test', 15],
      ['pytest --strict', 17],
      ['cd packages/b && npm test', 19],
    ],
  );
});

test('what starts a workflow on a pull request is found however it is written', (t) => {
  const jobs = 'jobs:\n  a:\n    steps:\n      - run: npm test\n';
  const start = (on: string, rest = jobs): [number, string] | null => {
    const found = survey(write(t, { '.github/workflows/ci.yml': `name: CI\n${on}\n${rest}` }));
    return found.on_pull_request && [found.on_pull_request.line, found.on_pull_request.quote];
  };
  assert.deepEqual(start('on: pull_request'), [2, 'on: pull_request']);
  assert.deepEqual(start('"on": [push, pull_request]'), [2, '"on": [push, pull_request]']);
  assert.deepEqual(start('on:\n  - push\n  - pull_request'), [4, '- pull_request']);
  assert.deepEqual(start('on:\n  push:\n  pull_request:'), [4, 'pull_request:']);
  assert.deepEqual(start('on:\n  pull_request:\n    branches: [main]'), [3, 'pull_request:']);
  assert.deepEqual(start('on:\n  pull_request:\n    types: [labeled, opened]'), [3, 'pull_request:']);

  assert.equal(start('on:\n  pull_request:\n    types: [closed]'), null);
  assert.equal(start('on: [push, pull_request_target]'), null);
  assert.equal(start('on:\n  pull_request_target:\n    types: [opened]'), null);
  assert.equal(start('on: push\nenv:\n  on: pull_request'), null);
  assert.equal(
    start('on: pull_request', 'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v5\n'),
    null,
  );
  assert.equal(start('on: pull_request', 'jobs:\n  a:\n    steps:\n      - run: ""\n'), null);
  assert.equal(start('on: pull_request', 'jobs: {{{\n'), null);
  assert.equal(start('on: &a [pull_request]\nx: *a', 'jobs: *a\n'), null);
});

test('of several workflows on a pull request, the one that runs tests is named', (t) => {
  const workflow = (on: string, run: string): string =>
    `on: ${on}\njobs:\n  a:\n    steps:\n      - run: ${run}\n`;
  const files = {
    'go.mod': 'module example.org/x\n\ngo 1.25\n',
    '.gitlab-ci.yml': 'on: pull_request\njobs:\n  a:\n    steps:\n      - run: go test ./...\n',
    '.github/workflows/a-push.yml': workflow('push', 'go test ./...'),
    '.github/workflows/b-links.yml': workflow('pull_request', './check-links.sh'),
  };
  const named = (more: Record<string, string> = {}): string | undefined =>
    survey(write(t, { ...files, ...more })).on_pull_request?.path;
  assert.equal(named(), '.github/workflows/b-links.yml');
  assert.equal(
    named({ '.github/workflows/c-tests.yml': workflow('pull_request', 'go test ./...') }),
    '.github/workflows/c-tests.yml',
  );
});

test('a workflow that does not run the tests on every pull request is no reason to go without volunteers', (t) => {
  const tested = (on: string, job = '', step = ''): [boolean, string | undefined] => {
    const jobs = `jobs:\n  a:\n${job}    steps:\n      - run: go test ./...\n${step}`;
    const { tests_pull_requests: always, on_pull_request: named } = survey(
      write(t, {
        'go.mod': 'module example.org/x\n\ngo 1.25\n',
        '.github/workflows/ci.yml': `on:\n${on}\n${jobs}`,
      }),
    );
    return [always, named?.path];
  };
  const file = '.github/workflows/ci.yml';
  assert.deepEqual(tested('  pull_request:'), [true, file]);
  assert.deepEqual(tested('  pull_request:\n    paths-ignore: [docs/**]'), [true, file]);
  assert.deepEqual(tested('  pull_request:\n    paths: [docs/**]'), [false, file]);
  assert.deepEqual(tested('  pull_request:', "    if: github.event_name == 'push'\n"), [false, file]);
  assert.deepEqual(tested('  pull_request:', '', '        if: false\n'), [false, file]);
  assert.deepEqual(tested('  pull_request:', '', '        continue-on-error: true\n'), [false, file]);
});

test('broken and hostile files give no facts and no crash', (t) => {
  const root = write(t, {
    'package.json': '{ "scripts": { "test": ',
    'pyproject.toml': '\u0000\u0001',
    '.github/workflows/broken.yml': 'on: [push\n  jobs: {{{\n',
    '.github/workflows/bomb.yml': `a: &a [x,x]\nb: &b [*a,*a]\nc: &c [*b,*b]\njobs: *c\n`,
    '.github/workflows/odd.yml': 'jobs:\n  - run: 5\n  - run: [1, {a: 2}]\n  - run: "npm test\\u202e"\n',
    Makefile: `${'x'.repeat(200_000)}\n`,
    'labels.yml': '- name: x\n',
  });
  const found = survey(root);
  assert.deepEqual(runs(found, false), []);
  assert.ok(found.coverage.notes.includes('.github/workflows/broken.yml could not be understood.'));
});

test('a step that CI lets fail is no example for others', (t) => {
  const found = survey(
    write(t, {
      'go.mod': 'module example.org/x\n\ngo 1.25\n',
      '.github/workflows/ci.yml': `on: push
jobs:
  test:
    steps:
      - run: go test ./...
      - run: staticcheck ./...
        continue-on-error: true
      - run: go vet ./...
        continue-on-error: false
      - run: golangci-lint run
        continue-on-error: true
  nightly:
    continue-on-error: true
    steps:
      - run: go test -race ./...
      - run: go vet ./...
  versions:
    continue-on-error: \${{ matrix.experimental }}
    steps:
      - run: go build ./...
  strict:
    steps:
      - run: golangci-lint run
`,
      '.gitlab-ci.yml': 'lint:\n  allow_failure: true\n  script:\n    - gosec ./...\n',
    }),
  );
  const why = (run: string): string | null | undefined =>
    found.commands.find((item) => item.run === run)?.problem;
  for (const run of ['staticcheck ./...', 'go test -race ./...', 'gosec ./...'])
    assert.match(why(run)!, /goes on when it fails/, run);
  // The same command in a step that has to pass counts. An expression lets only some versions fail.
  for (const run of ['go test ./...', 'go vet ./...', 'go build ./...']) assert.equal(why(run), null, run);
  assert.equal(found.commands.find(({ run }) => run === 'golangci-lint run')?.source.line, 23);
  const taken = Object.values(manualDefaults(found)).flatMap((entries) => entries.map(({ value }) => value));
  assert.ok(taken.includes('go test ./...') && !taken.includes('go test -race ./...'));
  assert.ok(!taken.includes('gosec ./...') && !taken.includes('staticcheck ./...'));
});

const CI = '.github/workflows/ci.yml';
const steps = (...lines: string[]): string =>
  `on: pull_request\njobs:\n  a:\n    steps:\n${lines.map((line) => `      ${line}\n`).join('')}`;

test('each workflow of a project is looked at, however many there are', (t) => {
  const many = Array.from({ length: 50 }, (_, index) => String(index).padStart(2, '0'));
  const files = Object.fromEntries(
    many.flatMap((name) => [
      [`.github/workflows/w${name}.yml`, steps(`- run: node tools/t${name}.js`)],
      [`tools/t${name}.js`, ''],
    ]),
  );
  const found = survey(write(t, files));
  assert.equal(found.commands.length, 50);
  assert.equal(found.workflow_files.length, 50);
  assert.deepEqual(found.coverage, { ...found.coverage, complete: true, notes: [] });

  const lines = Array.from({ length: 200 }, (_, index) => `- run: npx eslint src/${index}`);
  const more = survey(write(t, { [CI]: steps(...lines) }));
  assert.equal(more.commands.length, 150);
  assert.match(more.coverage.notes.join(), /very many commands. Only the first 150/);
});

test('a command of CI from another folder says so, and is judged there', (t) => {
  const files = {
    [CI]: `on: push
defaults:
  run:
    working-directory: web
jobs:
  a:
    steps:
      - run: npm ci
      - run: npm test
      - run: npm test
        working-directory: api
      - run: |
          cd ..
          npm run lint
          cd ./api && npm run lint
      - run: npm run build
        working-directory: \${{ matrix.package }}
  b:
    defaults: { run: { working-directory: ./api/ } }
    steps: [{ run: npm run check }]
`,
    'package.json': '{"scripts":{"test":"exit 0","lint":"eslint ."}}',
    'web/package.json': '{"scripts":{"test":"node tools/check.js"}}',
    'web/tools/check.js': '',
    'api/package.json': '{"scripts":{"test":"jest || true","lint":"eslint ."}}',
  };
  const { commands } = survey(write(t, files));
  const ci = commands.filter(({ from }) => from === 'ci');
  assert.deepEqual(
    ci.map(({ run, kind, source }) => [run, kind, source.line]),
    [
      ['cd web && npm ci', 'install', 8],
      ['cd web && npm test', 'test', 9],
      ['cd api && npm test', 'test', 10],
      ['npm run lint', 'lint', 14],
      ['cd api && npm run lint', 'lint', 15],
      ['cd api && npm run check', 'lint', 20],
    ],
  );
  const [, web, api, , , check] = ci;
  assert.equal(web!.problem, null);
  assert.deepEqual(
    web!.files.map(({ path }) => path),
    ['web/tools/check.js'],
  );
  assert.match(api!.problem!, /"test" does not fit: a failure is ignored/);
  assert.match(check!.problem!, /no script "check"/);

  const circle = `version: 2.1
jobs:
  a:
    working_directory: ~/project
    steps:
      - run: { command: npm test, working_directory: web }
      - run: npm run lint
`;
  const inCircle = survey(write(t, { ...files, [CI]: '', '.circleci/config.yml': circle }));
  assert.deepEqual(
    inCircle.commands.filter(({ from }) => from === 'ci').map(({ run }) => run),
    ['cd web && npm test', 'npm run lint'],
  );
});

test('a command over several lines is read as YAML reads it, with the line where it starts', (t) => {
  const workflow = steps(
    '- run: >-',
    '    python -m pytest',
    '    --strict-markers',
    '    tests/unit',
    '- run: >',
    '    ruff check .',
    '',
    '    ruff format',
    '    --check .',
    '- run: "npm run a:b"',
    '- run:',
    '    mypy .',
  );
  assert.deepEqual(
    survey(write(t, { [CI]: workflow })).commands.map(({ run, source }) => [run, source.line]),
    [
      ['python -m pytest --strict-markers tests/unit', 6],
      ['ruff check .', 10],
      ['ruff format --check .', 12],
      ['npm run a:b', 14],
      ['mypy .', 16],
    ],
  );
});

test('packages are fetched in one step, and the tests run in another one', (t) => {
  const kinds = (...runs: string[]): string[][] =>
    survey(write(t, { [CI]: steps(...runs.map((run) => `- run: ${run}`)) })).commands.map(({ run, kind }) => [
      run,
      kind,
    ]);
  assert.deepEqual(
    kinds(
      'pip install -e .[test] && python -m pytest -x',
      'cd web && npm ci && npm run build && npm test',
      'npm exec eslint .',
      'python -m pip install -U pip && pip install -r dev.txt',
      'npm ci && npm test || exit 1',
    ),
    [
      ['pip install -e .[test]', 'install'],
      ['python -m pytest -x', 'test'],
      ['cd web && npm ci', 'install'],
      ['cd web && npm run build && npm test', 'test'],
      ['npm exec eslint .', 'lint'],
      ['python -m pip install -U pip && pip install -r dev.txt', 'install'],
      ['npm ci && npm test || exit 1', 'test'],
    ],
  );
});

test('what .gitattributes marks as not generated stays open', (t) => {
  const attributes = `# *.txt linguist-generated
*.pb linguist-generated
/dist/ -diff linguist-generated=true
vendored/* linguist-vendored
src/a.ts -linguist-generated
src/b.ts !linguist-vendored
src/c.ts linguist-generated=false
src/d.ts linguist-generated-not
`;
  assert.deepEqual(
    survey(write(t, { '.gitattributes': attributes })).protect.map(({ glob, source }) => [
      glob,
      source?.line,
    ]),
    [
      ['*.pb', 2],
      ['dist', 3],
      ['vendored/*', 4],
    ],
  );
});

test('labels are only what a file calls labels', (t) => {
  const { labels } = survey(
    write(t, {
      '.github/settings.yml': `repository:
  name: docs-tool
branches:
  - name: main
labels:
  - name: bug # crashes
    color: f00
  - { name: 'good, really' }
teams:
  - name: writers
`,
      '.github/ISSUE_TEMPLATE/bug.md':
        "---\nname: Report\nlabels: 'defect, needs triage'\n---\n**What I did**: [\n'\n",
      '.github/ISSUE_TEMPLATE/plain.md': 'labels: none\n---\n',
      '.github/ISSUE_TEMPLATE/idea.yml': 'name: Idea\nlabels: [enhancement, "team: docs"]\nbody: []\n',
      '.github/labels.yml': '- name: ui # the window\n- "name": docs\n',
    }),
  );
  assert.deepEqual(
    labels.map(({ name, source }) => `${source.path.replace('.github/', '')}:${source.line} ${name}`).sort(),
    [
      'ISSUE_TEMPLATE/bug.md:3 defect',
      'ISSUE_TEMPLATE/bug.md:3 needs triage',
      'ISSUE_TEMPLATE/idea.yml:2 enhancement',
      'ISSUE_TEMPLATE/idea.yml:2 team: docs',
      'labels.yml:1 ui',
      'labels.yml:2 docs',
      'settings.yml:6 bug',
      'settings.yml:8 good, really',
    ],
  );
});
