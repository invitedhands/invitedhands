import type { ProjectPast } from '@invitedhands/github';
import { type RepoRef, repoKey } from '@invitedhands/protocol';
import { projectOwner } from '../assignment.ts';
import { DAY, LIMITS } from '../limits.ts';
import type { DeviceRow, Familiar, RepoRow, TaskRow } from '../rows.ts';
import { personPlace } from './askers.ts';
import { type Db, insert } from './db.ts';
import { isNamed, isSameAccount } from './named.ts';

/**
 * Who is known here and who is new, see "One person with many accounts" in the threat model. Everybody can join, and one
 * person can have several accounts. So at most one person of a change is new. Nobody of ours says who is known: either
 * GitHub shows that others merged their work long ago, or changes they worked on here were merged in projects that are
 * older than we are.
 */

type Person = Pick<DeviceRow, 'login' | 'owner'>;

export const isKnown = (db: Db, owner: string): boolean =>
  db.one('SELECT 1 FROM known WHERE owner = ?', owner) !== null;

export function makeKnown(db: Db, owner: string, now: number): void {
  insert(db, 'known', { owner, since: now }, 'ON CONFLICT DO NOTHING');
  db.sql.exec('DELETE FROM helped WHERE owner = ?', owner);
}

export function forget(db: Db, owner: string): void {
  db.sql.exec('DELETE FROM known WHERE owner = ?', owner);
  db.sql.exec('DELETE FROM helped WHERE owner = ?', owner);
}

type Place = Pick<TaskRow, 'repo' | 'trusted' | 'security_by' | 'invited' | 'asked_by' | 'asked_by_account'>;

/** Whoever the policy names, owns the project or put the label on. That says nothing about them anywhere else. */
function isOfProject(
  db: Db,
  { repo, trusted, security_by, invited, asked_by, asked_by_account }: Place,
  person: Person,
): boolean {
  const login = person.login.toLowerCase();
  const asker = { asked_by, asked_by_account };
  if ((projectOwner(repo) === login || asked_by === login) && isSameAccount(db, repo, person, asker))
    return true;
  return [trusted, security_by, invited].some(
    (list) => list !== null && isNamed(db, repo, JSON.parse(list) as string[], person),
  );
}

/** What this person is for work in this project. `known`: when that was looked up already. */
export function familiar(db: Db, place: Place, person: Person, known = isKnown(db, person.owner)): Familiar {
  if (isOfProject(db, place, person)) return 'own';
  return known ? 'known' : 'new';
}

/** The same for whole projects, before anybody has looked at their issues. */
export const isTheirs = (
  db: Db,
  { key, ...asker }: Pick<RepoRow, 'key' | 'asked_by' | 'asked_by_account'>,
  person: Person,
): boolean =>
  [projectOwner(key), asker.asked_by].includes(person.login.toLowerCase()) &&
  isSameAccount(db, key, person, asker);

/** They write one change after the other. Otherwise the reviews that only others can do would never keep up. */
export const writesAlready = (db: Db, owner: string, tasks: string): boolean =>
  db.one(
    `SELECT 1 FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND open = 1
       AND state = 'independent_review' AND implementer_owner = ? AND author_is = 'new' LIMIT 1`,
    tasks,
    owner,
  ) !== null;

/**
 * A change was merged, so whoever wrote or reviewed the version that counts and is new here helped somewhere. Of several
 * writers only the last one, or one person could bring many accounts along with one change. Whether that counts is
 * known when the project was looked at, see `helpedIn`. Until then the row has its name.
 */
export function noteHelp(db: Db, { id, repo, revision, asked_by, implementer_owner }: TaskRow): void {
  if (!db.one('SELECT 1 FROM repositories WHERE key = ?', repo)) return;
  const people = db.all<{ owner: string; at: number }>(
    `SELECT owner, MIN(granted_at) AS at FROM participation
     WHERE task_id = ? AND outcome IS NULL AND ended_at IS NOT NULL AND apart = 0
       AND CASE role WHEN 'implementer' THEN owner = ? ELSE revision = ? END
       AND owner NOT IN (SELECT owner FROM known) GROUP BY owner`,
    id,
    implementer_owner,
    revision,
  );
  const place = personPlace(db, projectOwner(repo));
  for (const { owner, at } of people) {
    const logins = db.all<{ login: string }>('SELECT login FROM devices WHERE owner = ?', owner);
    if (logins.length === 0 || logins.some(({ login }) => login.toLowerCase() === asked_by)) continue;
    insert(db, 'helped', { owner, place, at, repo }, 'ON CONFLICT DO NOTHING');
  }
}

/** One project where somebody new has helped and that nobody has looked at yet. */
export function projectToLookAt(db: Db): RepoRef | null {
  const row = db.one<{ repo: string; owner: string | null; name: string | null }>(
    `SELECT h.repo, r.owner, r.name FROM helped h LEFT JOIN repositories r ON r.key = h.repo
     WHERE h.repo IS NOT NULL LIMIT 1`,
  );
  if (!row) return null;
  if (row.owner !== null && row.name !== null) return { owner: row.owner, name: row.name };
  db.sql.exec('DELETE FROM helped WHERE repo = ?', row.repo);
  return null;
}

/** Whoever makes a project merges what they like there. So only work in an established one counts. */
export function helpedIn(db: Db, repo: RepoRef, established: boolean): void {
  db.tx(() => {
    const key = repoKey(repo);
    if (established) db.sql.exec('UPDATE helped SET repo = NULL WHERE repo = ?', key);
    else db.sql.exec('DELETE FROM helped WHERE repo = ?', key);
  });
}

/** Everybody who has helped long enough. Runs with the deadlines, so nobody has to ask for it. */
export function welcome(db: Db, now: number): void {
  const { owners, overMs } = LIMITS.known.here;
  const rows = db.all<{ owner: string }>(
    `SELECT owner FROM helped WHERE repo IS NULL GROUP BY owner HAVING COUNT(*) >= ? AND MIN(at) <= ?`,
    owners,
    now - overMs,
  );
  for (const { owner } of rows) makeKnown(db, owner, now);
}

/** See `LIMITS.established`. Pure, and used for what somebody did before as well as for what they do here. */
export function isEstablished({ first_star, authors }: ProjectPast, now: number): boolean {
  const { forMs, people } = LIMITS.established;
  const before = now - forMs;
  return first_star !== null && first_star < before && authors.filter((at) => at < before).length >= people;
}

/** The first day that lies whole behind this moment, for a sentence such as "from … on". */
export const firstWholeDay = (at: number): string =>
  new Date(Math.ceil(at / DAY) * DAY).toISOString().slice(0, 10);
