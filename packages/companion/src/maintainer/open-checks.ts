import { PRODUCT, type RepoEntry, type RepoRef, type ResultList } from '@invitedhands/protocol';
import { dayInWords } from '../terminal.ts';

/**
 * What nobody has checked yet in the changes of one project. Volunteers come first. After some days, which the policy
 * says, the people of the project can do it with their own AI.
 */

/** One change. `title` is from GitHub, so a stranger may have written it. */
export type OpenChecks = NonNullable<ResultList['open_checks']>[number];
export type Check = OpenChecks['missing'][number];

/** Where only the final check is missing, nobody waits for volunteers. The list says that in its own place. */
export const openChecksOf = (answer: ResultList): OpenChecks[] =>
  (answer.open_checks ?? []).filter(({ missing }) => missing.some((check) => check !== 'final'));

/** In the public list: how many changes of a project its own people can finish now. */
export const checksDue = ({ own_checks_due: due = 0 }: RepoEntry): number => due;

export const isDue = ({ yours_from: from }: Pick<OpenChecks, 'yours_from'>, now: number): boolean =>
  from !== null && now >= from;

/** A change that is there already, so "nobody can start on it" would be wrong. These tables also stand on the page of the board. */
export const STARTED: Record<OpenChecks['kind'], string> = {
  issue: 'a change for this issue',
  pull_request: 'a pull request that you asked to have checked',
};
export const MISSING: Record<Check, string> = {
  correctness: 'a look for mistakes',
  security: 'a look for security holes',
  test_run: 'a run of the tests',
  final: 'the final check',
};

/** When only people do the security review whom the policy names for it. */
export const NAMED = 'by somebody you named for it';
/** Volunteers run the tests first. */
export const waitsForNamed = ({ named, missing }: Pick<OpenChecks, 'named' | 'missing'>): boolean =>
  named === true && !missing.includes('test_run');

export function missingText({ missing, named }: Pick<OpenChecks, 'missing' | 'named'>): string {
  const all = missing.map((check) =>
    check === 'security' && named ? `${MISSING.security} ${NAMED}` : MISSING[check],
  );
  const last = all.pop() ?? '';
  return all.length === 0 ? last : `${all.join(', ')} and ${last}`;
}

/** When it can be done, in one or two sentences. Never that nobody came: somebody may have come and given it back. */
export function whenYours(
  one: Pick<OpenChecks, 'since' | 'yours_from' | 'missing' | 'named'>,
  now: number,
): string {
  const { since, yours_from: from } = one;
  if (isDue(one, now)) return `It has been open since ${dayInWords(since)}.`;
  const waits = `It has waited since ${dayInWords(since)}.`;
  // Whoever is named need not wait for that day.
  if (waitsForNamed(one)) return waits;
  if (from === null) return `${waits} Your policy leaves this to volunteers, however long it takes.`;
  const day = dayInWords(from) === dayInWords(now) ? 'Later today' : `From ${dayInWords(from)} on`;
  return `${waits} ${day}, your own AI can do it.`;
}

/** Said only when nothing else is missing and it waits for long, or it would stand under every new change. */
export const ONLY_TESTS =
  'Few volunteers can run your tests. With `quality.require_independent_test_run: false` in your policy they are left to your own project.';
const LONG = 2 * 24 * 60 * 60 * 1000;
const onlyTests = ({ missing, since }: OpenChecks, now: number): boolean =>
  now - since >= LONG &&
  missing.includes('test_run') &&
  missing.every((check) => check === 'test_run' || check === 'final');

export const aboutChecks = (one: OpenChecks, now: number): string =>
  `${STARTED[one.kind]}. Still missing: ${missingText(one)}. ${whenYours(one, now)}${onlyTests(one, now) ? ` ${ONLY_TESTS}` : ''}`;

export const FINISH =
  'One yes, and your own AI does what is missing, one check after the other. None of it counts against your weekly limit. Type this in a terminal, or ask your assistant for it:';
export const finishCommand = (repository: string, number: number): string =>
  `${PRODUCT.bin} finish ${repository} ${number}`;

export const linkOf = (repo: RepoRef, { kind, number }: Pick<OpenChecks, 'kind' | 'number'>): string =>
  `https://github.com/${repo.owner}/${repo.name}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`;
