import { projectOwner } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import { type DeviceRow, personKey, type RepoFacts, type RepoRow, summaryOf } from '../rows.ts';
import { type Db, insert, repoRow, update } from './db.ts';

/** The people whom a maintainer names in the policy, and the accounts behind those names. */

type Person = Pick<DeviceRow, 'login' | 'owner'>;

/**
 * What is known about one name. `account`: the number on the day when we first read the name there, null when nobody had
 * it. `present`: the same at the last look.
 */
type Name = [account: number | null, present: number | null, looked_at: number];

/** The names of one project by login. They stand in one row, so that a long list costs no more to write. */
function listOf(db: Db, repo: string): Map<string, Name> {
  const row = db.one<{ people: string }>('SELECT people FROM named_lists WHERE repo = ?', repo);
  return new Map(Object.entries(JSON.parse(row?.people ?? '{}') as Record<string, Name>));
}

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
  const known = listOf(db, repo).get(name);
  // Made-up people have no number.
  return !known || !owner.startsWith('github:') || personKey(name, known[0]) === owner;
}

/** Whether one of these projects has this name in its policy, for whatever, and means this account by it. */
export const isNamedSomewhere = (db: Db, repos: readonly string[], { login, owner }: Person): boolean => {
  const name = login.toLowerCase();
  return repos.some((repo) => {
    const known = listOf(db, repo).get(name);
    return known !== undefined && (!owner.startsWith('github:') || personKey(name, known[0]) === owner);
  });
};

/**
 * For a login that stands in the name of a project or on its label. False when the board knows that another account had
 * it there: the number of the owner of the project, of whoever put the label on, or what was read for a name in the
 * policy. Where it knows none of these, and for made-up people, the login has to do.
 */
export function isSameAccount(
  db: Db,
  repo: string,
  { login, owner }: Person,
  { asked_by, asked_by_account }: Pick<RepoRow, 'asked_by' | 'asked_by_account'>,
): boolean {
  if (!owner.startsWith('github:')) return true;
  const name = login.toLowerCase();
  const named = listOf(db, repo).get(name);
  if (named && personKey(name, named[0]) !== owner) return false;
  if (name === asked_by && asked_by_account !== null && personKey(name, asked_by_account) !== owner)
    return false;
  if (projectOwner(repo) !== name) return true;
  const account = repoRow(db, repo)?.owner_account ?? null;
  return account === null || personKey(name, account) === owner;
}

export function rememberNames(
  db: Db,
  repo: string,
  { all, accounts }: NonNullable<RepoFacts['named']>,
  now: number,
): void {
  const before = listOf(db, repo);
  const looked = new Map(accounts.map(({ login, id }) => [login, id]));
  const people: [string, Name][] = [];
  // Whoever is taken out of the file and put in again later is looked up anew.
  for (const login of all) {
    const known = before.get(login);
    const id = looked.get(login);
    if (id !== undefined) people.push([login, [known ? known[0] : id, id, now]]);
    else if (known) people.push([login, known]);
  }
  const text = JSON.stringify(Object.fromEntries(people.sort(([a], [b]) => (a < b ? -1 : 1))));
  if (text === JSON.stringify(Object.fromEntries(before))) return;
  if (people.length === 0) db.sql.exec('DELETE FROM named_lists WHERE repo = ?', repo);
  else insert(db, 'named_lists', { repo, people: text }, update('repo', 'people'));
}

/** Those names of a policy that are new, or were looked up a while ago. */
export function namesToLookUp(db: Db, repo: string, names: string[]): string[] {
  const known = listOf(db, repo);
  const since = db.clock() - LIMITS.namesAgainMs;
  return names.filter((name) => (known.get(name)?.[2] ?? since) <= since);
}

/** For the maintainer: names of people who do not exist, or not any more, and names that somebody else has now. */
export const namesThatDoNotCount = (db: Db, repo: string): { login: string; account: 'none' | 'another' }[] =>
  [...listOf(db, repo)]
    .filter(([, [account, present]]) => present === null || present !== account)
    .map(
      ([login, [, present]]) =>
        ({ login, account: present === null ? 'none' : ('another' as const) }) as const,
    )
    .sort((a, b) => (a.login < b.login ? -1 : 1));
