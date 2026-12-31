import type { Reading } from '@invitedhands/github';
import {
  canonicalJson,
  type IssueSnapshot,
  issueText,
  ownChecksAfter,
  type Policy,
  type Reason,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  taskDigest,
  URI,
} from '@invitedhands/protocol';
import { DAY, HOUR, LIMITS } from './limits.ts';
import { fullHour } from './results.ts';

export const ODD_TITLE: Reason = {
  code: 'pull_request_title',
  message: 'its title or a branch name is too long or has characters that nobody can see',
};

/**
 * Who may finish the checks that nobody took, and from when on. A full hour, because nobody has to know when somebody's
 * computer was on, and never earlier than the days after the label. A plan is only read, and the maintainer can write one.
 * With `never` the names are there as well, because they can still get a check like a volunteer.
 */
export function ownChecksOf(
  policy: Policy,
  owner: string,
  asked_by: string | null,
  /** Since when volunteers could take this. */
  since: number,
): { own_checks: NonNullable<TaskEnvelope['own_checks']>; own_from: number | null } {
  const days = ownChecksAfter(policy);
  const last = days === null ? null : fullHour(since) + HOUR + days * DAY;
  const from = days === 0 ? fullHour(since) : last;
  const people = [...new Set([owner, asked_by ?? owner].map((name) => name.toLowerCase()))];
  return { own_checks: { from, people }, own_from: from };
}

/** Without this, a correction that comes late would be the project's at once, and no volunteer could look at it. */
export function ownFromForVersion(own_from: number | null, policy: Policy, now: number): number | null {
  const days = Math.min(ownChecksAfter(policy) ?? 0, LIMITS.ownChecksVersionDays);
  return own_from === null || days === 0 ? own_from : Math.max(own_from, fullHour(now) + HOUR + days * DAY);
}

/** The task as everybody who works on it gets it. Null when its title or the name of a branch is nothing that we can show. */
export async function taskOf(
  { repo: { owner, name }, project_id: number }: Pick<Reading, 'repo' | 'project_id'>,
  { policy, digest, origin }: { policy: Policy; digest: string; origin: TaskEnvelope['origin'] },
  issue: Pick<IssueSnapshot, 'number' | 'title' | 'body' | 'shown'>,
  contentDigest: string,
  rest: Pick<
    TaskEnvelope,
    'epoch' | 'type' | 'baseline' | 'acceptance_criteria' | 'part' | 'pull_request' | 'own_checks'
  >,
): Promise<{ envelope: string; task_digest: string } | null> {
  const task = TaskEnvelopeSchema.safeParse({
    schema: URI.task,
    repository: { host: 'github.com', owner, name, number },
    origin,
    issue: { number: issue.number, content_digest: contentDigest },
    policy,
    policy_digest: digest,
    // A hidden comment is text the maintainer did not see when approving, so nobody works from it.
    untrusted: { title: issue.title, body: issueText(issue) },
    ...rest,
  });
  if (!task.success) return null;
  return { envelope: canonicalJson(task.data), task_digest: await taskDigest(task.data) };
}
