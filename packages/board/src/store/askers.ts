import { type Asked, askerOf } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import { endedByThem, type ParticipationRow, type RepoRow, type TaskRow } from '../rows.ts';
import { ANYTHING, PLACES, placeOf } from '../sample.ts';
import { type Db, repoRow, setting } from './db.ts';
import { idsOf, token } from './rules.ts';

/** Who asks for help, so that every person has the same chance however many projects they add. */

export function personPlace(db: Db, who: string): number {
  const found = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'places'`)?.value;
  const salt = found ?? token('salt');
  if (!found) setting(db, 'places', salt);
  return placeOf(who, salt);
}

/** For as long as the project counts as new. Numbers are enough, so nothing here has to go when somebody leaves. */
export function countHelper(db: Db, owner: string, { id, repo }: TaskRow): void {
  const row = db.one<{ helpers: string }>(
    `SELECT helpers FROM repositories WHERE key = ? AND place >= ${PLACES}`,
    repo,
  );
  const helpers = JSON.parse(row?.helpers ?? 'null') as number[] | null;
  if (!helpers || helpers.length >= LIMITS.newProjects.helpers) return;
  const who = personPlace(db, owner);
  const outside = `SELECT 1 FROM participation WHERE owner = ? AND task_id = ? AND apart = 0 LIMIT 1`;
  if (helpers.includes(who) || !db.one(outside, owner, id)) return;
  // Whoever makes a project can also make the accounts that finish something there.
  if (!db.one('SELECT 1 FROM known WHERE owner = ?', owner)) return;
  db.sql.exec('UPDATE repositories SET helpers = ? WHERE key = ?', JSON.stringify([...helpers, who]), repo);
}

/**
 * Merged pull requests do not count: whoever made the project merges what they like. Neither does time alone, because
 * projects can be prepared. Where nobody ever put a label on we do not know who asks, and many organizations of one
 * person would count as many people.
 */
export function isStillNew({ place, since, helpers, asked_by }: RepoRow, now: number): boolean {
  if (place < PLACES) return false;
  const { forMs, helpers: enough } = LIMITS.newProjects;
  return asked_by === null || since > now - forMs || (JSON.parse(helpers) as number[]).length < enough;
}

/**
 * Remembers who put the label on. False when this person has other projects here, so that somebody else is next. The
 * first one counts, or two people who label in turn would move their project back and forth.
 */
export function noteAsker(db: Db, repo: string, login: string, account: number | null = null): boolean {
  return db.tx(() => rememberAsker(db, repo, login, account));
}

export function rememberAsker(db: Db, repo: string, login: string, account: number | null): boolean {
  const row = repoRow(db, repo);
  if (!row) return true;
  if (row.asked_by !== null) {
    if (row.asked_by === login && row.asked_by_account === null && account !== null)
      backfillAccount(db, repo, login, account);
    return true;
  }
  const place = personPlace(db, login);
  const others = [place, place + PLACES];
  db.sql.exec(
    'UPDATE repositories SET asked_by = ?, asked_by_account = ?, place = ? WHERE key = ?',
    login,
    account,
    row.place >= PLACES ? place + PLACES : place,
    repo,
  );
  const hasOthers = `SELECT 1 FROM repositories INDEXED BY repositories_offers
    WHERE offers IN (${ANYTHING.join(', ')}) AND place IN (?, ?) AND key <> ? LIMIT 1`;
  // With the place of this person it already took turns with the others.
  return others.includes(row.place) || !db.one(hasOthers, ...others, repo);
}

/** For rows that were written before the number of the account was read. Who asks and their place stay as they are. */
function backfillAccount(db: Db, repo: string, login: string, account: number): void {
  db.sql.exec('UPDATE repositories SET asked_by_account = ? WHERE key = ?', account, repo);
  db.sql.exec(
    'UPDATE tasks SET asked_by_account = ? WHERE repo = ? AND asked_by = ? AND asked_by_account IS NULL',
    account,
    repo,
    login,
  );
}

/** The person behind each of these projects, see `askerOf`. */
export function askersOf(db: Db, repos: string[]): Map<string, string> {
  const known = db.all<Asked>(
    `SELECT key AS repo, asked_by FROM repositories WHERE key IN (SELECT value FROM json_each(?))`,
    idsOf([...new Set(repos)]),
  );
  const askers = new Map(known.map((row) => [row.repo, askerOf(row)]));
  return new Map(repos.map((repo) => [repo, askers.get(repo) ?? askerOf({ repo, asked_by: null })]));
}

/** Jobs without a result since the last one with a result, by the person whose projects they came from. */
export function givenBackBy(db: Db, history: ParticipationRow[]): Map<string, ParticipationRow[]> {
  const rows = givenBackInARow(history);
  if (rows.length === 0) return new Map();
  const askers = askersOf(
    db,
    rows.map(({ repo }) => repo),
  );
  return Map.groupBy(rows, ({ repo }) => askers.get(repo)!);
}

const isFinished = (row: ParticipationRow): boolean => row.outcome === null && row.ended_at !== null;

/** Jobs without a result since the last one with a result. When we ended one ourselves, it says nothing. */
function givenBackInARow(history: ParticipationRow[]): ParticipationRow[] {
  const elsewhere = history.filter((row) => row.apart === 0);
  const finished = Math.max(0, ...elsewhere.filter(isFinished).map((row) => row.ended_at!));
  return elsewhere.filter(({ outcome, ended_at }) => endedByThem(outcome) && ended_at! > finished);
}
