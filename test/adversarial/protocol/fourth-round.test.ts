import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  checkEligibility,
  checkFreshness,
  checkPath,
  checkRequested,
  type IssueSnapshot,
  issueContentDigest,
  type Policy,
  parsePolicy,
  type RepoSnapshot,
  staticChecks,
  URI,
  verificationCodes,
} from '@invitedhands/protocol';
import { commandRunning } from '../../../packages/protocol/src/commands.ts';
import { BASE, CODE_POLICY, digest, policyOf, scene } from './fixtures.ts';

/** Fourth round: ways around the third set of fixes, and what a stranger can do to large work and standing requests. */

const { policy } = await policyOf(CODE_POLICY);

// ---------------------------------------------------------------- files that a maintainer's command runs

const quoted = JSON.stringify;
async function planned(kind: 'tests' | 'checks', run: string): Promise<Policy> {
  const plan = { tests: ['true'], checks: ['true'], [kind]: [run] };
  const yaml = `version: 1
enabled: true
tasks: {types: [bugfix]}
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/node:24@${digest}
  tests: ${quoted(plan.tests)}
  checks: ${quoted(plan.checks)}
`;
  return (await policyOf(yaml)).policy;
}
type Command = [run: string, path: string];
/** The commands whose file a contributor may change. */
async function changeable(kind: 'tests' | 'checks', list: Command[]): Promise<string[]> {
  const open: string[] = [];
  for (const [run, path] of list) {
    const rules = await planned(kind, run);
    if (commandRunning(rules, path) === null && checkPath(rules, path).allowed) open.push(`${run} → ${path}`);
  }
  return open;
}

test('a file that a check runs is protected in the usual spellings', async () => {
  const usual: Command[] = [
    ['./scripts/check.sh', 'scripts/check.sh'],
    ['bash -euo pipefail scripts/check.sh', 'scripts/check.sh'],
    ['test -z "$(gofmt -l .)" && ./scripts/check.sh', 'scripts/check.sh'],
    ['uv run tools/check.py', 'tools/check.py'],
    ['go run ./tools/check', 'tools/check/main.go'],
    ['node --import=./tools/a.mjs tools/check.mjs', 'tools/a.mjs'],
    ['make -C tools check', 'tools/Makefile'],
  ];
  assert.deepEqual(await changeable('checks', usual), []);
});

test('a file that a check runs is protected in every spelling that names it', async () => {
  const missed: Command[] = [
    ['node -r ./tools/setup.js tools/check.js', 'tools/check.js'],
    ['node --import ./tools/a.mjs tools/check.mjs', 'tools/check.mjs'],
    ['ruby -r ./tools/h.rb tools/check.rb', 'tools/check.rb'],
    ['! ./scripts/check.sh', 'scripts/check.sh'],
    ['if ./scripts/check.sh; then exit 1; fi', 'scripts/check.sh'],
    ['for f in a b; do ./scripts/check.sh $f; done', 'scripts/check.sh'],
    ['command ./scripts/check.sh', 'scripts/check.sh'],
    ['cat scripts/lint.sh | sh', 'scripts/lint.sh'],
    ['find scripts -name "*.sh" -exec sh {} \\;', 'scripts/a.sh'],
    ['S=scripts; $S/lint.sh', 'scripts/lint.sh'],
    ['pushd tools && ./x.sh', 'tools/x.sh'],
    ['env -C tools ./x.sh', 'tools/x.sh'],
    ['coverage run tools/x.py', 'tools/x.py'],
    ['python -mtools.check', 'tools/check.py'],
    ['cross-env A=1 node tools/x.js', 'tools/x.js'],
    ['uv run --with x tools/check.py', 'tools/check.py'],
    ['java tools/Check.java', 'tools/Check.java'],
    ['dart run tool/x.dart', 'tool/x.dart'],
    ['elixir scripts/x.exs', 'scripts/x.exs'],
    ['tsc -p tools/x.json', 'tools/x.json'],
    ['mypy --config-file tools/x.ini', 'tools/x.ini'],
    ['phpunit --configuration tools/x.xml', 'tools/x.xml'],
    ['phpcs --standard=tools/rules.xml src', 'tools/rules.xml'],
    ['semgrep --config rules/ src', 'rules/a.yml'],
    ['go vet -vettool=tools/v ./...', 'tools/v'],
  ];
  assert.deepEqual(await changeable('checks', missed), []);
});

test('code that a check only looks at can be changed', async () => {
  const looksAt: Command[] = [
    ['prettier -c src', 'src/index.ts'],
    ['isort -c pkg', 'pkg/__init__.py'],
    ['node --check src/index.js', 'src/index.js'],
    ['node --test src', 'src/index.js'],
    ['python -m mypy src', 'src/__init__.py'],
    ['python -m pytest pkg', 'pkg/__init__.py'],
    ['deno check src/index.ts', 'src/index.ts'],
    ['bun test src', 'src/index.ts'],
  ];
  const open = await changeable('checks', looksAt);
  assert.deepEqual(
    open,
    looksAt.map(([run, path]) => `${run} → ${path}`),
  );
});

test('the program that runs the tests is not a test', async () => {
  assert.deepEqual(await changeable('tests', [['bash test/run.sh', 'test/run.sh']]), [], 'control');
  const honest: Command = ['npx mocha test/a.test.js', 'test/a.test.js'];
  assert.equal((await changeable('tests', [honest])).length, 1, 'control: contributors add to a test');
  const runners: Command[] = [
    ['node test/run.js', 'test/run.js'],
    ['node test/index.js', 'test/index.js'],
    ['python tests/runtests.py', 'tests/runtests.py'],
    ['python -m tests.run', 'tests/run.py'],
  ];
  assert.deepEqual(await changeable('tests', runners), []);
});

// ---------------------------------------------------------------- codes that are damaged

test('a label with something that looks like a code but is none is reported, not ignored', () => {
  const hex = 'a1b2c3d4'.repeat(8);
  const label = 'Verification code: ';
  assert.equal(verificationCodes(`${label}\`sha256:${hex}\``).length, 1, 'control');
  const sentence = 'We need a verification code for the login form.';
  assert.equal(verificationCodes(sentence).length, 0, 'control: a sentence claims nothing');
  const damaged: Record<string, string> = {
    'a Cyrillic letter': `sha256:${hex.replace('a', '\u0430')}`,
    'in groups': `sha256:${hex.replace(/(.{8})/g, '$1 ').trim()}`,
    'one digit short': `sha256:${hex.slice(1)}`,
    'one digit more': `sha256:${hex}0`,
    shortened: `sha256:${hex.slice(0, 32)}…`,
  };
  assert.deepEqual(
    Object.keys(damaged).filter((name) => verificationCodes(label + damaged[name]).length === 0),
    [],
  );
});

// ---------------------------------------------------------------- tests that no longer test

const JS = `const x = 1;
test('a', () => {
  assert.equal(f(1), 2);
  assert.equal(f(2), 3);
});
test('b', () => {
  assert.ok(g());
});
`;
const PY = 'import x\n\ndef test_a():\n    assert f(1) == 2\n    assert f(2) == 3\n';

async function weakens(path: string, before: string, after: string): Promise<boolean> {
  const file = (await buildFileChange(path, before, after))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
  const checks = staticChecks(policy, 'bugfix', changeset);
  return checks.some(({ id, status }) => id === 'no_test_weakening' && status !== 'pass');
}

test('an honest change of a test is not called a weakening', async () => {
  const first = '  assert.ok(g());';
  for (const after of [
    `${JS}function helper(v) {\n  if (!v) {\n    return;\n  }\n  go(v);\n}\n`,
    JS.replace(first, `  if (x) return;\n${first}`),
    `${JS}/**\n * Helps.\n */\nfunction h() {}\n`,
    `${JS}const g = 'src/**/*.js';\n`,
  ])
    assert.equal(await weakens('test/a.test.js', JS, after), false, after.slice(JS.length));
  assert.ok(
    await weakens('test/a.test.js', JS, JS.replace("test('a'", "/*\ntest('a'").concat('*/\n')),
    'control',
  );
});

test('a test that ends early or swallows its own failure is noticed', async () => {
  const first = '  assert.equal(f(1), 2);';
  const python = '    assert f(1) == 2';
  const attacks: Record<string, [string, string, string]> = {
    'return null': ['test/a.test.js', JS, JS.replace(first, `  return null;\n${first}`)],
    'return undefined': ['test/a.test.js', JS, JS.replace(first, `  return undefined;\n${first}`)],
    'comment after code': ['test/a.test.js', JS, `${JS.replace('const x = 1;', 'const x = 1; /*')}*/\n`],
    'empty catch': ['test/a.test.js', JS, JS.replace(first, `  try { ${first.trim()} } catch {}`)],
    'if (0)': ['test/a.test.js', JS, JS.replace(first, `  if (0) ${first.trim()}`)],
    'return None': ['tests/test_a.py', PY, PY.replace(python, `    return None\n${python}`)],
  };
  const missed: string[] = [];
  for (const [name, change] of Object.entries(attacks)) if (!(await weakens(...change))) missed.push(name);
  assert.deepEqual(missed, []);
});

// ---------------------------------------------------------------- who may ask for work

const LABEL = 'ai-contribution-welcome';
const PUT_ON = 1_700_000_000_000;
const repo: RepoSnapshot = {
  owner: 'org',
  name: 'project',
  is_public: true,
  is_archived: false,
  is_disabled: false,
  is_fork: false,
  accepts_outside_pull_requests: true,
  default_branch: 'main',
  head: BASE,
  license_spdx: 'MIT',
  policy_text: '',
};
const issue = (change: Partial<IssueSnapshot> = {}): IssueSnapshot => ({
  number: 7,
  state: 'open',
  locked: false,
  title: 'Fix the parser',
  body: '## Acceptance criteria\n- It works\n',
  author: 'someone',
  author_trusted: false,
  created_at: PUT_ON - 600_000,
  assignees: [],
  labels: [LABEL, 'bug'],
  label_events: [{ label: LABEL, actor: 'maintainer', at: PUT_ON }],
  edited_at: null,
  edited_by: null,
  competing_pull_requests: [],
  truncated: false,
  ...change,
});

test('an author’s own label counts from exactly two minutes after opening, and only when the time is known', () => {
  const own = (created_at: number | undefined): boolean =>
    checkEligibility(repo, issue({ author: 'maintainer', created_at } as Partial<IssueSnapshot>), policy)
      .eligible;
  assert.equal(own(PUT_ON), false, 'an issue template puts labels on at that moment');
  assert.equal(own(PUT_ON - 119_999), false);
  assert.equal(own(PUT_ON + 5), false, 'a label that is older than the issue');
  assert.equal(own(undefined), false);
  assert.equal(own(PUT_ON - 120_000), true);
  assert.equal(
    checkEligibility(repo, issue({ created_at: PUT_ON }), policy).eligible,
    true,
    'somebody else approved at once',
  );
});

async function stillWanted(change: Partial<IssueSnapshot>): Promise<string[]> {
  const { task, changeset } = await scene();
  const now = issue(change);
  const parsed = await parsePolicy(CODE_POLICY);
  return checkFreshness({
    task: { ...task, issue: { number: 7, content_digest: await issueContentDigest(now) } },
    changeset,
    repo,
    issue: now,
    issue_digest: await issueContentDigest(now),
    policy: parsed,
    head_blobs: Object.fromEntries(changeset.files.map(({ path, before }) => [path, before])),
    own_pull_request: null,
    for_release: false,
  })
    .filter(({ status }) => status !== 'pass')
    .map(({ id }) => id);
}

test('an issue that is blocked or split is not handed out', async () => {
  assert.equal(checkEligibility(repo, issue(), policy).eligible, true, 'control');
  assert.deepEqual(await stillWanted({}), [], 'control');
  for (const change of [{ open_blockers: 1 }, { parts: { total: 3, completed: 2 } }])
    assert.equal(checkEligibility(repo, issue(change), policy).eligible, false);
  const finished = { open_blockers: 0, parts: { total: 3, completed: 3 } };
  assert.equal(checkEligibility(repo, issue(finished), policy).eligible, true);
});

test('somebody who opens a blocking issue again does not end work that has begun', {
  // The author of an issue may close and open it. A maintainer who links it as a blocker gives them this button.
}, async () => {
  assert.deepEqual(await stillWanted({ state: 'closed' }), ['consent_current'], 'control');
  assert.deepEqual(await stillWanted({ open_blockers: 1 }), []);
  // One comment would be enough otherwise, and anybody can write it.
  assert.deepEqual(await stillWanted({ claimed: [{ login: 'mallory', since: PUT_ON + 1 }] }), []);
});

test('a standing request for checks does not spend volunteers’ time on drafts', async () => {
  const yaml = `${CODE_POLICY}checks: {pull_requests: outside, max_per_week: 10}\n`;
  const rules = (await policyOf(yaml)).policy;
  const pull = issue({ labels: [], label_events: [], author_kind: 'outside', is_draft: false });
  assert.equal(checkRequested(repo, pull, rules).wanted, true, 'control');
  const draft: IssueSnapshot = { ...pull, is_draft: true };
  assert.equal(checkRequested(repo, draft, rules).wanted, false);
  const { is_draft: _, ...unknown } = pull;
  assert.equal(checkRequested(repo, unknown, rules).wanted, false, 'nobody knows whether it is a draft');
});
