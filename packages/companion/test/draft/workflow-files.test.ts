import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { checkPath, parsePolicy } from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import { ProjectCommands } from '../../src/draft/commands.ts';
import { ProjectFiles } from '../../src/draft/files.ts';
import { manualDefaults, policyFile, survey, withSetting, withWorkflowFiles } from '../../src/draft/index.ts';
import { whatRuns } from '../../src/draft/workflow-files.ts';
import { type Files, write } from './projects.ts';

const CI = '.github/workflows/ci.yml';
const workflow = (steps: string, more = ''): string =>
  `on: pull_request\n${more}jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;

/** The files that the workflows run, each with the line that names it. */
const found = (t: TestContext, files: Files): string[] =>
  survey(write(t, files))
    .workflow_files.map(({ path, source }) => `${path} ${source ? `${source.path}:${source.line}` : '-'}`)
    .sort();

test('a script is found in the folder in which the workflow starts it', (t) => {
  const scripts = {
    'tools/check.sh': 'node lib/a.js\n',
    'tools/lib/a.js': '',
    'lib/a.js': '',
    'web/own.js': '',
  };
  const shapes: [steps: string, more?: string][] = [
    ['      - working-directory: tools\n        run: ./check.sh\n'],
    ['      - working-directory: ./tools/\n        run: bash check.sh\n'],
    ['      - run: cd tools && ./check.sh\n        shell: bash\n'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how workflows write it
    ['      - working-directory: ${{ github.workspace }}/tools\n        run: ./check.sh\n'],
  ];
  for (const [steps, more] of shapes) {
    const names = found(t, { [CI]: workflow(steps, more), ...scripts }).map((line) => line.split(' ')[0]);
    assert.deepEqual(names, ['tools/check.sh', 'tools/lib/a.js'], steps);
  }
  const lines =
    '      - run: |\n          set -e\n          cd tools\n          ./check.sh\n          cd ..\n          node web/own.js\n';
  assert.deepEqual(found(t, { [CI]: workflow(lines), ...scripts }), [
    `tools/check.sh ${CI}:9`,
    'tools/lib/a.js tools/check.sh:1',
    `web/own.js ${CI}:11`,
  ]);
  const everywhere = 'defaults:\n  run:\n    working-directory: tools\n';
  const usual = workflow(
    '      - run: ./check.sh\n      - run: node own.js\n        working-directory: web\n',
    everywhere,
  );
  assert.deepEqual(
    found(t, { [CI]: usual, ...scripts }).map((line) => line.split(' ')[0]),
    ['tools/check.sh', 'tools/lib/a.js', 'web/own.js'],
  );
});

test('names of scripts and targets are looked up in the part of the project that the command means', (t) => {
  const check = JSON.stringify({ name: '@org/site', scripts: { check: 'node check.js' } });
  const files = {
    'package.json': JSON.stringify({ scripts: { check: 'node top.js', all: 'npm --prefix web run check' } }),
    'top.js': '',
    Makefile: 'all:\n\t$(MAKE) -C web check\ncheck:\n\tnode top.js\n',
    'web/package.json': check,
    'web/Makefile': 'check:\n\tnode check.js\n',
    'web/other.mk': 'check:\n\tnode other.js\n',
    'web/check.js': '',
    'web/other.js': '',
    'web/src/index.js': '',
    'api/package.json': JSON.stringify({
      name: 'api',
      scripts: { check: 'node test.mjs', only: 'node one.js' },
    }),
    'api/test.mjs': '',
    'api/one.js': '',
  };
  const all = ['api/test.mjs', 'top.js', 'web/check.js'];
  const ways: [run: string, folder: string, found: string[]][] = [
    ['npm run check', '', ['top.js']],
    ['npm run check', 'web', ['web/check.js']],
    ['npm run check', 'web/src', ['web/check.js']],
    ['cd web && npm run check', '', ['web/check.js']],
    ['npm --prefix web run check', '', ['web/check.js']],
    ['npm run check --prefix=web -- --quiet', '', ['web/check.js']],
    ['npm run all', '', ['web/check.js']],
    ['npm run check -w web', '', ['web/check.js']],
    ['npm run check --workspace=@org/site', '', ['web/check.js']],
    ['pnpm --filter site check', '', ['web/check.js']],
    ['pnpm -w run check', 'web', ['top.js']],
    ['yarn --cwd web check', '', ['web/check.js']],
    ['yarn workspace api run check', '', ['api/test.mjs']],
    ['make -C web check', '', ['web/check.js']],
    ['make -Cweb', '', ['web/check.js']],
    ['make -C web -f other.mk check', '', ['web/other.js']],
    ['make all', '', ['web/check.js']],
    ['xvfb-run -a npm run check', 'web', ['web/check.js']],
    ['sudo -u root make -C web check', '', ['web/check.js']],
    ['timeout -k 5 60 node --run check', 'web', ['web/check.js']],
    ['npx run-s "c*k"', 'web', ['web/check.js']],
    ['npx concurrently "npm:check" "make -C web check"', '', ['top.js', 'web/check.js']],
    // Nobody knows which part is meant, so it can be every one that has this name.
    ['npm run check --workspaces', '', all],
    ['pnpm -r check', '', all],
    ["pnpm --filter './*' check", '', all],
    ['npx turbo@2 run check', '', all],
    ['npx nx run-many --targets=check', '', all],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how workflows write it
    ['npm run check', '${{ matrix.part }}', all],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how workflows write it
    ['npm --prefix ${{ matrix.part }} run check', '', all],
    ['npm run only', '', ['api/one.js']],
    ['npm run only', 'made/by/the/workflow', ['api/one.js']],
  ];
  for (const [run, folder, wanted] of ways) {
    const place = folder === '' ? '' : `        working-directory: ${folder}\n`;
    const names = found(t, { ...files, [CI]: workflow(`      - run: ${run}\n${place}`) }).map(
      (line) => line.split(' ')[0],
    );
    assert.deepEqual(names.sort(), wanted, `${run} in ${folder || 'the top folder'}`);
  }
});

test('what a Makefile includes counts like the Makefile itself', (t) => {
  const names = found(t, {
    [CI]: workflow('      - run: make check\n'),
    Makefile: 'include mk/*.mk tools/rules missing.mk # more\n-include $(TOP)/last\n',
    'mk/ci.mk': 'check: style\n\tnode tools/check.js\n',
    'tools/rules': 'style:\n\tnode tools/style.js\ninclude Makefile\n',
    last: 'other:\n\tnode tools/other.js\n',
    'tools/check.js': '',
    'tools/style.js': '',
    'tools/other.js': '',
  }).map((line) => line.split(' ')[0]);
  // Those that end in .mk are off limits in every project.
  assert.deepEqual(names.sort(), ['last', 'tools/check.js', 'tools/rules', 'tools/style.js']);
});

test('actions of the project itself are followed, also one that uses another one', (t) => {
  const files = {
    [CI]: workflow(
      '      - uses: ./.github/actions/check\n      - uses: acme/other/tools@v1\n      - uses: ./\n',
    ),
    '.github/actions/check/action.yml':
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how actions write it
      'runs:\n  using: composite\n  steps:\n    - run: bash tools/check.sh\n    - run: ${{ github.action_path }}/../../../tools/own.sh\n    - uses: ./actions/inner\n    - uses: ./.github/actions/check\n',
    'actions/inner/action.yaml':
      'runs:\n  using: composite\n  steps:\n    - run: "$GITHUB_ACTION_PATH/inner.sh"\n',
    'actions/inner/inner.sh': '',
    'action.yml': 'runs:\n  using: node24\n  main: dist/index.js\n  post: gone.js\n',
    'dist/index.js': '',
    'src/index.ts': '',
    'tools/check.sh': '',
    'tools/own.sh': '',
  };
  assert.deepEqual(found(t, files), [
    'actions/inner/inner.sh actions/inner/action.yaml:4',
    'dist/index.js -',
    'tools/check.sh .github/actions/check/action.yml:4',
    'tools/own.sh .github/actions/check/action.yml:5',
  ]);
});

test('tests that a workflow names stay open, because volunteers add to them', (t) => {
  const files = {
    [CI]: workflow(
      '      - run: node --test test/a.test.js\n      - run: node test/run.js\n      - run: npx eslint src\n',
    ),
    'test/a.test.js': '',
    'test/run.js': '',
    'src/a.js': '',
    'package.json': '{}\n',
  };
  assert.deepEqual(found(t, files), [`test/run.js ${CI}:7`]);
});

test('the setup protects what the workflows run, whoever runs the tests', async (t) => {
  const files = {
    [CI]: workflow('      - run: npm ci\n      - run: ./scripts/all.sh\n'),
    'package.json': '{ "scripts": { "test": "node --test" } }\n',
    'package-lock.json': '{}\n',
    'scripts/all.sh': 'npm test\n',
    'src/a.js': '',
  };
  const facts = survey(write(t, files));
  const draft = manualDefaults(facts);
  assert.deepEqual(draft['changes.protected_paths'], [
    {
      value: 'scripts/all.sh',
      by: 'files',
      reason: 'your workflows run this file, so a change to it could make them always succeed',
      source: { path: CI, line: 7, quote: '- run: ./scripts/all.sh' },
    },
  ]);
  assert.deepEqual(withWorkflowFiles(draft, facts.workflow_files), draft, 'a second time adds nothing');
  const answered = withSetting(draft, 'quality.require_independent_test_run', ['false']);
  assert.ok(answered.ok);
  const parsed = await parsePolicy(policyFile(answered.draft));
  assert.ok(parsed.ok);
  assert.equal(checkPath(parsed.policy, 'scripts/all.sh').allowed, false);
  assert.equal(checkPath(parsed.policy, 'src/a.js').allowed, true);
});

test('the same script in many parts of a project is one line for the maintainer', (t) => {
  const parts = Array.from({ length: 150 }, (_, index) => `packages/p${index}`);
  const root = write(t, {
    [CI]: workflow('      - run: npx turbo run lint\n      - run: node tools/last.js\n'),
    'tools/last.js': '',
    ...Object.fromEntries(
      parts.flatMap((part) => [
        [`${part}/package.json`, JSON.stringify({ scripts: { lint: 'node scripts/lint.mjs' } })],
        [`${part}/scripts/lint.mjs`, ''],
      ]),
    ),
  });
  const { workflow_files } = survey(root);
  assert.equal(workflow_files.length, 151);
  const draft = withWorkflowFiles({}, workflow_files);
  assert.deepEqual(
    draft['changes.protected_paths']?.map(({ value }) => value),
    ['packages/*/scripts/lint.mjs', 'tools/last.js'],
  );
  assert.deepEqual(withWorkflowFiles(draft, workflow_files), draft, 'a second time adds nothing');
});

test('the maintainer hears when there are more scripts than lines for them', (t) => {
  const parts = Array.from({ length: 130 }, (_, index) => `p${index}`);
  const files = Object.fromEntries(
    parts.flatMap((part) => [
      [`${part}/package.json`, JSON.stringify({ scripts: { lint: `node ${part}.js` } })],
      [`${part}/${part}.js`, ''],
    ]),
  );
  const { coverage } = survey(write(t, { ...files, [CI]: workflow('      - run: turbo run lint\n') }));
  assert.match(coverage.notes.join(), /list .* is full, and 30 more stay open/);
});

test('a folder that the maintainer protects already is not repeated, and the list has an end', () => {
  const file = (path: string) => ({ path, source: null });
  const own = {
    'changes.protected_paths': [{ value: 'tools/**', by: 'maintainer', reason: null, source: null }],
  } as const;
  assert.deepEqual(withWorkflowFiles(own, [file('tools/a.js')]), own);
  const many = Array.from({ length: 150 }, (_, index) => file(`scripts/${index}.js`));
  assert.equal(withWorkflowFiles(own, many)['changes.protected_paths']?.length, 100);
});

test('a workflow made to take long, or one that is broken, does not stop the survey', (t) => {
  const lines = Array.from(
    { length: 3000 },
    (_, index) => `          cd t${index % 7} && ./all.sh ${index}\n`,
  );
  const files = {
    [CI]: workflow(`      - run: |\n${lines.join('')}`),
    '.github/workflows/broken.yml': 'jobs: [}\n  - {{\n',
    '.github/workflows/odd.yml':
      'jobs: {a: {steps: [{uses: 7}, {uses: "./../../etc"}, {run: [1, null]}, {run: "\'"}]}}\n',
    'all.sh': Array.from({ length: 200 }, (_, index) => `node tools/t${index % 20}.js ${index}\n`).join(''),
    ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`tools/t${index}.js`, ''])),
  };
  const root = write(t, files);
  // The time of the processor, because other programs on this computer slow a clock down.
  const before = process.cpuUsage();
  const { workflow_files } = survey(root);
  const { user, system } = process.cpuUsage(before);
  assert.ok((user + system) / 1000 < 4000, `${(user + system) / 1000} ms`);
  assert.ok(workflow_files.some(({ path }) => path === 'all.sh'));
});

test('a command that an action of others is given, or starts by itself, brings its files along', (t) => {
  const files = {
    'package.json': JSON.stringify({
      scripts: {
        release: 'node tools/release.mjs',
        prepack: 'node tools/pack.mjs',
        other: 'node tools/other.mjs',
      },
    }),
    ...{ 'tools/release.mjs': '', 'tools/pack.mjs': '', 'tools/other.mjs': '', 'spelling.json': '{}' },
  };
  const uses = (action: string, more = ''): string => `      - uses: ${action}@v1\n        with:\n${more}`;
  for (const [step, wanted] of [
    [uses('changesets/action', '          publish: npm run release\n'), ['release']],
    [
      uses('some/action', '          run-this: |\n            npm ci\n            npm run release\n'),
      ['release'],
    ],
    [uses('some/action', '          path: tools/other.mjs\n'), ['other']],
    [uses('some/semantic-release-action', '          branch: main\n'), ['pack']],
    [uses('JS-DevTools/npm-publish', '          token: x\n'), ['pack']],
    [uses('some/action', '          files: spelling.json\n          args: --config spelling.json\n'), []],
    [uses('actions/setup-node', '          node-version: 24\n          cache: npm\n'), []],
  ] as const) {
    const names = found(t, { [CI]: workflow(step), ...files }).map((line) => /^tools\/(\w+)/.exec(line)?.[1]);
    assert.deepEqual(names, wanted, step);
  }
});

test('a command that is known only when the workflow runs is not passed over in silence', (t) => {
  const sure = (step: string): boolean => {
    const project = new ProjectCommands(new ProjectFiles(new Folder(write(t, { [CI]: workflow(step) }))));
    return whatRuns([CI], project).sure;
  };
  const given = (key: string, name: string): string =>
    `      - uses: some/action@v1\n        with:\n          ${key}: \${{ ${name} }}\n`;
  assert.equal(sure(`      - run: \${{ inputs.command }}\n`), false);
  assert.equal(sure(given('publish', 'matrix.command')), false);
  assert.equal(sure(given('test-command', 'env.TESTS')), false);
  assert.equal(sure(given('token', 'secrets.NPM_TOKEN')), true);
  assert.equal(sure(given('node-version', 'matrix.node')), true);
  assert.equal(sure('      - run: npm test\n'), true);
});
