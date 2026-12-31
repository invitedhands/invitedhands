import {
  type Changeset,
  candidateDigest,
  digestOf,
  type Finding,
  type Policy,
  type Role,
  TaskEnvelopeSchema,
  taskDigest,
  URI,
  type Work,
} from '@invitedhands/protocol';
import { MINUTE } from '../runner/job.ts';
import type { PullFacts } from './ask-github.ts';
import type { OwnJob } from './types.ts';

/** Puts the same kind of job together that the board makes for volunteers, so that one runner does both. */

export interface Step {
  role: Extract<Role, 'implementer' | 'final' | 'security'>;
  commit: string;
  branch: string;
  policy: Policy;
  pull: PullFacts | null;
  /** The change to read, or the last one that was not good enough. */
  changeset: Changeset | null;
  /** The words of the author, for whoever reads the change. */
  summary: string | null;
  feedback: readonly Finding[];
  /** The runner stops before this moment. */
  until: number;
}

/** There is no reservation that could run out, and nothing is sent. The names say so to whoever reads a log. */
const LEASE_ID = 'own';

export async function workFor(job: OwnJob, step: Step): Promise<Work> {
  const { repository, request, title, text, criteria, text_digest, type } = job;
  const { role, commit, branch, policy, pull, changeset } = step;
  const task = TaskEnvelopeSchema.parse({
    schema: URI.task,
    epoch: 1,
    repository: { host: 'github.com', owner: repository.owner, name: repository.name },
    origin: {
      ...{ source: 'own', adapter_version: '1', external_id: null, external_url: null },
      authorization: {
        kind: 'platform_record',
        reference: 'the person at this computer',
        digest: text_digest,
      },
    },
    // A sentence has no number, and nobody sees this one.
    issue: { number: request.kind === 'sentence' ? 1 : request.number, content_digest: text_digest },
    baseline: { branch, commit },
    policy,
    policy_digest: await digestOf(policy),
    type: type ?? 'pull_request',
    ...(pull ? { pull_request: { head_commit: pull.head_commit, author: pull.author } } : {}),
    acceptance_criteria: criteria,
    untrusted: { title, body: text },
  });
  return {
    lease: { id: LEASE_ID, role, fence: 1, expires_at: step.until + MINUTE },
    task_id: LEASE_ID,
    task,
    task_digest: await taskDigest(task),
    candidate: changeset && { digest: await candidateDigest(changeset), changeset },
    feedback: [...step.feedback],
    ...(role === 'implementer' ? {} : { to_check: { summary: step.summary, test_run: null } }),
    revision: 0,
  };
}
