import {
  type Changeset,
  candidateDigest,
  type DeviceKey,
  digestOf,
  EnvelopeSchema,
  type Evidence,
  type Finding,
  type GateResult,
  generateKey,
  type Plan,
  type PlanAnswer,
  type PlanReport,
  type Predicate,
  parsePolicy,
  planChangeset,
  planDigest,
  type Role,
  signAttestation,
  signPlanReport,
  TaskEnvelopeSchema,
  taskDigest,
  URI,
} from '@invitedhands/protocol';
import { SETUP } from './plan-example.ts';

/** What a board answers when volunteers finished a plan. Signed with a key that is made for one test. */

const NOW = Date.UTC(2026, 6, 24, 12);
const DIGEST = `sha256:${'1'.repeat(64)}`;
const BASE = 'a'.repeat(40);

export interface SignedPlan {
  key: DeviceKey;
  answer: PlanAnswer & { evidence: Evidence };
}

export const finding = (severity: Finding['severity'], summary: string): Finding => ({
  ...{ severity, category: 'scope', path: null, line: null, summary },
});

export async function signedPlan(
  plan: Plan,
  findings: Finding[] = [],
  over: Partial<PlanReport> = {},
  /** Of the first reader. */
  verdict: Predicate['verdict'] = findings.length > 0 ? 'fail' : 'pass',
): Promise<SignedPlan> {
  const parsed = await parsePolicy(`${SETUP}plans: {}\n`);
  if (!parsed.ok) throw new Error('the example is no valid setup');
  const task = TaskEnvelopeSchema.parse({
    ...{ schema: URI.task, epoch: 1, type: 'plan', acceptance_criteria: [] },
    repository: { host: 'github.com', owner: 'acme', name: 'queue' },
    origin: {
      ...{ source: 'native', adapter_version: '1', external_id: null, external_url: null },
      authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest: DIGEST },
    },
    issue: { number: 40, content_digest: DIGEST },
    baseline: { branch: 'main', commit: BASE },
    ...{ policy: parsed.policy, policy_digest: parsed.digest },
    untrusted: { title: 'Rewrite the queue', body: 'It is slow.' },
  });
  const changeset = await planChangeset(plan, BASE);
  const task_digest = await taskDigest(task);
  const read = async (
    role: Role,
    owner: string,
    said: Finding[],
    about: Changeset,
    result: Predicate['verdict'] = 'pass',
  ) => {
    const { key } = await generateKey();
    const envelope = await signAttestation(key, await candidateDigest(about), {
      ...{ role, mode: 'live', performed_by: 'agent', task_digest, policy_digest: parsed.digest },
      ...{ baseline_commit: BASE, recipe_digest: DIGEST, lease_id: `lease-${owner}` },
      agent: {
        ...{ adapter: 'fixture', adapter_version: '1', provider: 'example', model: 'example' },
        model_confidence: 'self_reported',
      },
      ...{ verdict: result, issue_reproduced: 'not_applicable', findings: said },
      ...{ test_run: null, summary: 'Read it.', started_at: NOW, finished_at: NOW },
    });
    return {
      envelope: EnvelopeSchema.parse(envelope),
      public_key: key.publicKey,
      owner,
      standing: 'verified' as const,
      assigned_role: role,
    };
  };
  const gate: Pick<GateResult, 'decision' | 'simulated' | 'checks' | 'residual_findings'> = {
    ...{ decision: findings.length > 0 ? 'changes_requested' : 'qualified', simulated: false },
    ...{ checks: [], residual_findings: [] },
  };
  const bundle: Omit<Evidence, 'certificate'> = {
    ...{ schema: 'urn:invitedhands:evidence:v1', task, task_digest, changeset, gate, freshness: [] },
    ...{ candidate_digest: await candidateDigest(changeset), decided_at: NOW },
    attestations: [
      await read('implementer', 'wren', [], changeset),
      await read('correctness', 'rhea', findings, changeset, verdict),
      await read('security', 'silas', [], changeset),
    ],
  };
  const { key } = await generateKey();
  const certificate = await signPlanReport(key, {
    ...{
      schema: URI.planReport,
      repository: { owner: 'acme', name: 'queue' },
      issue: 40,
      issue_digest: DIGEST,
    },
    ...{ baseline_commit: BASE, result: findings.length > 0 ? 'objections' : 'no_objection' },
    ...{ written_by: 'wren', read_by: ['rhea', 'silas'], plan_digest: await planDigest(plan), task_digest },
    ...{ candidate_digest: bundle.candidate_digest, policy_digest: parsed.digest },
    ...{ evidence_digest: await digestOf(bundle), issued_at: NOW },
    ...over,
  });
  return { key, answer: { state: 'ready', evidence: { ...bundle, certificate } } };
}
