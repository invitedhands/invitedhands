import assert from 'node:assert/strict';
import {
  buildFileChange,
  type Changeset,
  type CountedAttestation,
  candidateDigest,
  digestOf,
  type GateInput,
  type Participant,
  type Policy,
  type Predicate,
  parsePolicy,
  type SuiteResult,
  type TaskEnvelope,
  type TestRun,
  taskDigest,
  URI,
} from '@invitedhands/protocol';

/** Shared fixtures. Every identity, digest and result here is invented; nothing is evidence about a real project. */

export const NOW = 1_800_000_000_000;
export const DAY = 24 * 60 * 60 * 1000;
export const BASE = 'a'.repeat(40);
export const BLOB = 'b'.repeat(40);
export const digest = await digestOf('fixture');
export const RECIPE = await digestOf('approved recipe');

/** A small deterministic generator, so that a failing round can be repeated. */
export function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
}

/** Processor time, not wall time, so that a busy machine does not make these tests fail. */
export async function cpuMs(run: () => unknown): Promise<number> {
  const before = process.cpuUsage();
  await run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

export async function policyOf(yaml: string): Promise<{ policy: Policy; digest: string }> {
  const parsed = await parsePolicy(yaml);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed;
}

export const CODE_POLICY = `version: 1
enabled: true
tasks: {types: [bugfix, tests, documentation]}
quality: {test_profile: node-test}
changes: {max_files: 20, max_diff_lines: 1000}
submission: {mode: verified_only}
`;

export const suite = (change: Partial<SuiteResult> = {}): SuiteResult => ({
  exit_code: 0,
  timed_out: false,
  passed: 10,
  failed: 0,
  skipped: 0,
  failed_tests: [],
  output_digest: digest,
  ...change,
});

/** A truthful run of a real fix: the new test fails without the fix and passes with it. */
export const goodRun = (change: Partial<TestRun> = {}): TestRun => ({
  profile: 'node-test',
  sandbox: { kind: 'docker', strength: 'rootless_container', network: 'none', image_digest: null },
  baseline: suite(),
  tests_only: suite({ exit_code: 1, failed: 1, failed_tests: ['new test'] }),
  candidate: suite({ passed: 11 }),
  tool_versions: {},
  ...change,
});

export interface Scene {
  task: TaskEnvelope;
  changeset: Changeset;
  attest(
    owner: string,
    role: Predicate['role'],
    change?: Partial<Predicate>,
    extra?: Partial<Omit<CountedAttestation, 'by'>> & { by?: Partial<Participant> },
  ): CountedAttestation;
  input(attestations: CountedAttestation[]): GateInput;
  /** The smallest honest set: implementer, two reviewers and a test runner, all different people. */
  honest(): CountedAttestation[];
}

export function person(owner: string, change: Partial<Participant> = {}): Participant {
  return { device_id: `dev_${owner}`, owner, standing: 'verified', revoked: false, ...change };
}

export async function scene(
  options: { type?: TaskEnvelope['type']; yaml?: string; title?: string; changeset?: Changeset } = {},
): Promise<Scene> {
  const policy = await policyOf(options.yaml ?? CODE_POLICY);
  const task: TaskEnvelope = {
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
    baseline: { branch: 'main', commit: BASE },
    policy: policy.policy,
    policy_digest: policy.digest,
    type: options.type ?? 'bugfix',
    acceptance_criteria: ['It works'],
    untrusted: { title: options.title ?? 'Fix the parser', body: 'text' },
  };
  const changeset: Changeset = options.changeset ?? {
    schema: URI.candidate,
    baseline_commit: BASE,
    files: [
      (await buildFileChange('src/a.js', 'one\n', 'two\n'))!,
      (await buildFileChange('test/a.test.js', null, "test('new test', () => {});\n"))!,
    ],
  };
  const task_digest = await taskDigest(task);
  const candidate_digest = await candidateDigest(changeset);

  const attest: Scene['attest'] = (owner, role, change = {}, extra = {}) => {
    const { by, ...rest } = extra;
    return {
      candidate: candidate_digest,
      assigned_role: role,
      predicate: {
        role,
        mode: 'live',
        performed_by: 'agent',
        task_digest,
        policy_digest: task.policy_digest,
        baseline_commit: BASE,
        recipe_digest: RECIPE,
        lease_id: `lease-${owner}-${role}`,
        agent: {
          adapter: 'x',
          adapter_version: '1',
          provider: 'p',
          model: 'm',
          model_confidence: 'self_reported',
        },
        verdict: 'pass',
        issue_reproduced: 'yes',
        findings: [],
        test_run: role === 'test_run' ? goodRun() : null,
        summary: 'done',
        started_at: NOW - 2000,
        finished_at: NOW - 1000,
        ...change,
      },
      ...rest,
      by: person(owner, by),
    };
  };
  return {
    task,
    changeset,
    attest,
    input: (attestations) => ({
      task,
      task_digest,
      candidate_digest,
      changeset,
      implementer: person('ian'),
      attestations,
      approved_recipes: [RECIPE],
      now: NOW,
    }),
    honest: () => [
      attest('ian', 'implementer'),
      attest('cora', 'correctness'),
      attest('sam', 'security'),
      attest('tess', 'test_run'),
    ],
  };
}

/** One changed file, for checks that only look at paths and lines. */
export const change = (path: string, add: string[], remove: string[] = []): Changeset => ({
  schema: URI.candidate,
  baseline_commit: BASE,
  files: [{ path, op: 'modify', before: BASE, after: BLOB, hunks: [{ start: 0, remove, add }] }],
});
