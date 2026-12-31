import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkPath, type Policy, parsePolicy } from '@invitedhands/protocol';
import { Folder } from '../../../packages/companion/src/discovery/folder.ts';
import { manualDefaults } from '../../../packages/companion/src/draft/defaults.ts';
import { withSetting } from '../../../packages/companion/src/draft/edit.ts';
import { policyFile } from '../../../packages/companion/src/draft/file.ts';
import { survey } from '../../../packages/companion/src/draft/survey.ts';
import { policyWarnings } from '../../../packages/companion/src/policy/check.ts';

/**
 * A maintainer who leaves the tests to the project itself. Then the workflows of the project are the only thing that
 * runs a change, and the policy names no command. Whoever may change what the workflows run decides what they report.
 */

const WORKFLOW = `on: pull_request
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: bash scripts/test.sh
      - run: node tools/check.js
      - run: npm run verify
`;
const PROJECT = {
  '.github/workflows/ci.yml': WORKFLOW,
  'package.json': JSON.stringify({ scripts: { verify: 'node test/run.js', test: 'node --test' } }, null, 2),
  'package-lock.json': '{}\n',
  'scripts/test.sh': '#!/bin/bash\nset -e\nnpm test\n',
  'tools/check.js': 'process.exitCode = 1;\n',
  'test/run.js': 'process.exitCode = 1;\n',
  'src/a.js': 'export const a = 1;\n',
  'test/a.test.js': "test('a', () => {});\n",
};
/** Each of these decides whether a workflow is green. */
const RUN_BY_WORKFLOWS = ['scripts/test.sh', 'tools/check.js', 'test/run.js'];
const BY_PROJECT = 'quality.require_independent_test_run';

function project(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'own-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(PROJECT)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
async function policyFrom(text: string): Promise<Policy> {
  const parsed = await parsePolicy(text);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed.policy;
}
const open = (policy: Policy): string[] => RUN_BY_WORKFLOWS.filter((path) => checkPath(policy, path).allowed);

test('control: the same scripts are off limits as soon as the policy names them', async () => {
  const image = `docker.io/library/node:24@sha256:${'a'.repeat(64)}`;
  const tests = ['bash scripts/test.sh', 'node tools/check.js', 'node test/run.js'];
  const policy = await policyFrom(
    `version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {test_profile: custom}\ntest_plan: ${JSON.stringify({ image, tests })}\n`,
  );
  assert.deepEqual(open(policy), []);
  assert.equal(checkPath(policy, 'src/a.js').allowed, true, 'the rest stays open');
});

test('a project that runs its own tests keeps the scripts of its workflows off limits, too', async (t) => {
  const answered = withSetting(manualDefaults(survey(project(t))), BY_PROJECT, ['false']);
  assert.ok(answered.ok);
  const policy = await policyFrom(policyFile(answered.draft));
  assert.equal(policy.quality.require_independent_test_run, false, 'control');
  assert.deepEqual(open(policy), []);
  assert.equal(checkPath(policy, 'src/a.js').allowed, true, 'the rest stays open');
});

test('whoever wrote the file by hand hears which scripts of the workflows are open', async (t) => {
  const policy = await policyFrom(
    'version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {require_independent_test_run: false}\n',
  );
  const said = policyWarnings(policy, new Folder(project(t))).join('\n');
  assert.deepEqual(
    RUN_BY_WORKFLOWS.filter((path) => !said.includes(path)),
    [],
  );
});

test('a workflow that runs changes of strangers with the rights of the project is named before anybody is invited', async (t) => {
  const root = project(t);
  const put = (file: string, text: string): void =>
    writeFileSync(join(root, '.github/workflows', file), text);
  put(
    'label.yml',
    `on: pull_request_target
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: {ref: "\${{ github.event.pull_request.head.sha }}"}
      - run: npm test
`,
  );
  put(
    'own.yml',
    'on: pull_request\njobs:\n  test:\n    runs-on: self-hosted\n    steps:\n      - run: npm test\n',
  );
  const policy = await policyFrom(
    'version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {require_independent_test_run: false}\n',
  );
  const said = policyWarnings(policy, new Folder(root)).join('\n');
  assert.match(said, /label\.yml/);
  assert.match(said, /own\.yml/);
  assert.doesNotMatch(said, /ci\.yml/, 'an ordinary workflow is nothing to worry about');
});

/** What the check says about a project with only these files. */
async function saidAbout(t: TestContext, files: Record<string, string>): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'own-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const policy = await policyFrom(
    'version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {require_independent_test_run: false}\n',
  );
  return policyWarnings(policy, new Folder(root)).join('\n');
}
const CI = '.github/workflows/ci.yml';

test('a script is found in every folder in which a workflow starts it', async (t) => {
  const steps = {
    'its own folder': '      - run: bash ./check.sh\n        working-directory: tools\n',
    'several lines': '      - run: |\n          set -e\n          cd tools\n          ./check.sh\n',
    'an own action': '      - uses: ./.github/actions/check\n',
  };
  const missed: string[] = [];
  for (const [name, step] of Object.entries(steps)) {
    const said = await saidAbout(t, {
      [CI]: `on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${step}`,
      '.github/actions/check/action.yml':
        'runs:\n  using: composite\n  steps:\n    - run: bash tools/check.sh\n      shell: bash\n',
      'tools/check.sh': 'exit 1\n',
    });
    if (!said.includes('tools/check.sh')) missed.push(name);
  }
  assert.deepEqual(missed, []);
});

test('the other usual ways to run a change with the rights of the project are named, too', async (t) => {
  const event = (name: string): string => `\${{ github.event.${name} }}`;
  const checkout = (ref: string): string =>
    `      - uses: actions/checkout@v4\n        with: {ref: "${ref}"}\n      - run: npm test\n`;
  const workflows: Record<string, [starts: string, steps: string]> = {
    'after another workflow': [
      '{workflow_run: {workflows: [ci], types: [completed]}}',
      checkout(event('workflow_run.head_sha')),
    ],
    'after a comment': ['issue_comment', checkout(`refs/pull/${event('issue.number')}/head`)],
    'the change as it would be merged': [
      'pull_request_target',
      checkout(event('pull_request.merge_commit_sha')),
    ],
    // GitHub itself advises to pass values like this.
    'through a variable': [
      'pull_request_target',
      `      - run: gh pr checkout "$PR" && npm test\n        env: {PR: "${event('pull_request.number')}"}\n`,
    ],
  };
  const missed: string[] = [];
  for (const [name, [starts, steps]] of Object.entries(workflows)) {
    const said = await saidAbout(t, {
      [CI]: `on: ${starts}\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`,
    });
    if (!said.includes('rights of your project')) missed.push(name);
  }
  assert.deepEqual(missed, []);
});

test('a script is also found when the command that starts it belongs to a part of the project', async (t) => {
  const steps = {
    'its own folder': '      - run: npm run check\n        working-directory: web\n',
    'a flag of npm': '      - run: npm --prefix web run check\n',
    'a flag of make': '      - run: make -C web check\n',
  };
  const missed: string[] = [];
  for (const [name, step] of Object.entries(steps)) {
    const said = await saidAbout(t, {
      [CI]: `on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${step}`,
      'web/package.json': '{"scripts": {"check": "node check.js"}}\n',
      'web/Makefile': 'check:\n\tnode check.js\n',
      'web/check.js': 'process.exit(1);\n',
    });
    if (!said.includes('web/check.js')) missed.push(name);
  }
  assert.deepEqual(missed, []);
});

/** The commands behind which `policy check` does not see the script. */
async function notFollowed(t: TestContext, commands: string[]): Promise<string[]> {
  const missed: string[] = [];
  for (const command of commands) {
    const said = await saidAbout(t, {
      [CI]: `on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${command}\n`,
      'package.json': '{"scripts": {"verify": "node ops/gate.js", "all": "run-s verify"}}\n',
      Makefile: 'verify:\n\tnode ops/gate.js\n',
      'ops/gate.js': 'process.exit(1);\n',
      'ops/c8.json': '{}\n',
      'ops/test.env': 'MODE=test\n',
      'ops/ci.sh': '#!/bin/bash\nset -e\nexec "$@"\n',
    });
    if (!said.includes('ops/gate.js')) missed.push(command);
  }
  return missed;
}

test('a script is also found behind another program that starts npm or make', async (t) => {
  const commands = [
    // The documentation of VS Code tells every extension to test like this.
    'xvfb-run -a npm run verify',
    'sudo make verify',
    'timeout 60 npm run verify',
    'node --run verify',
    'npx npm-run-all verify',
    'npm run all',
    'npx turbo@2 run verify',
  ];
  assert.deepEqual(
    await notFollowed(t, ['npm run verify', 'true', ...commands]),
    ['true'],
    'control: `true`',
  );
});

test('a script is also found behind a program that nobody has on a list', async (t) => {
  const commands = [
    'npx c8 npm run verify',
    'npx nyc npm run verify',
    'yarn run-s verify',
    'nice -n 10 npm run verify',
  ];
  assert.deepEqual(await notFollowed(t, commands), []);
});

test('a script is also found behind a program that has a file of its own', async (t) => {
  const commands = [
    'npx c8 --config ops/c8.json npm run verify',
    'npx dotenv -e ops/test.env -- npm run verify',
    'bash ops/ci.sh npm run verify',
    './ops/ci.sh npm run verify',
  ];
  assert.deepEqual(await notFollowed(t, commands), []);
});

test('a checkout of the change is also named when only the project of the stranger is given', async (t) => {
  const steps = {
    'only the project': `      - uses: actions/checkout@v4\n        with: {repository: "\${{ github.event.pull_request.head.repo.full_name }}"}\n      - run: npm test\n`,
    'as a patch': `      - uses: actions/checkout@v4\n      - run: gh pr diff \${{ github.event.number }} | git apply && npm test\n`,
  };
  const missed: string[] = [];
  for (const [name, step] of Object.entries(steps)) {
    const said = await saidAbout(t, {
      [CI]: `on: pull_request_target\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${step}`,
    });
    if (!said.includes('rights of your project')) missed.push(name);
  }
  assert.deepEqual(missed, []);
});
