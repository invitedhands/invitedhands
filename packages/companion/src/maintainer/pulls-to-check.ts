import {
  checkRequested,
  ownChecksAfter,
  type Policy,
  type Refusal,
  type RepoSnapshot,
  refusalOf,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { type Events, IssueSchema, toIssue } from '../github-issue.ts';
import { readPublic } from '../github-public.ts';

/**
 * The board reads a pull request only when a volunteer asks for work. While nobody comes, the maintainer would read
 * that nothing waits, so their own computer looks at the labels.
 */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** One question to GitHub for each. The oldest ones are among them, because the maintainer can finish those. */
export const MOST_PULLS = 5;
const OLDEST = 2;

export interface PullToCheck {
  number: number;
  title: string;
  /** Since when the label is on. */
  since: number;
  /** When the people of the project can check it themselves. Null: their policy leaves it to volunteers. */
  yours_from: number | null;
}

export interface PullsToCheck {
  open: PullToCheck[];
  refused: { number: number; title: string; refusal: Refusal }[];
  /** More have the label. */
  more: boolean;
}

/** A project with a policy that works, and how to read more about it. */
export interface Project {
  fetcher: typeof fetch;
  root: string;
  snapshot: RepoSnapshot;
  policy: Policy;
  /** Null when there is nothing to tell. What could not be read is noted for the whole look. */
  events: (issue: z.infer<typeof IssueSchema>) => Promise<Events | null>;
}

/** When the board gave its last answer about a pull request. Null: it is being checked. */
export type Answered = ReadonlyMap<number, number | null>;

const fullHour = (time: number): number => Math.floor(time / HOUR) * HOUR;

/** The board counts the same way, see `ownChecksOf` there. */
function yoursFrom(policy: Policy, since: number): number | null {
  const days = ownChecksAfter(policy);
  if (days === null) return null;
  return fullHour(since) + (days === 0 ? 0 : HOUR + days * DAY);
}

/** The answer is about this label, and not about an older one. The board gives only the hour. */
const isAnswered = (answered: Answered, number: number, since: number): boolean =>
  (answered.get(number) ?? 0) >= fullHour(since);

export async function pullsToCheck(
  { fetcher, root, snapshot, policy, events }: Project,
  { numbers, answered }: { numbers: ReadonlySet<number>; answered: Answered },
): Promise<PullsToCheck> {
  const all = new Map<number, z.infer<typeof IssueSchema>>();
  const found: PullsToCheck = { open: [], refused: [], more: false };
  for (const label of policy.checks?.eligible_labels.slice(0, 5) ?? []) {
    const query = new URLSearchParams({ labels: label, state: 'open', per_page: '50' });
    const page = await readPublic(fetcher, `${root}/issues?${query}`, z.array(IssueSchema));
    for (const one of page?.data ?? [])
      if (one.pull_request !== undefined && !numbers.has(one.number) && answered.get(one.number) !== null)
        all.set(one.number, one);
    found.more ||= page?.more ?? false;
  }
  const newest = [...all.values()].sort((a, b) => b.number - a.number);
  const waiting = newest.filter(({ number }) => !answered.has(number));
  const sorted = [
    ...(waiting.length > MOST_PULLS
      ? [...waiting.slice(0, MOST_PULLS - OLDEST), ...waiting.slice(-OLDEST)]
      : waiting),
    ...newest.filter(({ number }) => answered.has(number)),
  ];
  found.more ||= newest.length > MOST_PULLS;
  for (const one of sorted.slice(0, MOST_PULLS)) {
    const { number, title } = one;
    const seen = await events(one);
    if (!seen) continue;
    const request = checkRequested(snapshot, toIssue(one, seen), policy);
    if (!request.wanted) {
      const refusal = answered.has(number) ? null : refusalOf(request.reasons);
      if (refusal) found.refused.push({ number, title, refusal });
    } else if (request.by === 'label' && !isAnswered(answered, number, request.approved_at)) {
      const since = request.approved_at;
      found.open.push({ number, title, since, yours_from: yoursFrom(policy, since) });
    }
  }
  return found;
}
