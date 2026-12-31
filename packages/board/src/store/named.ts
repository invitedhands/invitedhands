import { LIMITS } from '../limits.ts';
import { type DeviceRow, personKey, type RepoFacts, type RepoRow, summaryOf } from '../rows.ts';
import { type Db, insert, update } from './db.ts';

/** The people whom a maintainer names in the policy, and the accounts behind those names. */

type Person = Pick<DeviceRow, 'login' | 'owner'>;

/** Whether the maintainer named who may work there, and this person is not among them. */
export function isClosedTo(db: Db, row: RepoRow, person: Person): boolean {
  const only = summaryOf(row)?.only ?? null;
  return only !== null && !isNamed(db, row.key, only, person);
}

/**
 * Whether this is somebody whom the policy names. By login, exactly like in the gate, and only when it is the account that
 * had this name when we first read it there. GitHub gives names away that somebody has left.
 */
export function isNamed(db: Db, repo: string, names: string[] | null, { login, owner }: Person): boolean {
  const name = login.toLowerCase();
  if (!names?.includes(name)) return false;
  const known = db.one<{ account: number | null }>(
    'SELECT account FROM named WHERE repo = ? AND login = ?',
    repo,
    name,
  );
  // Made-up people have no number.
  return !known || !owner.startsWith('github:') || personKey(name, known.account) === owner;
}

/** Whether one of these projects has this name in its policy, for whatever. */
export const isNamedSomewhere = (db: Db, repos: readonly string[], login: string): boolean =>
  db.one(
    'SELECT 1 FROM named WHERE login = ? AND repo IN (SELECT value FROM json_each(?)) LIMIT 1',
    login.toLowerCase(),
    JSON.stringify(repos),
  ) !== null;

export function rememberNames(
  db: Db,
  repo: string,
  { all, accounts }: NonNullable<RepoFacts['named']>,
  now: number,
): void {
  // Whoever is taken out of the file and put in again later is looked up anew.
  db.sql.exec(
    'DELETE FROM named WHERE repo = ? AND login NOT IN (SELECT value FROM json_each(?))',
    repo,
    JSON.stringify(all),
  );
  for (const { login, id } of accounts)
    insert(
      db,
      'named',
      { repo, login, account: id, present: id, looked_at: now },
      update('repo, login', 'present', 'looked_at'),
    );
}

/** Those names of a policy that are new, or were looked up a while ago. */
export function namesToLookUp(db: Db, repo: string, names: string[]): string[] {
  const known = db.all<{ login: string }>(
    'SELECT login FROM named WHERE repo = ? AND looked_at > ?',
    repo,
    db.clock() - LIMITS.namesAgainMs,
  );
  return names.filter((name) => !known.some(({ login }) => login === name));
}

/** For the maintainer: names of people who do not exist, or not any more, and names that somebody else has now. */
export const namesThatDoNotCount = (db: Db, repo: string): { login: string; account: 'none' | 'another' }[] =>
  db
    .all<{ login: string; present: number | null }>(
      'SELECT login, present FROM named WHERE repo = ? AND (present IS NULL OR present IS NOT account) ORDER BY login',
      repo,
    )
    .map(({ login, present }) => ({ login, account: present === null ? 'none' : 'another' }));
