import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Changeset,
  ChangesetSchema,
  type CountedAttestation,
  candidateDigest,
  checkFreshness,
  evaluateGate,
  type Finding,
  type GateResult,
  generateKey,
  type IssueSnapshot,
  issueContentDigest,
  openPlanReport,
  PLAN_FILE,
  type Plan,
  PlanSchema,
  type Predicate,
  parsePolicy,
  planChangeset,
  planDigest,
  planIssues,
  planOf,
  planText,
  type RepoSnapshot,
  signPlanReport,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  URI,
} from '../src/index.ts';

/** From the plan that a volunteer hands in to the report that the maintainer reads. */

const NOW = Date.UTC(2026, 11, 1);
const digest = `sha256:${'1'.repeat(64)}`;
const base = 'a'.repeat(40);
const LABEL = 'ai-plan-welcome';
const parsed = await parsePolicy(`version: 1
enabled: true
tasks: {types: [improvement, tests]}
quality: {test_profile: node-test, independent_reviews: 3, trusted_reviewers: [boss]}
review_checklist: {correctness: [The change follows the guide.]}
plans: {}
`);
assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());

const plan: Plan = PlanSchema.parse({
  schema: URI.plan,
  goal: 'The storage needs no server any more.',
  summary: 'First reading, then a test of the whole.',
  parts: [
    {
      id: 'read',
      title: 'Read from a file',
      goal: 'Reading works without a server.',
      type: 'improvement',
      by: 'volunteer',
      decisions: ['The file is called `store.json`.'],
      acceptance_criteria: ['Reading has a test'],
      after: [],
      touches: ['src/read.js'],
    },
    {
      id: 'whole',
      title: 'Check the whole',
      goal: 'Nothing asks for a server.',
      type: 'tests',
      by: 'volunteer',
      decisions: [],
      acceptance_criteria: ['A test runs without a server'],
      after: ['read'],
      touches: ['test/whole.test.js'],
    },
  ],
});
const changeset = await planChangeset(plan, base);

const issue: IssueSnapshot = {
  number: 40,
  state: 'open',
  locked: false,
  title: 'Rewrite the storage',
  body: 'It should no longer need a server.',
  author: 'dana',
  author_trusted: false,
  assignees: [],
  labels: [LABEL],
  label_events: [{ label: LABEL, actor: 'maintainer', at: NOW }],
  edited_at: null,
  edited_by: null,
  competing_pull_requests: [],
  truncated: false,
};
const issue_digest = await issueContentDigest(issue);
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
  issue: { number: 40, content_digest: issue_digest },
  baseline: { branch: 'main', commit: base },
  policy: parsed.policy,
  policy_digest: parsed.digest,
  type: 'plan',
  acceptance_criteria: [],
  untrusted: { title: issue.title, body: issue.body },
});

async function statement(
  role: Predicate['role'],
  owner: string,
  findings: Finding[] = [],
  about: Changeset = changeset,
): Promise<CountedAttestation> {
  return {
    candidate: await candidateDigest(about),
    device_id: `device-${owner}`,
    assigned_role: role,
    by: { device_id: `device-${owner}`, owner, standing: 'verified', revoked: false },
    predicate: {
      role,
      lease_id: `lease-${owner}`,
      task_digest: digest,
      policy_digest: parsed.ok ? parsed.digest : '',
      baseline_commit: base,
      recipe_digest: digest,
      agent: { provider: 'example', model: 'example' },
      performed_by: 'agent',
      mode: 'live',
      started_at: NOW - 1000,
      finished_at: NOW,
      verdict: 'pass',
      findings,
      issue_reproduced: 'not_applicable',
      test_run: null,
    } as unknown as Predicate,
  } as CountedAttestation;
}

async function decide(attestations: CountedAttestation[], about = changeset): Promise<GateResult> {
  return evaluateGate({
    task,
    task_digest: digest,
    candidate_digest: await candidateDigest(about),
    changeset: about,
    implementer: { device_id: 'device-ada', owner: 'ada', standing: 'verified', revoked: false },
    attestations,
    approved_recipes: [digest],
    now: NOW,
  });
}
const failed = (result: GateResult): string[] =>
  result.checks.filter(({ status }) => status !== 'pass').map(({ id }) => id);

test('a plan needs two readers and nothing that only makes sense for code', async () => {
  const ada = await statement('implementer', 'ada');
  assert.deepEqual(failed(await decide([ada])), [
    'correctness_review',
    'security_review',
    'review_threshold',
  ]);
  const both = [ada, await statement('correctness', 'bo'), await statement('security', 'cy')];
  const result = await decide(both);
  // No test run, no point of the checklist for code, no reviewer chosen by the maintainer and no third reviewer.
  assert.deepEqual(failed(result), []);
  assert.equal(result.decision, 'qualified');
  assert.equal(result.checklist, undefined);
  assert.equal((await decide([ada, both[1]!, await statement('security', 'bo')])).decision, 'pending');
  const gap: Finding = { severity: 'high', category: 'other', summary: 'Writing is missing.' } as Finding;
  const objected = await decide([ada, both[1]!, await statement('security', 'cy', [gap])]);
  assert.equal(objected.decision, 'changes_requested');
  assert.deepEqual(failed(objected).includes('no_objection'), true);
});

test('only exactly one plan in its one spelling is taken for a plan', async () => {
  assert.ok(ChangesetSchema.safeParse(changeset).success);
  assert.deepEqual(planOf(changeset), plan);
  const [file] = changeset.files;
  const written = async (text: string): Promise<Changeset> => ({
    ...changeset,
    files: [{ ...file!, hunks: [{ start: 0, remove: [], add: text.split('\n') }] }],
  });
  const text = planText(plan);
  assert.ok(planOf(await written(text)));
  for (const [name, other] of Object.entries({
    'a field twice': text.replace('  "goal":', '  "goal": "Something else.",\n  "goal":'),
    'other spaces': text.replace('  "goal":', `${' '.repeat(300)}"goal":`),
    'something more': `${text}\n`,
    'not a plan': '{}',
    'no JSON': 'Delete everything.',
  }))
    assert.equal(planOf(await written(other)), null, name);
  assert.equal(planOf({ ...changeset, files: [file!, { ...file!, path: 'src/a.js' }] }), null);
  assert.equal(planOf({ ...changeset, files: [{ ...file!, path: 'src/plan.json' }] }), null);
  const code = { ...changeset, files: [{ ...file!, path: 'src/a.js' }] };
  assert.equal((await decide([], code)).decision, 'rejected');
  assert.equal(file!.path, PLAN_FILE);
});

test('a plan that cannot be carried out is refused before anybody reads it', async () => {
  const [read, whole] = plan.parts;
  const wrong = { ...plan, parts: [{ ...read!, touches: ['package.json'] }, whole!] };
  const result = await decide([], await planChangeset(wrong, base));
  assert.equal(result.decision, 'rejected');
  assert.match(result.checks.find(({ id }) => id === 'plan_sound')!.detail, /package\.json/);
  const long = {
    ...plan,
    parts: Array.from({ length: 50 }, (_, index) => ({
      ...read!,
      id: `p${index}`,
      goal: 'So. '.repeat(240),
      acceptance_criteria: Array.from({ length: 15 }, () => 'It is so. '.repeat(29)),
    })),
  };
  assert.ok(planText(long).split('\n').length < 1000, 'the largest plan fits into one change');
  assert.equal((await decide([], await planChangeset(long, base))).decision, 'rejected');
});

test('a plan stays wanted only while the request for it stands', async () => {
  const repo: RepoSnapshot = {
    owner: 'org',
    name: 'project',
    is_public: true,
    is_archived: false,
    is_disabled: false,
    is_fork: false,
    accepts_outside_pull_requests: true,
    default_branch: 'main',
    head: 'b'.repeat(40),
    license_spdx: 'MIT',
    policy_text: null,
  };
  const problems = async (change: Partial<IssueSnapshot>): Promise<string[]> => {
    const now = { ...issue, ...change };
    return checkFreshness({
      task,
      changeset,
      repo,
      issue: now,
      issue_digest: await issueContentDigest(now),
      policy: parsed,
      head_blobs: {},
      own_pull_request: null,
      for_release: false,
    })
      .filter(({ status }) => status !== 'pass')
      .map(({ id }) => id);
  };
  assert.deepEqual(await problems({}), []);
  assert.deepEqual(await problems({ labels: [], label_events: [] }), ['consent_current']);
  assert.deepEqual(await problems({ parts: { total: 2, completed: 0 } }), ['consent_current']);
  assert.deepEqual(await problems({ body: 'Something else.' }), ['issue_unchanged']);
});

test('the report is signed, and the issues say that volunteers suggested the split', async () => {
  const { key } = await generateKey();
  const report = {
    schema: URI.planReport,
    repository: { owner: 'org', name: 'project' },
    issue: 40,
    issue_digest,
    baseline_commit: base,
    result: 'no_objection' as const,
    written_by: 'ada',
    read_by: ['bo', 'cy'],
    plan_digest: await planDigest(plan),
    candidate_digest: await candidateDigest(changeset),
    task_digest: digest,
    policy_digest: parsed.ok ? parsed.digest : '',
    evidence_digest: digest,
    issued_at: NOW,
  };
  const envelope = await signPlanReport(key, report);
  assert.deepEqual(await openPlanReport(envelope, key.publicKey), report);
  assert.equal(await openPlanReport(envelope, (await generateKey()).key.publicKey), null);

  const issues = planIssues(plan, { parent: 40, by_volunteers: true })!;
  assert.deepEqual(
    issues.map(({ part }) => part.id),
    ['read', 'whole'],
  );
  assert.match(
    issues[0]!.body,
    /Part of #40: The storage needs no server any more\.[\s\S]*Volunteers suggested it/,
  );
  assert.doesNotMatch(planIssues(plan, { parent: 40, by_volunteers: false })![0]!.body, /Volunteers/);
  assert.equal(planIssues({ ...plan, goal: 'Ask @victim' }, { parent: 40, by_volunteers: true }), null);
  assert.equal(planIssues({ ...plan, goal: undefined }, { parent: 40, by_volunteers: true }), null);
});
