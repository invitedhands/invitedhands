import {
  ACTIVE_STATES,
  type AccountProof,
  ApiError,
  type ClaimRequest,
  endsInReport,
  type Role,
  type Said,
  say,
  type TestProfile,
} from '@invitedhands/protocol';
import { askerOf, asksForTests, type Seat } from '../assignment.ts';
import { DAY, GITHUB_REQUESTS, LIMITS, MINUTE } from '../limits.ts';
import { RANKS, type ResultEntry } from '../results.ts';
import {
  type Assigned,
  accountOf,
  type DeviceRow,
  type ImplementationOption,
  type IssueRow,
  type ParticipationRow,
  type PullOption,
  type RepoRow,
  type ReportRow,
  type StandingPull,
  type StoredRefusal,
  type TaskRow,
  writersOf,
} from '../rows.ts';
import type { Pool } from '../sample.ts';

/** Small rules about single rows that several topics share. */

/** The seats of one version, and what the people on them mean for the others. */
export interface Seats {
  free: Seat[];
  /** All without a review that counts, also those that wait for the tests. In the order in which they can be done. */
  open: Seat[];
  /** Somebody works on one of them right now. */
  busy: boolean;
  /** So many people have a seat for which chance did not decide. */
  chosen: number;
  /** Whose AI the people use who review it or have done so, as they said. */
  providers: string[];
  /** The people who had the last look, or have it now, or did another review because nobody else came. */
  looked: string[];
  /** Reviews in which somebody new objected. Whoever looks again decides whether that counts. */
  disputed: Role[];
  /** Finished reviews of this version by people who are not of the project. */
  reviewed: Role[];
  /** Everything but the last look is done. */
  last: boolean;
  /** Somebody new takes part already, see `LIMITS.newPeople`. */
  newcomer: boolean;
  /** The security review is only for people whom the maintainer named for it. */
  secured: boolean;
}

export type ReviewRequest = Pick<ClaimRequest, 'roles' | 'profiles' | 'provider' | 'repositories' | 'named'>;

export interface ReviewOption extends Seat {
  task: TaskRow;
  /** This person reviewed the same author lately. They only get it because nobody else came. */
  again: boolean;
  /** Nobody else can have it but the few whom the maintainer named for it. */
  only: boolean;
  /** The maintainer named this person for it, so that it says nothing about chance or friends. */
  named: boolean;
  /** The other review comes from the AI of another company, so the two do not overlook the same things. */
  mixes: boolean;
  /** Somebody of the project does what nobody else came for, see `stepsIn`. */
  steps_in: boolean;
}

export interface Reviews {
  /** Those that this person may have now. */
  offered: OfferedReview[];
  seats: Map<string, Seats>;
  /** Reviewers are drawn here, see `draw.ts`. */
  by_lot: boolean;
}

export interface OfferedReview extends ReviewOption {
  how: Assigned;
  pool: 'settled' | 'new';
}

/** Where to look for new work. Without `keys` anywhere, and then in this pool. */
export interface Search {
  keys: string[];
  pool: Pool;
  person: Pick<DeviceRow, 'login' | 'owner'>;
  /** People whose projects this person had enough of today, see `LIMITS.givenBackThere`. */
  enough: ReadonlySet<string>;
  /** This person is not new here. */
  known: boolean;
  now: number;
}

/** What anybody could start in one project right now. */
export interface Offer {
  issues: ImplementationOption[];
  pulls: PullOption[];
  /** Issues that wait for a suggestion how to split them. */
  plans: ImplementationOption[];
  /** Nothing new starts although an issue waits. */
  full: boolean;
}

export const TAKEN = say('issue_taken');

/** A result that does not count any more. `why`: in our own words, for whoever asks by hand. */
export interface Gone {
  withdrawn: Said;
  why: string;
}

export const TRIED = JSON.stringify({ reason: say('tried'), again_at: null } satisfies StoredRefusal);

export const WEEK = 7 * DAY;

export type Kind = 'change' | 'pull_request' | 'plan';

export const token = (prefix: string): string => {
  let hex = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) hex += byte.toString(16).padStart(2, '0');
  return `${prefix}_${hex}`;
};

/** Where anybody can read at GitHub that this account named this key. */
export function proofOf(row: DeviceRow): AccountProof | null {
  const account = accountOf(row);
  const { gist, gist_version: version } = row;
  return account === null || gist === null || version === null ? null : { account, gist, version };
}

/** For `IN (SELECT value FROM json_each(?))`, which allows any number of values. */
export const idsOf = (ids: string[]): string => JSON.stringify(ids);

/**
 * The policy asks for a check of each pull request once, for the commit it has when the check starts. After another push
 * only the label asks again. One that could not be checked gets another chance with new commits.
 */
export function wantsStanding(pull: StandingPull, known: IssueRow | undefined, now: number): boolean {
  if (pull.created_at <= now - LIMITS.standingAgeMs) return false;
  if (!known) return true;
  const same = known.head_commit === pull.head_commit;
  return known.approval === '' ? !same : known.approval === 'policy' && known.spent === 0 && same;
}

/** Somebody began to read this issue and never finished. A note of the last minute can belong to a reader at work. */
export const isReading = (until: number, now: number): boolean => until > now + LIMITS.pullAgainMs - MINUTE;

export const isAside = (row: IssueRow | null | undefined, now: number): boolean =>
  !!row && row.look_at > now && !isReading(row.look_at, now);

export const askerOfProject = ({ key, asked_by }: Pick<RepoRow, 'key' | 'asked_by'>): string =>
  askerOf({ repo: key, asked_by });

/** Results that the maintainer has to decide on: pull requests, those that may be opened now, and those still to come. */
export const waitingForMaintainer = (tasks: TaskRow[]): TaskRow[] =>
  tasks.filter((task) => ['submitted', 'release_authorized', 'qualified'].includes(task.state));

/** The check of a pull request that somebody else made. */
export const checked = (row: ReportRow): ResultEntry => {
  const { rank, decided_at, pull, title, head_commit, reason, tests_run } = row;
  return {
    kind: 'check',
    rank,
    at: decided_at,
    number: pull,
    title,
    head_commit,
    reason,
    candidate: null,
    notes: JSON.parse(row.notes),
    tests_run: tests_run === null || rank === RANKS.outdated ? null : tests_run === 1,
  };
};

/** Changes, checks of existing pull requests and plans have a limit each. */
export function active(tasks: TaskRow[], kind: Kind): number {
  return tasks.filter(
    ({ type, state }) =>
      (kind === 'change' ? !endsInReport(type) : type === kind) && ACTIVE_STATES.has(state),
  ).length;
}

export const notAccepted = ({ stopped_at }: RepoRow): ApiError =>
  new ApiError('forbidden', say(stopped_at === null ? 'project_not_accepted' : 'project_paused'));

/** Whoever made the change, also when it is a pull request from outside. */
export const authorOf = (task: TaskRow): string | null => task.implementer_owner ?? task.author_owner;

/** Everybody who wrote a version of it. */
export const authorsOf = (task: TaskRow): ReadonlySet<string> =>
  new Set([...writersOf(task).map(({ owner }) => owner), authorOf(task) ?? ''].filter(Boolean));

export function hasWaited(task: TaskRow, now: number): boolean {
  return now - task.seats_since >= LIMITS.seatWaitMs;
}

export const providerOf = ({ provider }: Pick<ClaimRequest, 'provider'>): string | null =>
  provider?.trim().toLowerCase() || null;

/** Somebody new gave it up a short time ago. Then it goes to people we know, or one after the other could hold it up. */
export const isForOthers = ({ dropped_at = 0 }: { dropped_at?: number }, now: number): boolean =>
  dropped_at > now - LIMITS.seatWaitMs;

/** A first attempt that was given up. Its issue is free for somebody else. */
export const isAbandoned = (task: TaskRow): boolean => task.state === 'eligible';

/** Whether the time for this work has passed. It can still be open, while its pull request can be on its way. */
export const isOver = ({ stepped_at }: Pick<TaskRow, 'stepped_at'>, now: number): boolean =>
  now >= stepped_at + LIMITS.taskLifetimeMs;

/** What it costs to see whether this work is still wanted. */
export const requestsFor = (task: TaskRow): number =>
  task.type === 'pull_request' ? GITHUB_REQUESTS.pull_request : GITHUB_REQUESTS.issue;

/**
 * Two failed attempts retire an issue, so they have to come from two different accounts. Whoever handed in a version did
 * not fail: when the work ended for another reason, they may take part in the next attempt. Neither did whoever lost the
 * job because the work was stopped. Leaving in the middle of it counts as giving it up.
 */
export function triedBefore(
  history: ParticipationRow[],
  repo: string,
  issue: number,
  epoch: number,
): boolean {
  return history.some(
    (row) =>
      row.role === 'implementer' &&
      row.repo === repo &&
      row.issue === issue &&
      row.epoch === epoch &&
      (row.outcome === null ? row.ended_at === null : row.outcome !== 'stopped'),
  );
}

export const includes = (profiles: readonly TestProfile[], needed: TestProfile | null): boolean =>
  needed !== null && profiles.includes(needed);

/** Whoever reads changes can do so in any project: null. Whoever only repeats tests needs the right test profile. */
export const onlyTests = ({
  roles,
  profiles,
}: Pick<ClaimRequest, 'roles' | 'profiles'>): TestProfile[] | null =>
  roles.some((role) => role !== 'implementer' && role !== 'test_run') ? null : profiles.filter(asksForTests);

/** How many reviews this person gave back in the last 24 hours. */
export const declinedToday = (history: ParticipationRow[], now: number): number =>
  history.filter(
    (row) =>
      row.role !== 'implementer' &&
      (row.outcome === 'declined' || row.outcome === 'expired') &&
      row.ended_at! > now - DAY,
  ).length;
