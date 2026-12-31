import { type LeaseActionSchema, type Said, say } from '@invitedhands/protocol';
import type { GivenBackRow, StoredRefusal } from './rows.ts';

/**
 * Jobs that come back because nobody should get them again: the provider of an assistant refused one, the project did
 * something that no honest project does, or nobody can read enough of a goal to review it as a whole. Trying again could
 * cost the next volunteer their account. Anybody can claim that it happened, so one person can end one job in a project
 * this way, and never the whole project. That takes two people who have both finished a job, and only for a week.
 *
 * Tests that do not work without any change are different: one computer can be the cause, and trying again costs nobody
 * an account. So the maintainer reads about it at once, and the job ends when two people say so who have finished one.
 */

export type GivenBackFor = NonNullable<ReturnType<(typeof LeaseActionSchema)['parse']>['reason']>;

const refusal = (reason: Said): string => JSON.stringify({ reason, again_at: null } satisfies StoredRefusal);

/** What the maintainer reads about the job. The first names no rule and blames nobody: one report proves nothing. */
export const REFUSAL_FOR: Record<GivenBackFor, string> = {
  provider_refused: refusal(say('refused_by_assistant')),
  suspicious_project: refusal(say('refused_by_assistant')),
  whole_unreadable: refusal(say('too_large_as_a_whole')),
  tests_do_not_work: refusal(say('tests_never_worked')),
};

type Report = Pick<GivenBackRow, 'owner' | 'author' | 'about_project'>;

/**
 * Whether two reports have nobody in common. The cause can also be a change that a volunteer wrote. Otherwise its author
 * could stop a project with two changes that no assistant wants to read.
 */
const areApart = (one: Report, two: Report): boolean =>
  one.owner !== two.owner &&
  one.owner !== two.author &&
  two.owner !== one.author &&
  (one.author === null || one.author !== two.author);

export const stopsProject = (reports: Report[]): boolean => {
  const about = reports.filter((report) => report.about_project === 1);
  return about.some((one, index) => about.slice(index + 1).some((two) => areApart(one, two)));
};
