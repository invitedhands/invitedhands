import { type ClaimRequest, type ReviewRole, repoKey } from '@invitedhands/protocol';
import { asksForTests, shuffled } from '../assignment.ts';
import { DAY, HOUR, LIMITS } from '../limits.ts';
import { fullHour } from '../results.ts';
import type { Assigned, DeviceRow, DrawnRow, ParticipationRow, TaskRow } from '../rows.ts';
import { randomPlace } from '../sample.ts';
import { type Db, insert, update } from './db.ts';
import { isKnown } from './known.ts';
import {
  declinedToday,
  hasWaited,
  idsOf,
  type ReviewOption,
  type ReviewRequest,
  type Seats,
} from './rules.ts';
import { type Asking, isOnlyForNamed, reviewOptions, seatsOf } from './seats.ts';
import { historyOf } from './tasks.ts';

/**
 * Reviewers are drawn by lot, or friends could approve each other's changes. For each free seat one person is drawn
 * among all who asked in the last day and could have it, also when their computer is off now. The review waits for them.
 * After some hours one more person is drawn, and then whoever of them comes first gets it. So nobody gains anything by
 * asking more often, at night, in the first second or with more computers.
 */

/** Goes from one owner to the next, so it does not read the other projects of the same owner. */
export function isDrawn(db: Db): boolean {
  let after = '';
  for (let owners = 0; owners < LIMITS.ownersForChance; owners++) {
    const next = db.one<{ key: string }>(
      `SELECT key FROM repositories WHERE key >= ? AND blocked = 0
         AND (accepting = 1 OR json_extract(summary, '$.checks') IS NOT NULL) ORDER BY key LIMIT 1`,
      after,
    );
    if (!next) return false;
    // "0" follows "/", so this is behind every project of that owner.
    after = `${next.key.slice(0, next.key.indexOf('/'))}0`;
  }
  return true;
}

/**
 * From now on this person takes part in every draw for a day. What they ask for last counts. But a program asks for the
 * person's own projects first and then for all others, so a narrower question does not replace a wider one. Says whether
 * this is new: they did not ask in the last day, or for something else.
 */
export function takePart(db: Db, { owner }: DeviceRow, request: ClaimRequest, now: number): boolean {
  // Nobody is drawn for the last look, and `named` asks only for what is open to a few people.
  const roles = request.roles.filter((role) => role !== 'implementer' && role !== 'final');
  if (roles.length === 0 || request.named) return false;
  const { profiles, provider, repositories } = request;
  const wanted = JSON.stringify({ roles, profiles, provider, repositories });
  const before = db.one<{ at: number; request: string }>(
    'SELECT at, request FROM asked WHERE owner = ? AND at >= ?',
    owner,
    fullHour(now) - DAY,
  );
  if (before && isNarrower(JSON.parse(wanted), JSON.parse(before.request))) return false;
  const isNew = before?.request !== wanted;
  if (!isNew && now - before.at < LIMITS.askedAgainMs) return false;
  const known = isKnown(db, owner) ? 1 : 0;
  insert(
    db,
    'asked',
    { owner, at: fullHour(now), known, spot: randomPlace(), request: wanted },
    update('owner', 'at', 'known', 'spot', 'request'),
  );
  return isNew;
}

function isNarrower(one: ReviewRequest, other: ReviewRequest): boolean {
  const [mine, theirs] = [one.repositories.map(repoKey), other.repositories.map(repoKey)];
  // An empty list means every project.
  const everywhere = theirs.length === 0 && mine.length > 0;
  const less =
    one.roles.length < other.roles.length ||
    one.profiles.length < other.profiles.length ||
    mine.length < theirs.length;
  return (
    (everywhere || less) &&
    one.roles.every((role) => other.roles.includes(role)) &&
    one.profiles.every((profile) => other.profiles.includes(profile)) &&
    (theirs.length === 0 || (mine.length > 0 && mine.every((key) => theirs.includes(key))))
  );
}

/**
 * Draws for changes in the projects that somebody names, and for those that wait for it the longest. Each request does a
 * few of them. It changes nothing for whoever asks: the draw is among everybody. `arrived`: whoever was not there before,
 * and some changes. Perhaps one that nobody could have can go on now.
 */
export function drawDue(
  db: Db,
  keys: readonly string[],
  arrived: { person: Asking; tasks: TaskRow[] } | null,
  now: number,
): void {
  const waits = `open = 1 AND state = 'independent_review' AND evaluate = 0 AND draw_at <= ?`;
  const there = db.all<TaskRow>(
    `SELECT * FROM tasks INDEXED BY tasks_open
     WHERE repo IN (SELECT value FROM json_each(?)) AND ${waits} LIMIT ?`,
    idsOf([...keys]),
    now,
    LIMITS.drawsPerClaim,
  );
  const oldest = db.all<TaskRow>(
    `SELECT * FROM tasks INDEXED BY tasks_draw WHERE ${waits} ORDER BY draw_at LIMIT ?`,
    now,
    LIMITS.drawsPerClaim,
  );
  const theirs = arrived ? whereNobodyIsDrawn(db, arrived, now) : [];
  const due = [...new Map([...there, ...oldest, ...theirs].map((task) => [task.id, task])).values()];
  if (due.length === 0) return;
  const people = whoAsked(db, now);
  const seats = seatsOf(db, due, now);
  for (const task of due) drawFor(db, task, seats, people, now);
}

/** Changes with a seat that this person can have, and for which nobody is drawn. */
function whereNobodyIsDrawn(
  db: Db,
  { person, tasks }: { person: Asking; tasks: TaskRow[] },
  now: number,
): TaskRow[] {
  const options = reviewOptions(db, person, { tasks, seats: seatsOf(db, tasks, now) }, now);
  const drawn = db.all<DrawnRow>(
    'SELECT * FROM drawn WHERE task_id IN (SELECT value FROM json_each(?))',
    idsOf(options.map(({ task }) => task.id)),
  );
  return options
    .filter(
      ({ named, steps_in, task, seat }) =>
        !named && !steps_in && !drawn.some((row) => row.task_id === task.id && row.seat === seat),
    )
    .slice(0, LIMITS.drawsPerClaim)
    .map(({ task }) => task);
}

function drawFor(
  db: Db,
  task: TaskRow,
  seats: Map<string, Seats>,
  people: readonly Asking[],
  now: number,
): void {
  const found = seats.get(task.id)!;
  // Few people can look for safety, so nobody of them is drawn for something else first.
  const free = found.free
    .filter(({ role }) => !isOnlyForNamed(role, found))
    .sort((a, b) => Number(b.role === 'security') - Number(a.role === 'security'));
  const drawn = withoutThoseWhoCannot(db, task, seats, people, now);
  const later = lookAgainAt(task, now);
  let again = now + LIMITS.drawEveryMs;
  for (const { seat, role } of free) {
    const before = drawn.filter((row) => row.seat === seat);
    const last = Math.max(0, ...before.map(({ at }) => at));
    if (last + LIMITS.drawEveryMs > now) {
      again = Math.min(again, last + LIMITS.drawEveryMs);
      continue;
    }
    // Everybody has one seat in a change, so nobody is drawn for a second one.
    const others = shuffled(people).filter(({ owner }) => drawn.every((row) => row.owner !== owner));
    const able = firstAble(db, task, seat, seats, others, now);
    const how = before.length + able.length >= LIMITS.peopleForChance ? 'chance' : 'chosen';
    const chosen = found.chosen + drawn.filter((row) => row.seat !== seat && row.how === 'chosen').length;
    if (how === 'chosen' && !mayBeChosen(task, role, chosen, now)) again = Math.min(again, later);
    else if (able.length > 0) {
      const row: DrawnRow = { task_id: task.id, seat, owner: able[0]!.owner, at: now, how };
      insert(db, 'drawn', row);
      drawn.push(row);
    } else if (before.length === 0) again = Math.min(again, later);
  }
  db.sql.exec('UPDATE tasks SET draw_at = ? WHERE id = ?', again, task.id);
}

/**
 * When to look for people again after there were too few. Rarely, because each look writes something. Whoever arrives in
 * the meantime does not wait for it, see `whereNobodyIsDrawn`.
 */
function lookAgainAt(task: TaskRow, now: number): number {
  const waits = Math.min(Math.max((now - task.seats_since) / 4, HOUR), LIMITS.drawEveryMs);
  const opens = task.seats_since + LIMITS.seatWaitMs;
  return Math.round(opens > now ? Math.min(now + waits, opens) : now + waits);
}

/**
 * With so few people that nobody has to be lucky, friends of the author could have every seat in a minute. So one of them
 * gets one at once, and the others wait for more people, two days at most. Without a seat for the tests all wait, because
 * a single friend by chance would be enough then. `chosen`: so many are there already.
 */
function mayBeChosen(task: TaskRow, role: ReviewRole, chosen: number, now: number): boolean {
  if (hasWaited(task, now)) return true;
  if (task.reviews === 1 && role !== 'test_run') return false;
  return asksForTests(task.profile) && chosen === 0;
}

/**
 * Who was drawn for this change. Somebody who gave back too many reviews since then, or asks for other work now, cannot
 * have it any more, so nobody waits for them.
 */
function withoutThoseWhoCannot(
  db: Db,
  task: TaskRow,
  seats: Map<string, Seats>,
  people: readonly Asking[],
  now: number,
): DrawnRow[] {
  const rows = db.all<DrawnRow>('SELECT * FROM drawn WHERE task_id = ?', task.id);
  return rows.filter(({ owner, seat }) => {
    const person = people.find((one) => one.owner === owner);
    if (!person || canHave(db, task, seat, seats, person, now)) return true;
    db.sql.exec('DELETE FROM drawn WHERE task_id = ? AND owner = ?', task.id, owner);
    return false;
  });
}

function canHave(
  db: Db,
  task: TaskRow,
  seat: number,
  seats: Map<string, Seats>,
  person: Asking,
  now: number,
): boolean {
  const { repositories } = person.request;
  if (declinedToday(person.history, now) >= LIMITS.declinesPerDay) return false;
  if (repositories.length > 0 && !repositories.some((ref) => repoKey(ref) === task.repo)) return false;
  const options = reviewOptions(db, person, { tasks: [task], seats }, now);
  return options.some((option) => option.seat === seat && !option.named && !option.steps_in);
}

/** Enough of them to say whether chance decided. The first one gets it. */
function firstAble(
  db: Db,
  task: TaskRow,
  seat: number,
  seats: Map<string, Seats>,
  people: readonly Asking[],
  now: number,
): Asking[] {
  const able: Asking[] = [];
  for (const person of people) {
    if (canHave(db, task, seat, seats, person, now)) able.push(person);
    if (able.length === LIMITS.peopleForChance) break;
  }
  return able;
}

/**
 * Of those who are new only a few for those we know. Otherwise somebody with a thousand new accounts would be drawn
 * every time for what new people may do.
 */
function whoAsked(db: Db, now: number): Asking[] {
  const [known, others] = [fromRandomPlace(db, 1, now), fromRandomPlace(db, 0, now)];
  const few = Math.max(Math.ceil(known.length / LIMITS.knownForOneNew), LIMITS.peopleForChance);
  const people = [...known, ...others.slice(0, few)];
  return people.map(({ owner, login, request }) => {
    let history: ParticipationRow[] | null = null;
    return {
      ...{ owner, login, request: JSON.parse(request) as ReviewRequest },
      // Most of them are never looked at.
      get history() {
        history ??= historyOf(db, owner);
        return history;
      },
    };
  });
}

/**
 * Those that follow a random place, as if places were a circle. Everybody who goes on asking gets a new place now and
 * then.
 */
function fromRandomPlace(
  db: Db,
  known: 0 | 1,
  now: number,
): { owner: string; login: string; request: string }[] {
  const from = randomPlace();
  return (['>=', '<'] as const)
    .flatMap((side) =>
      db.all<{ owner: string; login: string; request: string }>(
        `SELECT owner, request, (SELECT login FROM devices d WHERE d.owner = asked.owner LIMIT 1) AS login
         FROM asked INDEXED BY asked_spot WHERE known = ? AND spot ${side} ? AND at >= ? ORDER BY spot LIMIT ?`,
        known,
        from,
        fullHour(now) - DAY,
        LIMITS.peopleToDraw,
      ),
    )
    .filter(({ login }) => login !== null)
    .slice(0, LIMITS.peopleToDraw);
}

/** What was drawn for this person and waits for them, the oldest first. */
export const drawnFor = (db: Db, owner: string): DrawnRow[] =>
  db.all<DrawnRow>('SELECT * FROM drawn WHERE owner = ? ORDER BY at LIMIT ?', owner, LIMITS.reviewsPerPage);

/**
 * How this person comes to this review, or null when they cannot have it. `rows`: null where nobody is drawn.
 *
 * There nobody reviews the same author again for 30 days, unless nobody else comes for two days. In a draw this would
 * help the wrong ones: whoever writes many good changes would use up everybody who is honest, while their own other
 * accounts give each review back. The person hears nothing about it, because a reason would tell whose change it is.
 */
export function assignedTo(
  { named, steps_in, again, task, seat }: ReviewOption,
  rows: readonly DrawnRow[] | null,
  now: number,
): Assigned | null {
  if (named) return 'named';
  if (steps_in) return 'steps_in';
  if (rows) return rows.find((row) => row.task_id === task.id && row.seat === seat)?.how ?? null;
  if (!again) return 'few';
  return hasWaited(task, now) ? 'again' : null;
}

/** They have the review now, so nothing of this change waits for them any more. */
export const isTaken = (db: Db, task: string, owner: string): void =>
  void db.sql.exec('DELETE FROM drawn WHERE task_id = ? AND owner = ?', task, owner);

export function forgetDraws(db: Db, owner: string): void {
  // Somebody else is drawn at once.
  db.sql.exec('UPDATE tasks SET draw_at = 0 WHERE id IN (SELECT task_id FROM drawn WHERE owner = ?)', owner);
  db.sql.exec('DELETE FROM asked WHERE owner = ?', owner);
  db.sql.exec('DELETE FROM drawn WHERE owner = ?', owner);
}
