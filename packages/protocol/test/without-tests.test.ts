import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  type CountedAttestation,
  candidateDigest,
  evaluateGate,
  type GateResult,
  type Predicate,
  parsePolicy,
  type Role,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  taskDigest,
  URI,
} from '../src/index.ts';

/** The gate for a project that has no tests: `docs-only`. Nobody is asked to run anything there. */

const NOW = 1_800_000_000_000;
const BASE = 'a'.repeat(40);
const RECIPE = `sha256:${'5'.repeat(64)}`;

const parsed = await parsePolicy('version: 1\nenabled: true\nsubmission: {mode: verified_only}\n');
assert.ok(parsed.ok);
const { policy, digest: policy_digest } = parsed;
assert.equal(policy.quality.test_profile, 'docs-only', 'what a project gets that says nothing about tests');

const task: TaskEnvelope = TaskEnvelopeSchema.parse({
  schema: URI.task,
  epoch: 1,
  repository: { host: 'github.com', owner: 'org', name: 'project' },
  origin: {
    ...{ source: 'ai-contributions', adapter_version: '1', external_id: null, external_url: null },
    authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest: policy_digest },
  },
  issue: { number: 7, content_digest: RECIPE },
  baseline: { branch: 'main', commit: BASE },
  policy,
  policy_digest,
  type: 'documentation',
  acceptance_criteria: [],
  untrusted: { title: 'Correct the guide', body: '' },
});
const PAGE: Changeset = {
  schema: URI.candidate,
  baseline_commit: BASE,
  files: [(await buildFileChange('docs/guide.md', 'one\n', 'two\n'))!],
};
const WITH_CODE: Changeset = {
  ...PAGE,
  files: [...PAGE.files, (await buildFileChange('src/add.js', null, 'export const add = 1;\n'))!],
};

type Seat = [owner: string, role: Role, over?: Partial<Predicate>];
const TEAM: Seat[] = [
  ['author', 'implementer'],
  ['ann', 'correctness'],
  ['ben', 'security'],
];

async function decide(seats: Seat[], changeset = PAGE): Promise<GateResult> {
  const candidate = await candidateDigest(changeset);
  const task_digest = await taskDigest(task);
  const person = (owner: string) =>
    ({ device_id: `device-${owner}`, owner, standing: 'verified', revoked: false }) as const;
  const attestations = seats.map(
    ([owner, role, over], index): CountedAttestation => ({
      candidate,
      assigned_role: role,
      by: person(owner),
      predicate: {
        ...{ role, mode: 'live', performed_by: 'agent', task_digest, policy_digest, baseline_commit: BASE },
        ...{ recipe_digest: RECIPE, lease_id: `lease-${index}`, verdict: 'pass', test_run: null },
        ...{ issue_reproduced: 'not_applicable', findings: [], summary: 'Fine.' },
        agent: {
          ...{ adapter: 'test', adapter_version: '1', provider: 'none', model: 'fixture' },
          model_confidence: 'self_reported',
        },
        ...{ started_at: NOW - 2000, finished_at: NOW - 1000 },
        ...over,
      },
    }),
  );
  return evaluateGate({
    ...{ task, task_digest, candidate_digest: candidate, changeset, attestations },
    ...{ implementer: person('author'), approved_recipes: [RECIPE], now: NOW },
  });
}
const tests = ({ checks }: GateResult) => checks.find(({ id }) => id === 'independent_test_run')!;

test('three accounts are enough, and the evidence says plainly that nothing was run', async () => {
  const result = await decide(TEAM);
  assert.equal(result.decision, 'qualified', JSON.stringify(result.checks));
  assert.match(tests(result).detail, /^nothing was run: the policy names no tests/);
  assert.ok(!result.checks.some(({ id }) => id === 'test_results'));
});

test('one person never fills two of the three seats', async () => {
  for (const [name, seats] of Object.entries<Seat[]>({
    'both reviews': [TEAM[0]!, ['ann', 'correctness'], ['Ann', 'security']],
    'the author reviews for correctness': [TEAM[0]!, ['author', 'correctness'], TEAM[2]!],
    'the author reviews for security': [TEAM[0]!, TEAM[1]!, ['AUTHOR', 'security']],
    'nobody for security': TEAM.slice(0, 2),
    'nobody for correctness': [TEAM[0]!, TEAM[2]!],
    'a test run instead of a review': [TEAM[0]!, TEAM[1]!, ['ben', 'test_run']],
  }))
    assert.equal((await decide(seats)).decision, 'pending', name);
});

test('one file that is no documentation stops it, although nobody ran a test', async () => {
  const result = await decide(TEAM, WITH_CODE);
  assert.notEqual(result.decision, 'qualified');
  const { status, detail } = tests(result);
  assert.deepEqual([status, detail], ['fail', 'it changes code, and the policy names no way to test it']);
});

test('a test run that nobody asked for adds nothing, but an objection in it counts', async () => {
  const run = await decide([...TEAM, ['cleo', 'test_run']]);
  assert.equal(run.decision, 'qualified');
  assert.ok(!run.reviewers.some(({ role }) => role === 'test_run'));
  const against = await decide([...TEAM, ['cleo', 'test_run', { verdict: 'fail' }]]);
  assert.equal(against.decision, 'changes_requested');
});
