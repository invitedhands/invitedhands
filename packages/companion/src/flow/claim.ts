import { type ClaimRequest, type ClaimResponse, isSaid, sentenceOf } from '@invitedhands/protocol';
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

/** Tells the person why, as far as the board says it. */
export function noJob(person: Person, claimed: Claimed): JobReport {
  const { answer } = claimed;
  const later = `Try again in about ${plural(Math.max(1, Math.ceil(answer.retry_after_s / 60)), 'minute')}.`;
  person.tell(
    'There is no job for you right now.',
    ...whyNot(claimed),
    `${later} Your weekly limit was not touched.`,
  );
  return {
    ...{ exit: EXIT.ok, outcome: 'no_job', note: `There is no job right now. ${later}` },
    retry_after_s: answer.retry_after_s,
  };
}
