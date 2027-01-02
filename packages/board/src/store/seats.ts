import { type Role, repoKey } from '@invitedhands/protocol';
import { freeSeats, mayLookLast, maySecure, maySit, reviewSeats, type Seat } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import type { Assigned, DeviceRow, Familiar, ParticipationRow, TaskRow } from '../rows.ts';
import type { Db } from './db.ts';
import { familiar, isKnown, isTheirs } from './known.ts';
import { isNamed } from './named.ts';
import {
  authorsOf,
  hasWaited,
  idsOf,
  includes,
  isOver,
  providerOf,
  type ReviewOption,
  type ReviewRequest,
  type Seats,
} from './rules.ts';

/** The seats of a change that wait for somebody, and who could have them. Who is drawn for them: see `draw.ts`. */

/** What fills a seat: a review, or with `revision` null somebody who works on one. */
interface Taken {
  task_id: string;
  objects: number;
  seat: number;
  role: Role;
  owner: string;
  revision: number | null;
  assigned: Assigned | null;
  provider: string | null;
  familiar: Familiar;
}

/** The seats of these tasks that wait for a reviewer. One query for all of them, however many there are. */
export function seatsOf(db: Db, tasks: TaskRow[], now: number, withExtras = true): Map<string, Seats> {
  const waiting = tasks.filter(
    (task) => task.open === 1 && task.state === 'independent_review' && task.evaluate === 0,
  );
  const taken = Map.groupBy(
    waiting.length === 0
      ? []
      : db.all<Taken>(
          `SELECT task_id, seat, role, owner, revision, assigned, provider, familiar, objects FROM attestations
             WHERE fills = 1 AND task_id IN (SELECT value FROM json_each(?1))
           UNION ALL SELECT task_id, seat, role, owner, NULL, assigned, provider, familiar, 0 FROM leases
             WHERE expires_at > ?2 AND task_id IN (SELECT value FROM json_each(?1))`,
          idsOf(waiting.map((task) => task.id)),
          now,
        ),
    (row) => row.task_id,
  );
  const rows = new Map(
    waiting.map((task) => {
      // A seat that is only there because of an objection is not for everybody to see. Leave it out where asked.
      const base = withExtras
        ? null
        : new Set(reviewSeats(task.profile, task.reviews).map(({ seat }) => seat));
      return [
        task.id,
        (taken.get(task.id) ?? []).filter(
          (row) => (row.revision ?? task.revision) === task.revision && (base === null || base.has(row.seat)),
        ),
      ];
    }),
  );
  return new Map(
    waiting.map((task) => {
      const taken = rows.get(task.id)!;
      const open = freeSeats(
        withExtras ? task : { ...task, extra_reviews: '[]' },
        new Set(taken.map((row) => row.seat)),
      );
      const finals = open.filter(({ role }) => role === 'final');
      const others = open.filter(({ role }) => role !== 'final');
      const busy = taken.filter(({ revision }) => revision === null).map(({ role }) => role);
      // Another seat can open again later, for example when somebody is blocked. Then the last look waits for it.
      const done = others.length === 0 && busy.every((role) => role === 'final');
      return [
        task.id,
        {
          free: done ? finals : others.filter(({ role }) => task.tests_first === 0 || role === 'test_run'),
          chosen: taken.filter((row) => row.assigned === 'chosen').length,
          providers: taken.flatMap(({ role, provider }) => (role === 'test_run' ? [] : (provider ?? []))),
          open: task.tests_first === 0 ? open : inOrder(open),
          busy: busy.length > 0,
          looked: hadLastLook(taken, task.security_by !== null),
          disputed: [
            ...(JSON.parse(task.left_objections) as Role[]),
            ...taken.flatMap(({ role, familiar, objects }) =>
              objects === 1 && familiar === 'new' ? [role] : [],
            ),
          ],
          // When somebody new objects, a second look decides whether that counts.
          reviewed: taken.flatMap(({ revision, role, familiar, objects }) =>
            revision !== null && familiar !== 'own' && !(familiar === 'new' && objects === 1) ? [role] : [],
          ),
          last: done && finals.length + busy.length > 0,
          newcomer: newPeople(task, taken) >= LIMITS.newPeople.perChange,
          secured: task.security_by !== null,
        },
      ];
    }),
  );
}

/** The same rule as `lookedLast` in the gate. */
function hadLastLook(taken: Taken[], secured: boolean): string[] {
  // Whoever was named for the security review does what the project asked for, and does not step in for a volunteer.
  const both = !secured && taken.some(({ role }) => role === 'correctness');
  return taken
    .filter(
      ({ role, assigned }) =>
        role === 'final' || (assigned === 'own' && (role === 'correctness' || (role === 'security' && both))),
    )
    .map(({ owner }) => owner);
}

/** Whoever runs the tests goes first. */
const inOrder = (open: Seat[]): Seat[] =>
  [true, false].flatMap((tests) => open.filter(({ role }) => (role === 'test_run') === tests));

/** Whoever is new and gave a review back counts as well: otherwise one after the other could hold it up. */
const newPeople = (task: TaskRow, taken: Pick<Taken, 'owner' | 'familiar'>[]): number =>
  (task.author_is === 'new' ? 1 : 0) +
  task.newcomer_left +
  new Set(taken.filter((row) => row.familiar === 'new').map(({ owner }) => owner)).size;

/** Whoever is new never looks for safety, and only one of them works on a change. */
const mayBeNew = (role: Role, newcomer: boolean): boolean => role !== 'security' && !newcomer;

/**
 * Changes for which only somebody known can do something now, and since when the first of them waits. Reads all of
 * them, for one person.
 */
export function waitForKnown(db: Db, now: number): { count: number; since: number | null } {
  const waiting = db
    .all<TaskRow>(
      `SELECT * FROM tasks INDEXED BY tasks_review WHERE open = 1 AND state = 'independent_review' AND evaluate = 0`,
    )
    .filter((task) => !isOver(task, now));
  const seats = seatsOf(db, waiting, now);
  const stuck = waiting.filter((task) => isForKnown(seats.get(task.id)));
  const since = stuck.map((task) => task.seats_since);
  return { count: stuck.length, since: since.length > 0 ? Math.min(...since) : null };
}

/** Nobody but the people whom the maintainer named for it can take this seat. */
export const isOnlyForNamed = (role: Role, { secured }: Pick<Seats, 'secured'>): boolean =>
  role === 'final' || (role === 'security' && secured);

/** Seats are free for volunteers, and none of them is for somebody new. */
export function isForKnown(seats: Seats | undefined): boolean {
  const free = seats?.free.filter(({ role }) => !isOnlyForNamed(role, seats)) ?? [];
  return free.length > 0 && free.every(({ role }) => !mayBeNew(role, seats!.newcomer));
}

const OTHER: Partial<Record<Role, Role>> = { correctness: 'security', security: 'correctness' };

/**
 * Whoever owns the project or asked for this can do the one review that only somebody known can do, when nobody came for
 * two days, also when they have the last look later. Their AI looks twice then, so somebody who is not of the project has
 * to have finished the other review. Not where the project leaves all checks to volunteers. The gate has the same rule,
 * without the two days.
 */
function stepsIn(
  db: Db,
  task: TaskRow,
  role: Role,
  seats: Seats | undefined,
  person: Pick<DeviceRow, 'login' | 'owner'>,
  now: number,
): boolean {
  const other = OTHER[role];
  if (!seats || !other || task.own_from === null) return false;
  if (!hasWaited(task, now) || mayBeNew(role, seats.newcomer)) return false;
  // Whether an objection counts is no question for one review among others.
  if (!seats.reviewed.includes(other) || seats.disputed.includes(role)) return false;
  return isTheirs(db, { key: task.repo, asked_by: task.asked_by }, person);
}

/** Somebody who asks for a review, now or in the last day, and what they had before. */
export interface Asking extends Pick<DeviceRow, 'owner' | 'login'> {
  request: ReviewRequest;
  history: ParticipationRow[];
}

/** The seats on these changes that this person can have. */
export function reviewOptions(
  db: Db,
  person: Asking,
  { tasks, seats }: { tasks: TaskRow[]; seats: Map<string, Seats> },
  now: number,
): ReviewOption[] {
  const { request, history } = person;
  // A given back review says nothing about the author. The same change may need this person again.
  const reviewed = history.filter(
    (row) => row.author !== null && row.outcome === null && row.granted_at > now - LIMITS.sameAuthorMs,
  );
  const wanted = new Set(request.repositories.map(repoKey));
  const known = isKnown(db, person.owner);
  return tasks.flatMap((task) => {
    const { free: open = [], looked = [], providers = [], newcomer = true } = seats.get(task.id) ?? {};
    // Anybody can write a name into their policy. So nobody gets work for that reason alone: they have to name the
    // project, too. Otherwise somebody could aim made-up projects at one person.
    const invited = task.invited !== null;
    if (invited && !(isOn(db, task.repo, task.invited, person) && wanted.has(task.repo))) return [];
    if (task.by_licence === 1 && !wanted.has(task.repo)) return [];
    const trusted = isOn(db, task.repo, task.trusted, person);
    const secures = isOn(db, task.repo, task.security_by, person);
    const secured = task.security_by !== null;
    const listed = trusted || secures;
    const isNew = familiar(db, task, person, known) === 'new';
    const free = open.filter(({ role }) => {
      if (!request.roles.includes(role) || (request.named && !isOnlyForNamed(role, { secured })))
        return false;
      if (role === 'final') return trusted && wanted.has(task.repo) && mayLookLast(task, person, looked);
      if (role === 'security' && secured)
        return secures && wanted.has(task.repo) && maySecure(task, person, history);
      // They are few, so they stay free for what only they can do.
      if (
        listed
          ? !stepsIn(db, task, role, seats.get(task.id), person, now)
          : isNew && !mayBeNew(role, newcomer)
      )
        return false;
      if (role === 'test_run' && !includes(request.profiles, task.profile)) return false;
      return maySit(task, role, person, history);
    });
    if (free.length === 0 || isOver(task, now)) return [];
    const authors = authorsOf(task);
    // Whoever reviewed an earlier version of this change may well look at this one.
    const again =
      reviewed.some((row) => authors.has(row.author!) && row.task_id !== task.id) &&
      !history.some((row) => row.task_id === task.id && row.author !== null && row.outcome === null);
    const mine = providerOf(request);
    const mixes = !listed && mine !== null && providers.length > 0 && !providers.includes(mine);
    return free.map((seat) => {
      const only = isOnlyForNamed(seat.role, { secured });
      return { task, ...seat, again, mixes, only, named: only || invited, steps_in: listed && !only };
    });
  });
}

/** Whether this person is on one of the lists in the policy, see `isNamed`. */
const isOn = (
  db: Db,
  repo: string,
  list: string | null,
  person: Pick<DeviceRow, 'owner' | 'login'>,
): boolean => list !== null && isNamed(db, repo, JSON.parse(list) as string[], person);
