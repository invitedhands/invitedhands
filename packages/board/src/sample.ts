import { utf8 } from '@invitedhands/protocol';
import { inRandomTurn, randomIndex, shuffled } from './assignment.ts';
import type { SqlDriver, SqlValue } from './driver.ts';
import { LIMITS } from './limits.ts';
import { OFFERS, type RepoRow, type TaskRow } from './rows.ts';

/**
 * A fair choice without reading everything there is. Each search starts at a random position and reads a bounded
 * number of rows from there, so a request costs the same with ten projects and with ten thousand.
 */

/**
 * All projects that one person asks for stand at one place, so whoever has a thousand of them is not met more often
 * than somebody with one. New projects have the places from `PLACES` on, where nobody has to pass them to get to the
 * others.
 */
export const PLACES = 2 ** 32;
export const randomPlace = (): number => randomIndex(PLACES);
/** `salt` keeps people from working out where they stand, and next to whom. */
export function placeOf(who: string, salt: string): number {
  let hash = 0x811c9dc5;
  for (const byte of utf8.encode(`${salt} ${who}`)) hash = Math.imul(hash ^ byte, 0x01000193);
  // The last letters alone would only move somebody a little.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

const rowsOf = <T>(sql: SqlDriver, query: string, ...params: SqlValue[]): T[] =>
  sql.exec(query, ...params) as T[];

/** For `new` see `LIMITS.newProjects`. `settled` are the others. */
export type Pool = 'settled' | 'new' | 'all';

/**
 * Every value of `offers`, and those with at least one of these kinds in them. Without `OFFERS.by_licence`: where a licence
 * asks for help, that is between the project and its users, and nobody else is sent there.
 */
export const ANYTHING: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7];
/** With those as well, for everything that is no work for a person. */
export const EVERY_PROJECT = [...ANYTHING, ...ANYTHING.map((value) => value + OFFERS.by_licence)];
export const offering = (kinds: number): number[] => ANYTHING.filter((sum) => (sum & kinds) !== 0);

const AFTER_ALL = '~';
const randomTaskId = (): string => `task_${randomPlace().toString(16).padStart(8, '0')}`;

/**
 * Tasks that wait for a review, page by page, from a random one once around. `profiles`: only those that need one of
 * these, for somebody who does nothing but repeat tests.
 */
export function* waitingTasks(sql: SqlDriver, profiles: readonly string[] | null): Generator<TaskRow[]> {
  const start = randomTaskId();
  let [from, to] = [start, AFTER_ALL];
  for (let page = 0; page < LIMITS.reviewPages; page++) {
    const ids = sql
      .exec(
        `SELECT id FROM tasks INDEXED BY tasks_review
         WHERE open = 1 AND state = 'independent_review' AND evaluate = 0 AND id > ? AND id <= ?
         ORDER BY id LIMIT ?`,
        from,
        to,
        LIMITS.reviewsPerPage,
      )
      .map(({ id }) => String(id));
    if (ids.length > 0)
      yield rowsOf<TaskRow>(
        sql,
        `SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?))
           AND (? OR profile IN (SELECT value FROM json_each(?)))`,
        JSON.stringify(ids),
        profiles ? 0 : 1,
        JSON.stringify(profiles),
      );
    if (ids.length === LIMITS.reviewsPerPage) from = ids.at(-1)!;
    else if (to === start) return;
    else [from, to] = ['', start];
  }
}

/** Changes that wait for their next version, from a random one on. Few enough that one page of them is a fair choice. */
export function waitingVersions(sql: SqlDriver): TaskRow[] {
  const start = randomTaskId();
  const from = (side: '>' | '<='): string[] =>
    sql
      .exec(
        `SELECT id FROM tasks INDEXED BY tasks_versions
         WHERE open = 1 AND state = 'changes_requested' AND asked_at IS NULL AND id ${side} ? ORDER BY id LIMIT ?`,
        start,
        LIMITS.reviewsPerPage,
      )
      .map(({ id }) => String(id));
  const after = from('>');
  const ids = after.length < LIMITS.reviewsPerPage ? [...after, ...from('<=')] : after;
  if (ids.length === 0) return [];
  return rowsOf<TaskRow>(
    sql,
    'SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify(ids.slice(0, LIMITS.reviewsPerPage)),
  );
}

/** Finished changes of these projects, or of any project, from a random one on. */
export function finishedChanges(sql: SqlDriver, keys: readonly string[]): TaskRow[] {
  if (keys.length > 0)
    return rowsOf<TaskRow>(
      sql,
      `SELECT * FROM tasks INDEXED BY tasks_open
       WHERE repo IN (SELECT value FROM json_each(?)) AND open = 1 AND state = 'qualified'`,
      JSON.stringify(keys),
    );
  const start = randomTaskId();
  return (['>', '<='] as const).flatMap((side) =>
    rowsOf<TaskRow>(
      sql,
      `SELECT * FROM tasks INDEXED BY tasks_finished
         WHERE open = 1 AND state = 'qualified' AND id ${side} ? ORDER BY id LIMIT ?`,
      start,
      LIMITS.reviewsPerPage,
    ),
  );
}

const STARTS = { settled: [0], new: [PLACES], all: [0, PLACES] } satisfies Record<Pool, number[]>;

/** Goes from one person to the next inside each range, and reads nothing but the index. */
const PEOPLE = `WITH RECURSIVE near (offers, place, stop, n) AS (
    SELECT value ->> 0, (SELECT MIN(r.place) FROM repositories r INDEXED BY repositories_offers
      WHERE r.offers = value ->> 0 AND r.place >= value ->> 1 AND r.place < value ->> 2), value ->> 2, 1
    FROM json_each(?1)
    UNION ALL
    SELECT offers, (SELECT MIN(r.place) FROM repositories r INDEXED BY repositories_offers
      WHERE r.offers = near.offers AND r.place > near.place AND r.place < near.stop), stop, n + 1
    FROM near WHERE place IS NOT NULL AND n < ?2 LIMIT ?3
  )
  SELECT offers, place FROM near WHERE place IS NOT NULL`;

/** Some projects of each of these people, from a random one on. The people keep their order. */
const THEIRS = `SELECT r.* FROM json_each(?1) who CROSS JOIN repositories r ON r.key IN (
    SELECT key FROM (SELECT key FROM repositories INDEXED BY repositories_offers
      WHERE offers = who.value ->> 0 AND place = who.value ->> 1 AND spot >= ?2 ORDER BY spot LIMIT ?3)
    UNION ALL
    SELECT key FROM (SELECT key FROM repositories INDEXED BY repositories_offers
      WHERE offers = who.value ->> 0 AND place = who.value ->> 1 AND spot < ?2 ORDER BY spot LIMIT ?3)
  )`;

interface Person {
  offers: number;
  place: number;
}

/** People with a project like this. When there are many, those that follow a random place, as if places were a circle. */
function somePeople(sql: SqlDriver, pool: Pool, offers: readonly number[]): Person[] {
  const each = LIMITS.peopleScanned;
  const start = randomPlace();
  const ranges = STARTS[pool].flatMap((first) =>
    offers.flatMap((value) => [
      [value, first + start, first + PLACES],
      [value, first, first + start],
    ]),
  );
  const found = rowsOf<Person>(sql, PEOPLE, JSON.stringify(ranges), each, ranges.length * each);
  const steps = ({ place }: Person): number => (place - start + 2 * PLACES) % PLACES;
  const circles = Map.groupBy(found, ({ offers, place }) => `${offers} ${place >= PLACES}`);
  return [...circles.values()].flatMap((circle) => circle.sort((a, b) => steps(a) - steps(b)).slice(0, each));
}

/**
 * Up to `count` projects that match, among those with one of these values in `offers`. First one of each person, in
 * random order, then a second one, and so on. `condition` is SQL about the row `r`.
 */
export function someProjects(
  sql: SqlDriver,
  pool: Pool,
  offers: readonly number[],
  count: number,
  condition: string,
  ...params: SqlValue[]
): RepoRow[] {
  const people = [...Map.groupBy(somePeople(sql, pool, offers), whoOf).values()];
  if (people.length === 0) return [];
  // Whoever has projects of several kinds does not get a turn for each kind.
  const who = shuffled(people).map((kinds) => kinds[randomIndex(kinds.length)]!);
  const found = rowsOf<RepoRow>(
    sql,
    `${THEIRS} WHERE ${condition} LIMIT ?`,
    JSON.stringify(who.map(({ offers, place }) => [offers, place])),
    randomPlace(),
    // With few people, all their projects: otherwise somebody hears that nothing waits although something does.
    Math.ceil(count / who.length),
    ...params,
    2 * count,
  );
  return inRandomTurn(found, whoOf).slice(0, count);
}
const whoOf = ({ place }: { place: number }): number => place % PLACES;

/** Open tasks of all kinds that match, among a bounded number of neighbours. For maintenance only. */
export function someOpenTasks(sql: SqlDriver, condition: string, ...params: SqlValue[]): TaskRow[] {
  const start = someProjects(sql, 'all', EVERY_PROJECT, 1, 'TRUE')[0]?.key ?? '';
  return ['>= ? ORDER BY repo, issue', '< ? ORDER BY repo DESC, issue DESC'].flatMap((side) =>
    rowsOf<TaskRow>(
      sql,
      `SELECT t.* FROM (
           SELECT id FROM tasks INDEXED BY tasks_open WHERE open = 1 AND repo ${side} LIMIT ?
         ) near CROSS JOIN tasks t ON t.id = near.id WHERE ${condition}`,
      start,
      LIMITS.maintenanceTasks / 2,
      ...params,
    ),
  );
}
