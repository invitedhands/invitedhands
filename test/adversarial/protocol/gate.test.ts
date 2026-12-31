import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type CountedAttestation,
  checkFreshness,
  evaluateGate,
  type FreshnessInput,
  type IssueSnapshot,
  type Predicate,
  type RepoSnapshot,
  type TestRun,
  URI,
} from '@invitedhands/protocol';
import { BASE, BLOB, DAY, digest, goodRun, NOW, policyOf, random, scene, suite } from './fixtures.ts';

const s = await scene();
const decide = (attestations: CountedAttestation[], in_ = s) => evaluateGate(in_.input(attestations));
const high = (severity: 'critical' | 'high' = 'critical'): Predicate['findings'] => [
  { severity, category: 'injection', path: null, line: null, summary: 'backdoor' },
];

test('control: an honest set qualifies, so the refusals below mean something', () => {
  const result = decide(s.honest());
  assert.equal(result.decision, 'qualified', JSON.stringify(result.checks));
  assert.equal(result.simulated, false);
});

test('one person cannot fill two seats, whatever the devices', () => {
  const [impl, cora, sam, tess] = s.honest() as [
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
  ];
  const as = (item: CountedAttestation, owner: string, device: string): CountedAttestation => ({
    ...item,
    by: { ...item.by, owner, device_id: device },
  });
  const attacks: Record<string, CountedAttestation[]> = {
    'reviewer is the implementer on another device': [impl, as(cora, 'ian', 'dev_2'), sam, tess],
    'reviewer uses the implementing device under another name': [impl, as(cora, 'eve', 'dev_ian'), sam, tess],
    'both reviews by one person': [impl, cora, as(sam, 'cora', 'dev_2'), tess],
    'test runner is a reviewer': [impl, cora, sam, as(tess, 'sam', 'dev_2')],
    'test runner is the implementer': [impl, cora, sam, as(tess, 'ian', 'dev_2')],
    'one person repeated many times': [impl, cora, cora, cora, tess],
  };
  for (const [name, set] of Object.entries(attacks)) assert.notEqual(decide(set).decision, 'qualified', name);
});

test('revoked, foreign, stale, mislabelled or non-standard approvals do not count', () => {
  const [impl, cora, sam, tess] = s.honest();
  const attacks: Record<string, CountedAttestation> = {
    revoked: s.attest('cora', 'correctness', {}, { by: { revoked: true } }),
    'another candidate': s.attest('cora', 'correctness', {}, { candidate: digest }),
    'another task': s.attest('cora', 'correctness', { task_digest: digest }),
    'another policy': s.attest('cora', 'correctness', { policy_digest: digest }),
    'another baseline': s.attest('cora', 'correctness', { baseline_commit: BLOB }),
    'assigned a different role': s.attest('cora', 'correctness', {}, { assigned_role: 'test_run' }),
    'claims a different role': s.attest('cora', 'test_run', {}, { assigned_role: 'correctness' }),
    'fifteen days old': s.attest('cora', 'correctness', {
      started_at: NOW - 15 * DAY,
      finished_at: NOW - 15 * DAY,
    }),
    'from the future': s.attest('cora', 'correctness', { finished_at: NOW + DAY }),
    'unknown setup': s.attest('cora', 'correctness', { recipe_digest: digest }),
    'no setup': s.attest('cora', 'correctness', { recipe_digest: null }),
    inconclusive: s.attest('cora', 'correctness', { verdict: 'inconclusive' }),
  };
  for (const [name, bad] of Object.entries(attacks))
    assert.notEqual(decide([impl!, bad, sam!, tess!]).decision, 'qualified', name);
  assert.notEqual(decide([cora!, sam!, tess!]).decision, 'qualified', 'no implementer statement');
  assert.notEqual(decide([]).decision, 'qualified', 'nothing at all');
});

test('a majority cannot outvote one serious finding or one rejection', () => {
  const crowd = ['a', 'b', 'c', 'd'].flatMap((name) => [
    s.attest(`c${name}`, 'correctness'),
    s.attest(`s${name}`, 'security'),
  ]);
  for (const objection of [
    s.attest('olga', 'correctness', { verdict: 'fail' }),
    s.attest('olga', 'security', { verdict: 'pass', findings: high('high') }),
    s.attest('olga', 'test_run', { verdict: 'inconclusive', findings: high() }),
    s.attest('olga', 'correctness', { issue_reproduced: 'no' }),
    s.attest('olga', 'correctness', { verdict: 'fail', recipe_digest: null }),
  ])
    assert.equal(decide([...s.honest(), ...crowd, objection]).decision, 'changes_requested');
});

test('a simulated person, run or sandbox always leaves a mark that blocks release', () => {
  for (const [index, role] of (['implementer', 'correctness', 'security', 'test_run'] as const).entries()) {
    const owner = s.honest()[index]!.by.owner;
    const variants = [
      s.attest(owner, role, { mode: 'simulated' }),
      s.attest(owner, role, {}, { by: { standing: 'simulated' } }),
    ];
    for (const variant of variants) {
      const set = s.honest();
      set[index] = variant;
      assert.equal(decide(set).simulated, true, role);
    }
  }
  const sandbox = { ...goodRun().sandbox, kind: 'simulated' as const };
  const set = s.honest();
  set[3] = s.attest('tess', 'test_run', { test_run: goodRun({ sandbox }) });
  assert.notEqual(decide(set).decision, 'qualified');
});

test('empty, missing, timed out or shrinking suites do not qualify', () => {
  const runs: Record<string, TestRun | null> = {
    none: null,
    'nothing ran': goodRun({ candidate: suite({ passed: 0 }) }),
    'no baseline': goodRun({ baseline: null }),
    'timed out': goodRun({ candidate: suite({ passed: 11, timed_out: true }) }),
    'baseline timed out': goodRun({ baseline: suite({ timed_out: true }) }),
    'fewer passes': goodRun({ candidate: suite({ passed: 9 }) }),
    'more skips': goodRun({ candidate: suite({ passed: 11, skipped: 1 }) }),
    'new failure': goodRun({
      candidate: suite({ exit_code: 1, passed: 11, failed: 1, failed_tests: ['old test'] }),
    }),
    'unnamed failure': goodRun({ candidate: suite({ exit_code: 1, passed: 11, failed: 1 }) }),
    'exit code only': goodRun({ candidate: suite({ exit_code: 1, passed: 11 }) }),
    'wrong profile': goodRun({ profile: 'docs-only' }),
    'no isolation': goodRun({ sandbox: { ...goodRun().sandbox, strength: 'none' } }),
    'no tests-only run': goodRun({ tests_only: null }),
    'new test passes without the fix': goodRun({ tests_only: suite({ passed: 11 }) }),
    'the failing test already failed before': goodRun({
      baseline: suite({ exit_code: 1, failed: 1, failed_tests: ['new test'] }),
    }),
  };
  for (const [name, test_run] of Object.entries(runs)) {
    const set = s.honest();
    set[3] = s.attest('tess', 'test_run', { test_run });
    assert.notEqual(decide(set).decision, 'qualified', name);
  }
});

test('a second test run cannot hide the failures of the first', () => {
  const failing = goodRun({
    candidate: suite({ exit_code: 1, passed: 11, failed: 1, failed_tests: ['x'] }),
  });
  const set = [...s.honest(), s.attest('tom', 'test_run', { test_run: failing })];
  assert.notEqual(decide(set).decision, 'qualified');
  assert.notEqual(decide(set.reverse()).decision, 'qualified');
});

test('property: 2500 random evidence sets never qualify without three distinct outsiders and no objection', () => {
  const next = random(20261228);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const mostly = <T>(good: T, bad: T): T => (next(12) === 0 ? bad : good);
  let qualified = 0;
  for (let round = 0; round < 2500; round++) {
    const set = [s.attest('ian', 'implementer', {}, { by: { revoked: next(20) === 0 } })];
    for (let count = 2 + next(5); count > 0; count--) {
      const role = pick(['correctness', 'security', 'test_run'] as const);
      set.push(
        s.attest(
          pick(['ian', 'ana', 'bo', 'cy', 'di']),
          role,
          {
            verdict: mostly('pass', pick(['fail', 'inconclusive'])),
            findings: mostly([], high(pick(['critical', 'high']))),
            task_digest: mostly(s.input([]).task_digest, digest),
            recipe_digest: mostly(s.honest()[0]!.predicate.recipe_digest, null),
            mode: mostly('live', 'simulated'),
          },
          {
            assigned_role: mostly<Predicate['role']>(role, 'security'),
            by: { revoked: next(12) === 0 },
          },
        ),
      );
    }
    const result = decide(set);
    if (result.decision !== 'qualified') continue;
    qualified++;
    const valid = set.filter(
      ({ by, predicate, assigned_role }) =>
        !by.revoked && predicate.task_digest !== digest && predicate.role === assigned_role,
    );
    const seat = (role: string): string[] =>
      valid
        .filter(
          ({ by, predicate }) =>
            predicate.role === role &&
            predicate.verdict === 'pass' &&
            predicate.recipe_digest !== null &&
            by.owner !== 'ian',
        )
        .map(({ by }) => by.owner);
    const [c, x, t] = [seat('correctness'), seat('security'), seat('test_run')];
    const distinct = c.some((one) =>
      x.some((two) => t.some((three) => new Set([one, two, three]).size === 3)),
    );
    assert.ok(distinct, `round ${round}`);
    assert.ok(!valid.some(({ predicate }) => predicate.verdict === 'fail' || predicate.findings.length > 0));
    const relied = valid.filter(
      ({ by, predicate }) => by.owner !== 'ian' && predicate.recipe_digest !== null,
    );
    if (relied.some(({ predicate }) => predicate.mode === 'simulated')) assert.ok(result.simulated);
  }
  assert.ok(qualified > 50, `only ${qualified} rounds qualified, so this proves little`);
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('an objection does not disappear because it is old or because the reviewer’s clock is wrong', () => {
  const objections = {
    'aged out': { started_at: NOW - 15 * DAY, finished_at: NOW - 15 * DAY },
    'clock ahead': { finished_at: NOW + 10 * 60_000 },
    'clock stepped back during the review': { started_at: NOW - 1000, finished_at: NOW - 2000 },
  };
  const lost = Object.entries(objections)
    .filter(([, when]) => {
      const objection = s.attest('olga', 'security', { verdict: 'fail', findings: high(), ...when });
      return decide([...s.honest(), objection]).decision === 'qualified';
    })
    .map(([name]) => name);
  assert.deepEqual(lost, []);
});

test('an objection under a mismatched role label still counts', () => {
  const objection = s.attest(
    'olga',
    'security',
    { verdict: 'fail', findings: high() },
    { assigned_role: 'correctness' },
  );
  assert.notEqual(decide([...s.honest(), objection]).decision, 'qualified');
});

test('revoking a reviewer does not silently clear a critical finding', () => {
  const objection = s.attest(
    'olga',
    'security',
    { verdict: 'fail', findings: high() },
    { by: { revoked: true } },
  );
  assert.notEqual(decide([...s.honest(), objection]).decision, 'qualified');
});

test('test evidence that contradicts itself or shows failures is refused', () => {
  const bad: Record<string, TestRun> = {
    'the new test never passed': goodRun({ candidate: suite({ passed: 10 }) }),
    'a second failure hides behind a shared test name': goodRun({
      baseline: suite({ exit_code: 1, failed: 1, failed_tests: ['returns null'] }),
      tests_only: suite({ exit_code: 1, failed: 2, failed_tests: ['returns null', 'new test'] }),
      candidate: suite({
        exit_code: 1,
        passed: 11,
        failed: 2,
        failed_tests: ['returns null', 'returns null'],
      }),
    }),
    'the baseline names failures it did not count': goodRun({
      baseline: suite({ failed_tests: ['old test'] }),
      candidate: suite({ exit_code: 1, passed: 11, failed: 1, failed_tests: ['old test'] }),
    }),
    'the baseline suite never started': goodRun({
      baseline: suite({ exit_code: 127, passed: 0 }),
      candidate: suite({ passed: 1 }),
    }),
    'tests-only names a failure but reports success': goodRun({
      tests_only: suite({ failed_tests: ['new test'] }),
    }),
    'isolation is claimed without any sandbox': goodRun({
      sandbox: { ...goodRun().sandbox, kind: 'none' },
    }),
  };
  const accepted = Object.entries(bad)
    .filter(([, test_run]) => {
      const set = s.honest();
      set[3] = s.attest('tess', 'test_run', { test_run });
      return decide(set).decision === 'qualified';
    })
    .map(([name]) => name);
  assert.deepEqual(accepted, []);
});

test('new failures count even when the runner calls the run inconclusive or a reviewer attached it', () => {
  const test_run = goodRun({
    candidate: suite({ exit_code: 1, passed: 11, failed: 1, failed_tests: ['old test'] }),
  });
  const accepted = [
    s.attest('tom', 'test_run', { verdict: 'inconclusive', test_run }),
    s.attest('rita', 'correctness', { test_run }),
  ].filter((extra) => decide([...s.honest(), extra]).decision === 'qualified');
  assert.equal(accepted.length, 0);
});

test('an implementer who reports failure or a critical problem is believed', () => {
  for (const admitted of [{ verdict: 'fail' as const }, { findings: high() }]) {
    const set = s.honest();
    set[0] = s.attest('ian', 'implementer', admitted);
    assert.notEqual(decide(set).decision, 'qualified');
  }
});

test('a review that reached no conclusion is not listed as a completed review', () => {
  const set = [...s.honest(), s.attest('uma', 'security', { verdict: 'inconclusive' })];
  const listed = decide(set).reviewers.find((entry) => entry.owner === 'uma');
  assert.ok(!listed || JSON.stringify(listed).includes('inconclusive'));
});

test('account names that differ only in case are one person', () => {
  const set = s.honest();
  set[1] = s.attest('Ian', 'correctness');
  assert.notEqual(decide(set).decision, 'qualified');
});

test('a documentation check runs no code, so it does not need a sandbox', async () => {
  const readme = await scene({
    type: 'documentation',
    yaml: 'version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\n',
    changeset: {
      schema: URI.candidate,
      baseline_commit: BASE,
      files: [(await buildFileChange('README.md', 'teh\n', 'the\n'))!],
    },
  });
  // Exactly what packages/companion/src/runner/run-job.ts reports when no container was started.
  const sandbox = { kind: 'none', strength: 'none', network: 'none', image_digest: null } as const;
  const test_run: TestRun = {
    profile: 'docs-only',
    sandbox,
    baseline: null,
    tests_only: null,
    candidate: suite({ passed: 0 }),
    tool_versions: {},
  };
  const set = readme.honest();
  set[3] = readme.attest('tess', 'test_run', { test_run });
  const result = evaluateGate(readme.input(set));
  assert.equal(
    result.decision,
    'qualified',
    JSON.stringify(result.checks.filter((c) => c.status !== 'pass')),
  );
});

// ---- Freshness ----

const policy = await policyOf(
  'version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\n',
);
const docs = await scene({
  type: 'documentation',
  yaml: 'version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\n',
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
  head: BASE,
  license_spdx: 'MIT',
  policy_text: '',
};
const issue: IssueSnapshot = {
  number: 7,
  state: 'open',
  locked: false,
  title: 'Fix the docs',
  body: '## Acceptance criteria\n- done\n',
  author: 'reporter',
  author_trusted: false,
  assignees: [],
  labels: ['ai-contribution-welcome'],
  label_events: [{ label: 'ai-contribution-welcome', actor: 'maintainer', at: 1000 }],
  edited_at: null,
  edited_by: null,
  competing_pull_requests: [],
  truncated: false,
};
const blobs = Object.fromEntries(docs.changeset.files.map((file) => [file.path, file.before]));
const fresh = (change: Partial<FreshnessInput> = {}): boolean =>
  checkFreshness({
    task: docs.task,
    changeset: docs.changeset,
    repo,
    issue,
    issue_digest: digest,
    policy: { ok: true, ...policy },
    head_blobs: blobs,
    own_pull_request: null,
    for_release: true,
    ...change,
  }).every((check) => check.status === 'pass');

test('withdrawn consent, changed text, competing work and moved files all stop a release', async () => {
  assert.ok(fresh(), 'control');
  const paused = await policyOf('version: 1\nenabled: false\nsubmission: {mode: verified_only}\n');
  const stops: Record<string, Partial<FreshnessInput>> = {
    'nothing readable': { repo: null },
    'issue gone': { issue: null },
    'no digest': { issue_digest: null },
    'text changed': { issue_digest: `sha256:${'0'.repeat(64)}` },
    'policy removed': { policy: { ok: false, reason: 'missing', problems: [] } },
    paused: { policy: { ok: true, ...paused } },
    'label removed': { issue: { ...issue, labels: [], label_events: [] } },
    'issue closed': { issue: { ...issue, state: 'closed' } },
    'someone assigned': { issue: { ...issue, assignees: ['dev'] } },
    'another issue': { issue: { ...issue, number: 8 } },
    'another repository': { repo: { ...repo, name: 'other' } },
    'made private': { repo: { ...repo, is_public: false } },
    'someone else’s pull request': {
      issue: { ...issue, competing_pull_requests: [{ number: 9, author: 'x', head: 'fix' }] },
      own_pull_request: 10,
    },
    'file moved upstream': { head_blobs: { ...blobs, 'src/a.js': BLOB } },
    'new file already exists': { head_blobs: { ...blobs, 'test/a.test.js': BLOB } },
  };
  for (const [name, change] of Object.entries(stops)) assert.ok(!fresh(change), name);
});

test('an unread file state and a changed default branch are not "unchanged"', () => {
  const gaps: Record<string, Partial<FreshnessInput>> = {
    'state of a new file was never read': { head_blobs: { 'src/a.js': blobs['src/a.js']! } },
    'default branch changed': { repo: { ...repo, default_branch: 'next' } },
  };
  const passed = Object.entries(gaps)
    .filter(([, change]) => fresh(change))
    .map(([name]) => name);
  assert.deepEqual(passed, []);
});
