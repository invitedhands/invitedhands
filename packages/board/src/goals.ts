import { type GitHubReader, type GoalPart, UpstreamError } from '@invitedhands/github';
import { PLATFORM_LIMITS, type Reason, type TaskEnvelope } from '@invitedhands/protocol';
import type { KnownGoal } from './rows.ts';

/**
 * Parts of a goal whose split volunteers suggested. Each part can look harmless while the whole is not, so the last one
 * starts when all others are finished, and its security review covers what all of them changed.
 */

interface PartOffer {
  part: NonNullable<TaskEnvelope['part']>;
  /** Other open parts that nobody has started. Null for the last part, which needs none. */
  free_parts: number[] | null;
  /** Who built a part, for the last one. See `TaskRow`. */
  built_by: string[] | null;
}

const WAITS_FOR_OTHERS: Reason = {
  code: 'comes_last',
  message:
    'This is one part of a larger goal, and somebody is working on every other part that is open. One part has to come last, because its reviewers look at all parts together. It can start when the others are finished.',
};
const UNREADABLE: Reason = {
  code: 'not_shown',
  message:
    'This is one part of a larger goal, and GitHub could not show the other parts just now. Try again in ten minutes.',
};
/** As long as a name on the list of a task may be. */
const LONGEST_NAME = 240;

/** Parts that nobody works on. One of them can still be the last one. Null when GitHub does not show the parts. */
async function freeParts(
  reader: Pick<GitHubReader, 'goalParts'>,
  repo: { owner: string; name: string },
  { goal, issue, known }: { goal: number; issue: number; known: KnownGoal },
): Promise<number[] | null> {
  const others = (await reader.goalParts(repo, goal))?.filter(
    ({ number, open }) => open && number !== issue && !known.done.includes(number ?? 0),
  );
  return others?.flatMap(({ number, taken }) => (number === null || taken ? [] : [number])) ?? null;
}

/**
 * Whether the reviews of all parts together can still come. The others can be finished outside of our service, or
 * closed, and then nobody ever looks at the whole.
 */
export async function wholeCanCome(
  reader: Pick<GitHubReader, 'goalParts'>,
  repo: { owner: string; name: string },
  part: { goal: number; issue: number; known: KnownGoal },
): Promise<boolean> {
  return stillFree((await freeParts(reader, repo, part)) ?? [], part.known.begun);
}

/** What a part needs to know about the others before it may start, or why it has to wait. */
export async function partOffer(
  reader: Pick<GitHubReader, 'goalParts' | 'changedFiles'>,
  repo: { owner: string; name: string },
  { goal, issue, known }: { goal: number; issue: number; known: KnownGoal },
  personOf: (author: { login: string; id: number | null }) => string,
): Promise<PartOffer | { waits: Reason }> {
  try {
    const parts = await reader.goalParts(repo, goal);
    if (!parts) return { waits: UNREADABLE };
    const others = parts.filter(
      (part) =>
        part.number !== issue &&
        (part.open ? !known.done.includes(part.number ?? 0) : isUnmerged(part, known)),
    );
    if (others.length > 0) {
      const free = others.flatMap(({ number, taken }) => (number === null || taken ? [] : [number]));
      if (!stillFree(free, known.begun)) return { waits: WAITS_FOR_OTHERS };
      return { part: { goal, since: known.since, last: null }, free_parts: free, built_by: null };
    }
    const { last, authors } = await whole(reader, repo, parts, known);
    return {
      part: { goal, since: known.since, last },
      free_parts: null,
      built_by: [...new Set([...authors.map(personOf), ...known.builders])],
    };
  } catch (error) {
    // Only this part waits. With a shorter list, nobody could tell that something is missing.
    if (error instanceof UpstreamError) return { waits: UNREADABLE };
    throw error;
  }
}

/** Anybody's merged pull request can close an issue. Ours may still be merged later, and nobody has seen it then. */
const isUnmerged = ({ number, pulls }: GoalPart, { begun, pulls: ours }: KnownGoal): boolean =>
  number !== null && begun.includes(number) && !pulls.some((pull) => ours.includes(pull));

/** Whether another part is left that can be the last one. */
export const stillFree = (free: readonly number[], begun: readonly number[]): boolean =>
  free.some((number) => !begun.includes(number));

/** All that the merged pull requests of this goal changed. Files can be added to one after we checked it. */
async function whole(
  reader: Pick<GitHubReader, 'changedFiles'>,
  repo: { owner: string; name: string },
  parts: GoalPart[],
  known: KnownGoal,
) {
  const pulls = new Set([...parts.flatMap((part) => part.pulls), ...known.pulls]);
  const changed = await reader.changedFiles(
    repo,
    [...pulls].sort((a, b) => a - b),
  );
  const names = [...new Set(changed.flatMap(({ files }) => files))].sort();
  const files = names.filter((name) => name.length <= LONGEST_NAME).slice(0, PLATFORM_LIMITS.wholeFiles);
  const unlisted = changed.reduce((sum, { more }) => sum + more, 0);
  return {
    last: { files, more: names.length - files.length + unlisted },
    authors: changed.flatMap(({ author }) => author ?? []),
  };
}
