import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type CommandResult,
  type CountedAttestation,
  checkEligibility,
  checkPath,
  evaluateGate,
  type GateResult,
  type IssueSnapshot,
  type Policy,
  type Predicate,
  parsePolicy,
  plannedCommands,
  type RepoSnapshot,
  renderPullRequest,
  type SuiteResult,
  sentencesOf,
  statementsOf,
  staticChecks,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  type TaskType,
  URI,
} from '../src/index.ts';

/** What a maintainer can describe in their own terms: kinds of work, instructions, checklist, commands and titles. */

const NOW = 1_800_000_000_000;
const digest = `sha256:${'1'.repeat(64)}`;
const base = 'a'.repeat(40);
const image = `docker.io/library/golang:1.25@${digest}`;

const parse = (text: string) => parsePolicy(`version: 1\nenabled: true\n${text}`);
async function policyOf(text: string): Promise<{ policy: Policy; digest: string }> {
  const parsed = await parse(text);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed;
}
const problems = async (text: string): Promise<string> => {
  const parsed = await parse(text);
  return parsed.ok ? '' : parsed.problems.join('\n');
};

const GO = `
tasks: {types: [bugfix, improvement], type_labels: {bugfix: ["kind/bug"], improvement: ["kind/cleanup"]}}
quality: {test_profile: custom}
submission: {titles: {bugfix: "fix: {title} (#{issue})"}}
review_checklist:
  correctness: ["Exported functions have a doc comment.", "Errors are wrapped with %w."]
  security: ["No request leaves the host list in config.go."]
test_plan:
  image: ${image}
  prepare: [go mod download]
  tests: [go test ./...]
  checks: [golangci-lint run, "govulncheck ./..."]
instructions:
  general: |
    Keep functions short.
    Use the standard library where it is enough.
`;

test('a test plan names an image by digest from a public registry, and fits its profile', async () => {
  assert.equal(await problems(GO), '');
  const custom = (plan: string): Promise<string> =>
    problems(`quality: {test_profile: custom}\ntest_plan: {${plan}}\n`);
  assert.equal(await custom(`image: "${image}", checks: [make lint]`), '');
  for (const [plan, expected] of [
    [`checks: [make]`, /needs an image/],
    [`image: "${image}"`, /needs a command/],
    [`image: "docker.io/library/golang:1.25", checks: [make]`, /must be an image from/],
    [`image: "golang@${digest}", checks: [make]`, /must be an image from/],
    [`image: "192.168.1.1:5000/golang@${digest}", checks: [make]`, /must be an image from/],
    [`image: "dockerxio/library/golang@${digest}", checks: [make]`, /must be an image from/],
    [`image: "${image}", checks: ["make\\nrm"]`, /one line/],
    [`image: "${image}", run: [make]`, /unknown setting "run"/],
  ] as const)
    assert.match(await custom(plan), expected, plan);
  assert.match(
    await problems(
      `tasks: {types: [bugfix]}\nquality: {test_profile: custom}\ntest_plan: {image: "${image}", checks: [make]}\n`,
    ),
    /proven by a test/,
  );
  // Next to a built-in profile only extra checks make sense.
  assert.equal(
    await problems('quality: {test_profile: npm-test}\ntest_plan: {checks: [npx eslint .]}\n'),
    '',
  );
  assert.match(
    await problems('quality: {test_profile: npm-test}\ntest_plan: {tests: [npx jest]}\n'),
    /brings its own/,
  );
  assert.match(await problems('test_plan: {checks: [make]}\n'), /runs nothing/);
});

test('titles contain the title of the issue and nothing that is not filled in', async () => {
  for (const [title, expected] of [
    ['fix: something', /exactly once/],
    ['{title} {title}', /exactly once/],
    ['{scope}: {title}', /only \{title\} and \{issue\}/],
    ['@team {title}', /references/],
    ['{title} (other/project#{issue})', /references/],
    ['{title} (#12)', /references/],
    ['{title} [skip ci]', /skip its checks/],
  ] as const)
    assert.match(await problems(`submission: {titles: {bugfix: "${title}"}}\n`), expected, title);
  for (const title of [
    '[docs] {title} (#{issue})',
    'fix(api)!: {title}, closes #{issue}',
    'GH-{issue} {title}',
  ])
    assert.equal(await problems(`submission: {titles: {bugfix: "${title}"}}\n`), '', title);
});

const repo: RepoSnapshot = {
  owner: 'org',
  name: 'project',
  is_public: true,
  is_archived: false,
  is_disabled: false,
  is_fork: false,
  accepts_outside_pull_requests: true,
  default_branch: 'main',
  head: base,
  license_spdx: 'MIT',
  policy_text: null,
};

test('the own labels of a project name the kind of work, and come before the common ones', async () => {
  const typed = async (policy: Policy, ...labels: string[]): Promise<TaskType | string> => {
    const issue: IssueSnapshot = {
      number: 7,
      state: 'open',
      locked: false,
      title: 'Leading dots',
      body: '## Acceptance criteria\n- They are dropped\n',
      author: 'dana',
      author_trusted: false,
      assignees: [],
      labels: ['ai-contribution-welcome', ...labels],
      label_events: [{ label: 'ai-contribution-welcome', actor: 'maintainer', at: NOW }],
      edited_at: null,
      edited_by: null,
      competing_pull_requests: [],
      truncated: false,
    };
    const result = checkEligibility(repo, issue, policy);
    return result.eligible ? result.type : sentencesOf(result.reasons).join();
  };
  const own = (await policyOf(GO)).policy;
  assert.equal(await typed(own, 'Kind/Bug'), 'bugfix');
  assert.equal(await typed(own, 'kind/cleanup', 'docs'), 'improvement');
  assert.match(await typed(own, 'kind/cleanup', 'kind/bug'), /unclear/);
  assert.match(await typed(own), /unclear/);
  const common = (
    await policyOf('tasks: {types: [documentation, improvement]}\nquality: {test_profile: node-test}\n')
  ).policy;
  assert.equal(await typed(common, 'enhancement'), 'improvement');
  // Many projects put "enhancement" on everything that is not a bug.
  assert.equal(await typed(common, 'enhancement', 'documentation'), 'documentation');
});

test('maintainers can approve their own issues, and an issue template cannot', async () => {
  const { policy } = await policyOf('tasks: {types: [documentation]}\n');
  const approved = (author: string, seconds: number | null, actor: string | null = author): boolean => {
    const created_at = NOW - 600_000;
    const issue: IssueSnapshot = {
      number: 7,
      state: 'open',
      locked: false,
      title: 'Explain the options',
      body: '## Acceptance criteria\n- Each option has an example\n',
      author,
      author_trusted: false,
      ...(seconds === null ? {} : { created_at }),
      assignees: [],
      labels: ['ai-contribution-welcome'],
      label_events: [{ label: 'ai-contribution-welcome', actor, at: created_at + (seconds ?? 300) * 1000 }],
      edited_at: null,
      edited_by: null,
      competing_pull_requests: [],
      truncated: false,
    };
    return checkEligibility(repo, issue, policy).eligible;
  };
  assert.equal(approved('dana', 300), true, 'only people who may label can do this later');
  assert.equal(approved('dana', 2), false, 'a template does this for every stranger');
  assert.equal(approved('dana', null), false, 'nobody knows when the issue was opened');
  assert.equal(approved('dana', 2, 'maintainer'), true);
  assert.equal(approved('dana', 300, null), false, 'automation');
});

const { policy, digest: policy_digest } = await policyOf(GO);
const task: TaskEnvelope = TaskEnvelopeSchema.parse({
  schema: URI.task,
  epoch: 1,
  repository: { host: 'github.com', owner: 'org', name: 'project' },
  origin: {
    source: 'native',
    adapter_version: '1',
    external_id: null,
    external_url: null,
    authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest },
  },
  issue: { number: 7, content_digest: digest },
  baseline: { branch: 'main', commit: base },
  policy,
  policy_digest,
  type: 'bugfix',
  acceptance_criteria: ['They are dropped'],
  untrusted: { title: 'Leading dots #9', body: '' },
});
const changeset = {
  schema: URI.candidate,
  baseline_commit: base,
  files: [
    (await buildFileChange('slug.go', 'one\n', 'two\n'))!,
    (await buildFileChange('slug_test.go', 'a\n', 'a\nb\n'))!,
  ],
};

type Outcomes = readonly [CommandResult['baseline'], CommandResult['tests_only'], CommandResult['candidate']];
const FIXED: Outcomes[] = [
  ['pass', 'fail', 'pass'],
  ['pass', 'pass', 'pass'],
  ['fail', 'fail', 'fail'],
];

function testRun(outcomes: readonly Outcomes[], planned = plannedCommands(policy)): Predicate['test_run'] {
  const suite = (index: 0 | 1 | 2): SuiteResult => {
    const failed_tests = planned.filter((_, at) => outcomes[at]?.[index] !== 'pass').map(({ run }) => run);
    return {
      exit_code: failed_tests.length > 0 ? 1 : 0,
      timed_out: false,
      passed: planned.length - failed_tests.length,
      failed: failed_tests.length,
      skipped: 0,
      failed_tests,
      output_digest: digest,
    };
  };
  return {
    profile: 'custom',
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: digest },
    baseline: suite(0),
    tests_only: suite(1),
    candidate: suite(2),
    commands: planned.map((entry, at) => ({
      ...entry,
      baseline: outcomes[at]![0],
      tests_only: outcomes[at]![1],
      candidate: outcomes[at]![2],
    })),
    tool_versions: {},
  };
}

function statement(
  owner: string,
  role: Predicate['role'],
  over: Partial<Predicate> = {},
): CountedAttestation {
  return {
    candidate: digest,
    assigned_role: role,
    by: { device_id: `dev_${owner}`, owner, standing: 'verified', revoked: false },
    predicate: {
      role,
      mode: 'live',
      performed_by: 'agent',
      task_digest: digest,
      policy_digest,
      baseline_commit: base,
      recipe_digest: digest,
      lease_id: `${owner}-${role}`,
      agent: {
        adapter: 'x',
        adapter_version: '1',
        provider: 'p',
        model: 'm',
        model_confidence: 'self_reported',
      },
      verdict: 'pass',
      issue_reproduced: 'not_attempted',
      findings: [],
      test_run: null,
      summary: 'Checked.',
      started_at: NOW - 2,
      finished_at: NOW - 1,
      ...over,
    },
  };
}
const yes = { holds: 'yes', note: 'Looked at every one.' } as const;
const correctness = statement('ben', 'correctness', {
  checklist: [yes, { ...yes, holds: 'not_applicable' }],
});
const security = statement('cleo', 'security', { checklist: [yes] });

function gate(
  over: {
    correctness?: CountedAttestation;
    run?: Predicate['test_run'];
    author_run?: Predicate['test_run'];
    second_run?: Predicate['test_run'];
    task?: TaskEnvelope;
    security?: CountedAttestation;
  } = {},
): GateResult {
  return evaluateGate({
    task: over.task ?? task,
    task_digest: digest,
    candidate_digest: digest,
    changeset,
    implementer: { device_id: 'dev_ada', owner: 'ada', standing: 'verified', revoked: false },
    attestations: [
      statement('ada', 'implementer', { test_run: over.author_run ?? null }),
      over.correctness ?? correctness,
      over.security ?? security,
      statement('dan', 'test_run', { test_run: over.run ?? testRun(FIXED) }),
      ...(over.second_run ? [statement('eve', 'test_run', { test_run: over.second_run })] : []),
    ],
    approved_recipes: [digest],
    now: NOW,
  });
}
const failed = (result: GateResult): string[] =>
  result.checks.filter((check) => check.status !== 'pass').map((check) => `${check.id}: ${check.detail}`);

test('the commands and the checklist of the maintainer decide, and the pull request reports both', () => {
  const result = gate();
  assert.equal(result.decision, 'qualified', failed(result).join());
  assert.deepEqual(
    result.checklist?.map(({ statement, holds }) => [statement, holds]),
    [
      ['Exported functions have a doc comment.', 'yes'],
      ['Errors are wrapped with %w.', 'not_applicable'],
      ['No request leaves the host list in config.go.', 'yes'],
    ],
  );
  const { title, body } = renderPullRequest({
    task,
    changeset,
    gate: result,
    implementer_summary: 'Drops them.',
    author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    candidate_digest: digest,
    test_run: testRun(FIXED),
    evidence_url: 'https://verify.example/x',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
  });
  assert.equal(title, 'fix: Leading dots 9 (#7)');
  assert.match(body, /Your test `go test \.\/\.\.\.`: passed/);
  assert.match(body, /Your check `govulncheck \.\/\.\.\.`: failed, as it did before the change/);
  assert.match(body, /Your checklist: 2 of 3 answers say that the statement holds/);
  assert.match(body, /`Errors are wrapped with %w\.`, because: `Looked at every one\.`/);
  assert.match(
    body,
    /^\*\*AI did every step of this\.\*\* .*no person/,
    'said first in every pull request, whatever the title looks like',
  );
  assert.doesNotMatch(body, /Automatic checks:/);

  // What a check only suspects stops nothing. The person who merges reads it.
  const checks = [{ id: 'no_test_weakening', status: 'note' as const, detail: 'maybe early return in a.js' }];
  const noted = renderPullRequest({
    task,
    changeset,
    gate: { ...result, checks },
    implementer_summary: 'Drops them.',
    author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    candidate_digest: digest,
    test_run: testRun(FIXED),
    evidence_url: 'https://verify.example/x',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
  });
  assert.match(noted.body, /\*\*Known risks\*\*[^*]*- Automatic checks: `?maybe early return in a\.js/);
});

test('a maintainer can leave the tests to their own project, and the pull request says so', async () => {
  const relying = 'require_independent_test_run: false';
  assert.match(await problems('tasks: {types: [bugfix]}\n'), /or leave the tests to your own project/);
  // Nothing about the tests has to be described then.
  assert.equal(await problems(`tasks: {types: [bugfix, improvement]}\nquality: {${relying}}\n`), '');
  const own = await policyOf(GO.replace('test_profile: custom', `test_profile: custom, ${relying}`));
  const relaxed: TaskEnvelope = { ...task, policy: own.policy };
  const without = (of: TaskEnvelope, reviews = [correctness, security]): GateResult =>
    evaluateGate({
      task: of,
      task_digest: digest,
      candidate_digest: digest,
      changeset,
      implementer: { device_id: 'dev_ada', owner: 'ada', standing: 'verified', revoked: false },
      attestations: [statement('ada', 'implementer'), ...reviews],
      approved_recipes: [digest],
      now: NOW,
    });
  assert.equal(without(task).decision, 'pending', 'the usual rule: somebody has to run them');
  const result = without(relaxed);
  assert.equal(result.decision, 'qualified', failed(result).join());
  assert.equal(without(relaxed, [correctness]).decision, 'pending', 'both reviews stay required');
  const broken = gate({ task: relaxed, run: testRun([['pass', 'pass', 'fail'], FIXED[1]!, FIXED[2]!]) });
  assert.equal(broken.decision, 'changes_requested', 'a run that somebody made anyway is not ignored');

  const text = (type: TaskType): string =>
    renderPullRequest({
      task: { ...relaxed, type },
      changeset,
      gate: result,
      implementer_summary: 'Drops them.',
      author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
      candidate_digest: digest,
      test_run: null,
      evidence_url: 'https://verify.example/x',
      evidence_digest: `sha256:${'2'.repeat(64)}`,
      freshness: [],
    }).body;
  assert.match(text('bugfix'), /no volunteer ran any, because your policy .* Nobody has shown yet/);
  assert.doesNotMatch(text('improvement'), /Nobody has shown yet|passes with it/);
});

test('the last part of split work waits until somebody has read all parts together', () => {
  const goal = { goal: 3, since: 'b'.repeat(40) };
  const files = ['a.go', 'b.go', 'c.go'];
  const last = { ...task, part: { ...goal, last: { files, more: 0 } } };
  assert.ok(TaskEnvelopeSchema.safeParse(last).success);
  const review = (unread?: string[], part: TaskEnvelope = last): [string, string, string] => {
    const over = { checklist: [yes], ...(unread ? { unread } : {}) };
    const result = gate({ task: part, security: statement('cleo', 'security', over) });
    const { status = '', detail = '' } = result.checks.find(({ id }) => id === 'whole_review') ?? {};
    return [result.decision, status, detail];
  };
  assert.deepEqual(review().slice(0, 2), ['pending', 'missing'], 'a review of its own change only');
  assert.deepEqual(review([]).slice(0, 2), ['qualified', 'pass']);
  const [decision, status, detail] = review(['b.go']);
  assert.deepEqual([decision, status], ['qualified', 'note'], 'said, not hidden');
  assert.match(detail, /left out 1 of the changed files: b\.go/);
  assert.deepEqual(review(['slug.go']).slice(0, 2), ['pending', 'missing'], 'a file of the change itself');
  assert.deepEqual(
    review(['a.go', 'b.go']).slice(0, 2),
    ['pending', 'missing'],
    'more than half of the others',
  );
  assert.deepEqual(review(['./b.go']).slice(0, 2), ['pending', 'missing'], 'a name that is not on the list');
  const mixed = { files: ['a.go', 'go.sum', 'web/yarn.lock'], more: 0 };
  const among = { ...task, part: { ...goal, last: mixed } };
  assert.deepEqual(review(['go.sum', 'web/yarn.lock'], among).slice(0, 2), ['qualified', 'note']);
  assert.match(review(['go.sum'], among)[2], /left out 1 .*: go\.sum/, 'still named');
  assert.deepEqual(review(['a.go', 'go.sum'], among).slice(0, 2), ['pending', 'missing']);
  const long = { ...task, part: { ...goal, last: { files, more: 40 } } };
  assert.match(review([], long)[2], /left out 40 of/);
  assert.equal(review(undefined, task)[1], '', 'ordinary work has no whole');

  const body = (part: TaskEnvelope['part'], no_part_left = false): string =>
    renderPullRequest({
      task: { ...task, ...(part ? { part } : {}) },
      changeset,
      gate: gate(),
      implementer_summary: 'Drops them.',
      author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
      candidate_digest: digest,
      test_run: testRun(FIXED),
      evidence_url: 'https://verify.example/x',
      evidence_digest: `sha256:${'2'.repeat(64)}`,
      freshness: [],
      no_part_left,
    }).body;
  assert.match(body({ ...goal, last: null }), /one part of #3\. .* has not happened yet/);
  assert.match(body({ ...goal, last: null }, true), /one part of #3, .* Nobody has looked at the whole\./);
  const others = body({ ...goal, last: { files, more: 0 } }, true) + body(undefined, true);
  assert.doesNotMatch(others, /one part of|the whole/);
});

test('a point of the checklist that does not hold stops the change, and a skipped one leaves it unfinished', () => {
  const no = statement('ben', 'correctness', {
    checklist: [{ holds: 'no', note: 'Slug has none.' }, yes],
  });
  assert.equal(gate({ correctness: no }).decision, 'changes_requested');
  assert.match(
    failed(gate({ correctness: no })).join(),
    /point 1 of the checklist does not hold: Slug has none/,
  );
  for (const checklist of [undefined, [yes]]) {
    const partial = statement('ben', 'correctness', checklist ? { checklist } : {});
    assert.equal(gate({ correctness: partial }).decision, 'pending');
  }
});

test('evidence about commands counts only when it is complete and nothing got worse', () => {
  const [tests, lint, scan] = FIXED as [Outcomes, Outcomes, Outcomes];
  for (const [name, run, expected] of [
    ['a linter breaks', testRun([tests, ['pass', 'pass', 'fail'], scan]), /golangci-lint run" passed before/],
    ['the tests break', testRun([['pass', 'fail', 'fail'], lint, scan]), /go test \.\/\.\.\." passed before/],
    ['a scanner hangs', testRun([tests, lint, ['pass', 'pass', 'timeout']]), /did not finish in time/],
    ['no test shows the bug', testRun([['pass', 'pass', 'pass'], lint, scan]), /regression_proof/],
    [
      'only a linter shows it',
      testRun([['pass', 'pass', 'pass'], ['pass', 'fail', 'pass'], scan]),
      /regression_proof/,
    ],
    [
      'a command is left out',
      testRun([tests, lint], plannedCommands(policy).slice(0, 2)),
      /exactly the commands/,
    ],
    [
      'a command is replaced',
      testRun(FIXED, [...plannedCommands(policy).slice(0, 2), { kind: 'check', run: 'true' }]),
      /exactly the commands/,
    ],
  ] as const) {
    const result = gate({ run });
    assert.equal(result.decision, 'changes_requested', name);
    assert.match(failed(result).join(), expected, name);
  }
});

test('when the author saw a command pass that is said to have failed before, a second run decides', () => {
  const [tests, lint] = FIXED as [Outcomes, Outcomes, Outcomes];
  const author_run = testRun([tests, lint, ['pass', 'pass', 'pass']]);
  const alone = gate({ author_run });
  assert.equal(alone.decision, 'pending');
  assert.match(failed(alone).join(), /1 of 2 test runs passed; the author saw something pass/);
  assert.equal(gate({ author_run, second_run: testRun(FIXED) }).decision, 'qualified');
  const second_run = testRun([tests, lint, ['pass', 'pass', 'fail']]);
  assert.equal(gate({ author_run, second_run }).decision, 'changes_requested');
  assert.equal(gate({ author_run: testRun(FIXED) }).decision, 'qualified', 'control: they agree');
});

test('a command that never finished before the change gives no excuse for a failure', () => {
  const [tests, lint] = FIXED as [Outcomes, Outcomes, Outcomes];
  const result = gate({ run: testRun([tests, lint, ['timeout', 'timeout', 'fail']]) });
  assert.equal(result.decision, 'changes_requested');
  assert.match(failed(result).join(), /nobody knows whether that is new/);
});

test('files that a command runs are protected, and files that it only reads are not', async () => {
  const own = (
    await policyOf(`quality: {test_profile: custom}
test_plan:
  image: ${image}
  prepare: ["bash scripts/setup.sh"]
  tests: ["node --test test/all.test.js", "./test/run.sh", "cd web && sh ./e2e.sh"]
  checks: ["CI=1 python3 -u tools/check.py --strict", "npx eslint -c lint/rules.js src/index.js", "shellcheck web/report.sh"]
`)
  ).policy;
  const rule = (path: string): string => {
    const verdict = checkPath(own, path);
    return verdict.allowed ? 'allowed' : verdict.rule;
  };
  for (const path of [
    ...[
      'scripts/setup.sh',
      'Scripts/Setup.sh',
      'test/run.sh',
      'web/e2e.sh',
      'tools/check.py',
      'lint/rules.js',
    ],
  ])
    assert.equal(rule(path), 'command', path);
  for (const path of ['test/all.test.js', 'src/index.js', 'web/report.sh', 'src/check.py'])
    assert.equal(rule(path), 'allowed', path);
});

test('no volunteer may change what decides which packages get installed', async () => {
  const { policy: own } = await policyOf('');
  for (const path of [
    ...['package.yaml', 'packages/a/package.json5', 'shrinkwrap.yaml', 'jsr.json', 'import_map.json'],
    ...['bower.json', 'pixi.toml', 'Cartfile', 'Cartfile.private', 'paket.dependencies', 'gems.rb'],
    ...['gems.locked', 'Brewfile', 'Brewfile.lock.json', 'install.sh', 'scripts/install.sh'],
  ]) {
    const verdict = checkPath(own, path);
    assert.ok(!verdict.allowed && verdict.rule === 'platform', path);
  }
  for (const path of ['src/install.ts', 'docs/install.md', 'src/gems.py'])
    assert.ok(checkPath(own, path).allowed, path);
});

test('a script is protected however the command starts it', async () => {
  const running = async (run: string, path: string): Promise<boolean> => {
    const text = `quality: {test_profile: custom}\ntest_plan: {image: "${image}", checks: [${JSON.stringify(run)}]}\n`;
    const verdict = checkPath((await policyOf(text)).policy, path);
    return !verdict.allowed && verdict.rule === 'command';
  };
  for (const [run, path] of [
    ['bash -eo pipefail scripts/x.sh', 'scripts/x.sh'],
    ['sh -c "node tools/x.js"', 'tools/x.js'],
    ["bash -ec 'cd web && node x.js'", 'web/x.js'],
    ['uv run --frozen python tools/x.py', 'tools/x.py'],
    ['uv run tools/x.py', 'tools/x.py'],
    ['bundle exec ruby tools/x.rb', 'tools/x.rb'],
    ['timeout 60 node tools/x.js', 'tools/x.js'],
    ['python -m tools.x', 'tools/x.py'],
    ['python3 -W error -m tools.x', 'tools/x/__main__.py'],
    ['node tools/x', 'tools/x.js'],
    ['node tools/x', 'tools/x/index.js'],
    ['node --import tsx tools/x.ts', 'tools/x.ts'],
    ['node --env-file ci.env tools/x.js', 'tools/x.js'],
    ['bun run x.ts', 'x.ts'],
    ['go run ./tools/lint', 'tools/lint/main.go'],
    ['go vet ./... `./tools/list.sh`', 'tools/list.sh'],
  ] as const)
    assert.equal(await running(run, path), true, `${run}: ${path}`);
  for (const [run, path] of [
    ['npm run lint', 'src/lint.js'],
    ['go vet ./...', 'internal/slug.go'],
    ['go run ./tools/lint', 'tools/lint/rules/names.txt'],
    ['node tools/check.mjs src/index.js', 'src/index.js'],
    ['node tools/x', 'tools/x-ray.js'],
    ['ruff check src', 'src/app.py'],
  ] as const)
    assert.equal(await running(run, path), false, `${run}: ${path}`);
});

test('code that never runs is found in a test, and ordinary code around tests is not mistaken for it', async () => {
  const found = async (before: string, after: string, path = 'test/a.test.js'): Promise<string> => {
    const file = (await buildFileChange(path, before, after))!;
    const checks = staticChecks(policy, 'tests', { ...changeset, files: [file] });
    const { status, detail } = checks.find((check) => check.id === 'no_test_weakening')!;
    return status === 'pass' ? '' : `${status}: ${detail}`;
  };
  const js = "/** One. */\ntest('one', () => {\n  check();\n});\n";
  const python = 'def test_one():\n    check()\n';
  // One added return can also be the honest end of a helper, so people look at it.
  assert.match(await found(js, js.replace('  check', '  return;\n  check')), /^note: .*early return/);
  assert.match(
    await found(js, `${js}test('two', () => {\n  return;\n  check();\n});\n`),
    /^note: .*early return/,
  );
  assert.match(
    await found(js, `/*\n${js}*/\n`.replace('/** One. */\n', '')),
    /^fail: .*(?:removes|comment around)/,
  );
  assert.match(await found(python, `"""\n${python}"""\n`, 'tests/test_a.py'), /^fail: .*comment around/);
  // The added block ends in the first line of the next comment, because that is how a comparison splits it.
  const documented = '/**\n * Old.\n */\nfunction old() {}\n';
  assert.equal(await found(documented, `/**\n * New.\n */\nfunction fresh() {}\n\n${documented}`), '');
  assert.equal(await found("glob('src/**/*.js');\n", "glob('src');\n"), '');
});

test('what a maintainer says about the project changes no setting, and its threat model is closed to volunteers', async () => {
  const head = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
  const read = async (block: string) => parsePolicy(`${head}about: ${block}\n`);
  const high = await read('{risk: high, threats: "Patient attackers.", threat_model: docs/threat-model.md}');
  const low = await read('{risk: low, stage: experiment, priorities: [simplicity, performance]}');
  const none = await parsePolicy(head);
  assert.ok(high.ok && low.ok && none.ok);
  for (const { policy } of [high, low]) {
    const { about, ...rest } = policy;
    assert.ok(about);
    assert.deepEqual(rest, none.policy, 'neither stricter nor weaker behind the back of the maintainer');
  }
  for (const path of ['docs/threat-model.md', 'docs/Threat-Model.md'])
    assert.equal(checkPath(high.policy, path).allowed, false, path);
  assert.equal(checkPath(low.policy, 'docs/threat-model.md').allowed, true);

  const long = `{purpose: "${'x'.repeat(1001)}"}`;
  const strange = [
    '{purpose: "a\\u200bb"}',
    '{examples: [../secret.md]}',
    '{priorities: [security, security]}',
  ];
  for (const block of ['{}', '{risk: extreme}', '{level: high}', '{not_wanted: []}', long, ...strange])
    assert.equal((await read(block)).ok, false, block);
});

test('with two security reviews, the answers about the law and those of the maintainer stay apart', async () => {
  const own = ['No request leaves the host list in config.go.'];
  const text = (type: TaskType, checklist: Partial<Policy>): string => {
    const changed = { ...task, type, policy: { ...policy, cra: true, ...checklist } };
    const answers = statementsOf(changed, 'security').map((statement) => ({
      ...{ role: 'security' as const, statement, holds: 'yes' as const, note: '' },
    }));
    return renderPullRequest({
      ...{
        task: changed,
        changeset,
        implementer_summary: 'Drops them.',
        candidate_digest: digest,
        test_run: null,
      },
      gate: { ...gate(), checklist: [...answers, ...structuredClone(answers)] },
      author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
      evidence_url: 'https://verify.example/x',
      evidence_digest: `sha256:${'2'.repeat(64)}`,
      freshness: [],
    }).body;
  };
  assert.doesNotMatch(text('improvement', { review_checklist: undefined }), /Your checklist/);
  const both = text('improvement', { review_checklist: { security: own } });
  assert.match(both, /Resilience Act[^\n]*answered yes to 7 of 7/);
  assert.match(both, /Your checklist: 2 of 2 answers/);
  // Nobody is asked about the law for a change to pages, so nobody may read that somebody answered.
  const pages = text('documentation', { review_checklist: { security: own } });
  assert.doesNotMatch(pages, /Resilience Act/);
  assert.match(pages, /Your checklist: 2 of 2 answers/);
});
