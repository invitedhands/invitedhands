import { type ClaimRequest, type RepoRef, repoKey, type Said, say } from '@invitedhands/protocol';
import { madeIt, mayLookLast, projectOwner, type Seat } from '../assignment.ts';
import { GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import type { Asker, ClaimPlan, DeviceRow, TaskRow } from '../rows.ts';
import { countUpstream } from './caller.ts';
import { type Db, repoRow } from './db.ts';
import { firstWholeDay } from './known.ts';
import { isNamed, isSameAccount } from './named.ts';
import { includes, isOver, type Seats } from './rules.ts';
import { seatsOf } from './seats.ts';
import { tasksOf } from './tasks.ts';

/**
 * People of a project finish the checks that no volunteer took, see `quality.own_checks_after_days`. They can merge
 * anything anyway, so neither chance nor the limits for volunteers matter here. What matters is that the result says so,
 * and that it never makes anybody known.
 */

type Person = Pick<DeviceRow, 'login' | 'owner'>;

export const isDue = (task: Pick<TaskRow, 'own_from' | 'stepped_at'>, now: number): boolean =>
  task.own_from !== null && task.own_from <= now && !isOver(task, now);

const isTrusted = (db: Db, { repo, trusted }: TaskRow, person: Person): boolean =>
  trusted !== null && isNamed(db, repo, JSON.parse(trusted) as string[], person);

/** Whether the policy names this person for the security review. */
const isForSecurity = (db: Db, { repo, security_by }: TaskRow, person: Person): boolean =>
  security_by !== null && isNamed(db, repo, JSON.parse(security_by) as string[], person);

/** The same people as `ownPeople` in the protocol, and with a name of the policy only the account that had it first. */
export const isOfProject = (db: Db, task: TaskRow, person: Person): boolean =>
  ([projectOwner(task.repo), task.asked_by].includes(person.login.toLowerCase()) &&
    isSameAccount(db, task.repo, person, task)) ||
  isTrusted(db, task, person) ||
  isForSecurity(db, task, person);

/**
 * Whom GitHub has to show as somebody with a say before they get something as one of the project. Null for whoever is
 * trusted, because the policy names them. All others have a say only for as long as GitHub shows it.
 */
export function whoAsks(
  db: Db,
  task: TaskRow,
  person: Person,
  now: number,
): (Asker & { repository: RepoRef }) | null {
  return isTrusted(db, task, person) ? null : askAbout(db, task, person, now);
}

/** The same for whoever steps in before the days are over. For the owner the name of the project shows it. */
export const whoStepsIn = (
  db: Db,
  task: TaskRow,
  person: Person,
  now: number,
): (Asker & { repository: RepoRef }) | null =>
  projectOwner(task.repo) === person.login.toLowerCase() && isSameAccount(db, task.repo, person, task)
    ? null
    : askAbout(db, task, person, now);

function askAbout(
  db: Db,
  task: TaskRow,
  { owner, login }: Person,
  now: number,
): Asker & { repository: RepoRef } {
  const row = repoRow(db, task.repo)!;
  countUpstream(db, owner, now, GITHUB_REQUESTS.say);
  return {
    ...{ by: { owner, login }, about: [task.issue], project_id: row.project_id },
    repository: { owner: row.owner, name: row.name },
  };
}

/** Any open seat, also several of one change, and also of one that their own AI wrote. */
export function ownSeat(
  db: Db,
  person: Person,
  { roles, profiles }: Pick<ClaimRequest, 'roles' | 'profiles'>,
  task: TaskRow,
  seats: Seats | undefined,
  now: number,
): Seat | null {
  if (!seats || !isDue(task, now) || !isOfProject(db, task, person)) return null;
  const free = seats.free.find(({ role }) => {
    if (!roles.includes(role)) return false;
    if (role === 'test_run') return includes(profiles, task.profile);
    if (role === 'final') return isTrusted(db, task, person) && mayLookLast(task, person, seats.looked);
    if (role === 'security' && seats.secured && !isForSecurity(db, task, person)) return false;
    // Whoever wrote the change never decides about an objection to it.
    return !(seats.disputed.includes(role) && madeIt(task, person));
  });
  return free ?? null;
}

export function planOwn(
  db: Db,
  device: DeviceRow,
  request: ClaimRequest,
  finish: NonNullable<ClaimRequest['finish']>,
  now: number,
): ClaimPlan {
  const tasks = [...new Set(request.repositories.map(repoKey))]
    .flatMap((repo) => tasksOf(db, repo, now))
    .filter(({ type, issue }) => type !== 'plan' && (finish.issue ?? issue) === issue)
    .sort((a, b) => a.created_at - b.created_at);
  const seats = seatsOf(db, tasks, now);
  for (const task of tasks) {
    const seat = ownSeat(db, device, request, task, seats.get(task.id), now);
    if (!seat) continue;
    const asks = isForSecurity(db, task, device) ? null : whoAsks(db, task, device, now);
    return {
      ...{ kind: 'review', task_id: task.id, ...seat, assigned: 'own', asks },
      facts_stale: now - task.checked_at > LIMITS.reviewFactsMs,
    };
  }
  const waiting = tasks.filter(({ id }) => (seats.get(id)?.free.length ?? 0) > 0);
  const reason = whyNothing(db, device, waiting, seats, now);
  return { kind: 'none', reasons: [reason], retry_after_s: LIMITS.retryAfterS, stale: false };
}

function whyNothing(
  db: Db,
  person: Person,
  waiting: TaskRow[],
  seats: ReadonlyMap<string, Seats>,
  now: number,
): Said {
  if (waiting.length === 0) return say('nothing_waiting');
  const theirs = waiting.filter((task) => {
    const { free, secured } = seats.get(task.id)!;
    const onlySecurity = secured && free.every(({ role }) => role === 'security');
    return onlySecurity ? isForSecurity(db, task, person) : isOfProject(db, task, person);
  });
  if (theirs.length === 0) return say('own_checks_not_yours');
  const days = theirs.flatMap(({ own_from }) => own_from ?? []);
  if (days.length === 0) return say('own_checks_never');
  const first = Math.min(...days);
  return first > now ? say('own_checks_later', { day: firstWholeDay(first) }) : say('nothing_waiting');
}
