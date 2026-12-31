import {
  type ClaimRequest,
  candidateDigest,
  digestOf,
  type Predicate,
  planOf,
  repoKey,
  taskDigest,
  type Work,
} from '@invitedhands/protocol';
import type { JobResult } from './runner-port.ts';

/**
 * The board is not trusted. These checks make sure that the job shown to the person is the job that was asked
 * for, and that the statement signed afterwards is about exactly that job.
 */

export async function offerProblem(work: Work, request: ClaimRequest, now: number): Promise<string | null> {
  const { task, lease, candidate } = work;
  if (!request.roles.includes(lease.role)) return 'it is for a role you did not offer';
  const wanted = request.repositories.map(repoKey);
  if (wanted.length > 0 && !wanted.includes(repoKey(task.repository)))
    return 'it is for a project you did not choose';
  if (request.issue !== undefined && task.issue.number !== request.issue) return 'it is for another issue';
  const { finish } = request;
  if (finish?.issue !== undefined && task.issue.number !== finish.issue) return 'it is about another change';
  if ((await taskDigest(task)) !== work.task_digest) return 'its fingerprint does not match its content';
  if ((await digestOf(task.policy)) !== task.policy_digest) return 'the policy fingerprint does not match';
  if (!task.policy.enabled) return 'the project paused its policy';
  if (task.type === 'plan' && lease.role === 'implementer' && !request.plans)
    return 'it asks for a plan, and you did not offer to write one';
  if (task.type === 'plan' && lease.role === 'test_run') return 'a plan has nothing to run';
  // What was sent back comes with the last version, because the next writer repairs that one.
  const mayHave = lease.role === 'implementer' && work.revision > 0;
  if (!mayHave && (lease.role === 'implementer') !== (candidate === null)) return 'it does not fit its role';
  if (task.pull_request && lease.role === 'implementer')
    return 'it asks for a change to a pull request that already exists';
  if (candidate) {
    if ((await candidateDigest(candidate.changeset)) !== candidate.digest)
      return 'the change does not match its fingerprint';
    if (candidate.changeset.baseline_commit !== task.baseline.commit)
      return 'the change was made for another version';
    if (task.type === 'plan' && planOf(candidate.changeset) === null) return 'its plan cannot be read';
  }
  if (lease.expires_at <= now) return 'its time is already over';
  return null;
}

/** A signature covers only what this returns null for. */
export async function resultProblem(
  work: Work,
  result: Extract<JobResult, { outcome: 'finished' }>,
): Promise<string | null> {
  const { predicate, changeset } = result;
  const expected: Partial<Predicate> = {
    role: work.lease.role,
    lease_id: work.lease.id,
    task_digest: work.task_digest,
    policy_digest: work.task.policy_digest,
    baseline_commit: work.task.baseline.commit,
  };
  for (const [field, value] of Object.entries(expected)) {
    if (predicate[field as keyof Predicate] !== value)
      return `the result has another ${field.replaceAll('_', ' ')}`;
  }
  if (work.lease.role !== 'implementer') return changeset ? 'a review must not contain a change' : null;
  if (!changeset) return 'the change is missing';
  if (work.task.type === 'plan' && planOf(changeset) === null) return 'it holds no plan that can be read';
  return changeset.baseline_commit === work.task.baseline.commit
    ? null
    : 'the change was made for another version';
}
