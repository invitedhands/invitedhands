import type { Predicate } from './attestation.ts';
import { ownChecksAfter, type Policy, securityReviewers } from './policy.ts';
import type { GateCheck } from './static-checks.ts';
import type { TaskEnvelope } from './task.ts';
import { andList } from './text.ts';

/**
 * When no volunteer comes, people of the project may finish the checks themselves. That is their right, since they can
 * merge anything anyway. So this is less about stopping them than about never letting it look like the work of strangers.
 */

/** In small letters, also when the project leaves the checks to volunteers (`never`) or omits `own_checks`. */
export const ownPeople = ({
  policy,
  own_checks,
}: Pick<TaskEnvelope, 'policy' | 'own_checks'>): ReadonlySet<string> =>
  new Set(
    [
      ...(own_checks?.people ?? []),
      ...(policy.quality.trusted_reviewers ?? []),
      ...(policy.quality.security_reviewers ?? []),
    ].map((name) => name.toLowerCase()),
  );

/**
 * Which of these reviews the project did itself, and which came from whoever it chose for them. Those do what its rules
 * ask for, and step in for no volunteer.
 */
export function fromProject<T extends { assigned_role: Predicate['role']; by: { owner: string } }>(
  task: Pick<TaskEnvelope, 'policy' | 'own_checks'>,
  reviews: readonly T[],
): { own: T[]; chosen: T[] } {
  const people = ownPeople(task);
  const named = securityReviewers(task.policy);
  const isChosen = ({ assigned_role: role, by }: T): boolean =>
    role === 'final' || (role === 'security' && named !== null && named.has(by.owner.toLowerCase()));
  return {
    own: reviews.filter((one) => !isChosen(one) && people.has(one.by.owner.toLowerCase())),
    chosen: reviews.filter(isChosen),
  };
}

/** One check that somebody of the project made. */
interface OwnCheck {
  role: Predicate['role'];
  owner: string;
  performed_by: Predicate['performed_by'];
}

function whatTheyDid(checks: readonly OwnCheck[]): string {
  const reviews = (['correctness', 'security'] as const).filter((role) =>
    checks.some((one) => one.role === role),
  );
  return andList([
    ...(reviews.length > 0
      ? [`did the ${reviews.join(' and ')} review${reviews.length === 1 ? '' : 's'}`]
      : []),
    ...(checks.some(({ role }) => role === 'test_run') ? ['ran the tests'] : []),
  ]);
}

/**
 * Who did which check. The same words in the evidence, the list of the maintainer and the pull request. It counts the
 * accounts, because three checks by one of them are no three opinions. `show`: how a name is written there.
 */
export function aboutOwnChecks(
  checks: readonly OwnCheck[],
  author: string,
  show = (name: string): string => name,
  /** Who wrote an earlier version of the same change. */
  writers: readonly string[] = [],
): string | null {
  if (checks.length === 0) return null;
  const people = [...Map.groupBy(checks, ({ owner }) => owner.toLowerCase())];
  const each = people.map(([owner, theirs]) => {
    const who = theirs.every(({ performed_by }) => performed_by === 'person') ? '' : 'the AI of ';
    const wrote =
      owner === author.toLowerCase()
        ? ', whose account also made the change,'
        : writers.some((name) => name.toLowerCase() === owner)
          ? ', whose account also wrote an earlier version of the change,'
          : '';
    return `${who}${show(owner)}${wrote} ${whatTheyDid(theirs)}`;
  });
  const accounts = people.length === 1 ? 'one account' : `${people.length} accounts`;
  const one = checks.length === 1;
  return `${accounts} of this project did ${one ? 'one check' : `${checks.length} checks`}, and ${
    one ? 'that is no independent review' : 'none of them is an independent review'
  }: ${each.join('; ')}`;
}

/**
 * When somebody of the project did a review like a volunteer and had the last look as well: probably one AI looked twice,
 * and what it overlooks once it can overlook again. So this says how many others there were. Null when nobody did both.
 * It names the account, because a person can have done one of the two.
 */
export function reviewedAndLast(
  reviewers: readonly (Pick<OwnCheck, 'role' | 'owner' | 'performed_by'> & { own?: true; named?: true })[],
  show = (name: string): string => name,
): string | null {
  const reviews = reviewers.filter(({ role }) => role === 'correctness' || role === 'security');
  const last = new Set(
    reviewers.filter(({ role }) => role === 'final').map(({ owner }) => owner.toLowerCase()),
  );
  const both = reviews.filter(({ own, owner }) => own && last.has(owner.toLowerCase()));
  if (both.length === 0) return null;
  const others = new Set(
    reviews.filter(({ own, named }) => !own && !named).map(({ owner }) => owner.toLowerCase()),
  ).size;
  const did = [...Map.groupBy(both, ({ owner }) => owner.toLowerCase())].map(
    ([owner, theirs]) =>
      `the account ${show(owner)} of this project ${whatTheyDid(theirs)} and the final check`,
  );
  const count =
    others === 0
      ? 'no independent account'
      : others === 1
        ? 'only one independent account'
        : `${others} independent accounts`;
  return `${andList(did)}, so ${count} reviewed this change`;
}

/** How long this version was open for everybody, and how many volunteers took a check of it and did not finish it. */
export interface Waited {
  hours: number;
  came: number;
}
const WAITED = 'waited_for_volunteers';
const WAITED_TEXT =
  /^this version waited (\d{1,3}) hours? for volunteers, and (\d{1,3}) of them took a check and did not finish it$/;

/** Only the board knows this, so it stands in the list `freshness` of the evidence, next to its other words. */
export const waitedNote = ({ hours, came }: Waited): GateCheck => ({
  id: WAITED,
  status: 'note',
  detail: `this version waited ${hours} ${hours === 1 ? 'hour' : 'hours'} for volunteers, and ${came} of them took a check and did not finish it`,
});

function waitedIn(freshness: readonly Pick<GateCheck, 'id' | 'detail'>[]): Waited | null {
  const found = freshness.find(({ id }) => id === WAITED)?.detail.match(WAITED_TEXT);
  return found ? { hours: Number(found[1]), came: Number(found[2]) } : null;
}

/** Without a volunteer who gave a check back, there is nothing in it that a person should look at. */
export const isOnlyWaiting = (check: Pick<GateCheck, 'id' | 'detail'>): boolean =>
  waitedIn([check])?.came === 0;

const daysInWords = (days: number): string => (days === 1 ? 'one day' : `${days} days`);

/**
 * Why somebody of the project did it, in one or two sentences. It never says that nobody came when somebody did: that they
 * all gave it back can be a warning. `others`: volunteers did some of the checks.
 */
export function whyOwnChecks(
  policy: Pick<Policy, 'quality'>,
  freshness: readonly Pick<GateCheck, 'id' | 'detail'>[],
  others: boolean,
  /** All of them got theirs like a volunteer, so nobody had to wait. */
  early = false,
  /** One of them is on a list of the project and stepped in after two days without a draw. */
  stepped_in = false,
): string {
  if (stepped_in) return 'Nobody took this review for two days.';
  if (early)
    return 'Somebody of this project also helps as a volunteer and got a check of it like everybody else.';
  const days = ownChecksAfter(policy) ?? 0;
  const waited = waitedIn(freshness);
  const { hours, came } = waited ?? { hours: 0, came: 0 };
  const gave_back =
    came === 0
      ? ''
      : ` ${came === 1 ? 'One volunteer' : `${came} volunteers`} took a check of it and did not finish it, which can be a warning.`;
  if (days === 0) return `This project does not wait for volunteers.${gave_back}`;
  if (!waited)
    return `This project does the checks itself when they are still open after ${daysInWords(days)}.`;
  const nobody = others ? 'No volunteer did the rest' : 'No volunteer finished a check';
  const missing = came === 0 && !others ? 'No volunteer came' : nobody;
  if (hours >= days * 24) return `${missing} within ${daysInWords(days)}.${gave_back}`;
  const time =
    hours < 48 ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : daysInWords(Math.floor(hours / 24));
  // Somebody may have looked at the version before it, so this is only about the last one.
  return `${missing} for this version, which waited ${time}. The work on it began more than ${daysInWords(days)} ago.${gave_back}`;
}
