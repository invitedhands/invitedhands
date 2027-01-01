import {
  type ClaimRequest,
  type ClaimResponse,
  isSaid,
  PRODUCT,
  type RepoRef,
  repoKey,
  sentenceOf,
} from '@invitedhands/protocol';
import type { BoardClient } from '../client.ts';
import { EXIT } from '../errors.ts';
import { plural } from '../terminal.ts';
import type { JobReport } from './open-job.ts';
import type { Person } from './person.ts';

/** Asks the board for one job. */

export interface Claimed {
  request: ClaimRequest;
  answer: ClaimResponse;
  /** What else a person can do about a reason, see `moreAbout` in the client. */
  more: BoardClient['moreAbout'];
}

/** Without the final check, which nobody gets from a project that they did not name. */
const anywhere = (request: ClaimRequest): ClaimRequest => ({
  ...request,
  roles: request.roles.filter((role) => role !== 'final'),
  repositories: [],
});

/** The projects that the person chose come first. All others only when they allowed that as well. */
export async function claim(client: BoardClient, request: ClaimRequest, any: boolean): Promise<Claimed> {
  const answer = await client.claim(request);
  const wider = anywhere(request);
  const more = client.moreAbout;
  if (answer.work || !any || request.repositories.length === 0 || wider.roles.length === 0)
    return { request, answer, more };
  return { request: wider, answer: await client.claim(wider), more };
}

/** That nothing is waiting is what we say ourselves. */
const whyNot = ({ answer, more }: Claimed): string[] => [
  ...new Set(
    answer.reasons
      .filter((reason) => !isSaid(reason, 'nothing_waiting'))
      .slice(0, 5)
      .map((reason) => [sentenceOf(reason), more(reason.says) ?? []].flat().join(' ')),
  ),
];

/** After the last check of a change. `note` says why there is no more, when the board has a reason. */
export const nothingLeft = (claimed: Claimed): JobReport => ({
  ...{ exit: EXIT.ok, outcome: 'no_job', retry_after_s: claimed.answer.retry_after_s },
  note: whyNot(claimed).join(' '),
});

/**
 * Which kind of work waits that this request left out, as the start of a hint. Null when the board gave a reason of its
 * own, when nothing else waits, or when the list cannot be read. It is a hint and no promise of a job.
 */
export async function waitsForOthers(
  client: BoardClient,
  { request, answer }: Claimed,
  ignored: (repo: RepoRef) => boolean,
): Promise<string | null> {
  // A request for named checks only says nothing about what somebody else could do.
  if (request.named || request.finish) return null;
  if (answer.reasons.some((reason) => !isSaid(reason, 'nothing_waiting'))) return null;
  const all = await client.repositories().catch(() => null);
  if (all === null) return null;
  const chosen = new Set(request.repositories.map(repoKey));
  const open = all.filter(
    (entry) => (chosen.size === 0 || chosen.has(repoKey(entry))) && !entry.by_invitation && !ignored(entry),
  );
  const { roles } = request;
  if (!roles.includes('implementer') && open.some((entry) => entry.implementations_wanted > 0))
    return 'Projects are waiting for someone to write changes right now.';
  const reviews = roles.includes('correctness') || roles.includes('security');
  if (!reviews && open.some((entry) => entry.reviews_wanted + entry.checks_wanted > 0))
    return 'Projects are waiting for reviews right now.';
  return null;
}

/** What to type to switch on another kind of help. */
export const toAllowThat = (plugin: boolean): string =>
  plugin ? 'To allow that too, type: /invitedhands:setup' : `To allow that too, run: ${PRODUCT.bin} setup`;

/** Tells the person why, as far as the board says it. */
export function noJob(person: Person, claimed: Claimed, hint: string | null = null): JobReport {
  const { answer } = claimed;
  const later = `Try again in about ${plural(Math.max(1, Math.ceil(answer.retry_after_s / 60)), 'minute')}.`;
  person.tell(
    'There is no job for you right now.',
    ...whyNot(claimed),
    ...(hint === null ? [] : [hint]),
    `${later} Your weekly limit was not touched.`,
  );
  const note = ['There is no job right now.', ...(hint === null ? [] : [hint]), later].join(' ');
  return {
    ...{ exit: EXIT.ok, outcome: 'no_job', note },
    retry_after_s: answer.retry_after_s,
  };
}
