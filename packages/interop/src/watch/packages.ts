import type { RepoRef } from '@invitedhands/protocol';
import { isPackageName, type NpmPackage, type Version } from './npm.ts';
import { DAY } from './signs.ts';
import { DAYS_TO_END } from './switch.ts';

/**
 * Which packages belong to a project. Both sides have to say so: anybody can publish a package that names a famous
 * project as its home, and anybody can write a famous name into a file of their own.
 *
 * Whoever took over a project could also take a package out of its files. So a computer remembers them, and one that is
 * gone stays watched for as long as the watch itself after its line is gone.
 */

const YEAR = 365 * DAY;
/** Parts of a project that nobody publishes. A stranger could take such a name at npm. */
const NOT_PUBLISHED =
  /(?:^|\/)(?:tests?|__tests__|e2e|examples?|fixtures?|templates?|samples?|demos?|docs?)\//i;
const IS_PACKAGE = /(?:^|\/)package\.json$/;
const LONGEST_PATH = 300;
const MOST_PACKAGES = 200;
/** With those that are gone. The ones known for longest stay, so that nobody can push them out with new names. */
const MOST_WATCHED = 400;

export interface SourceFile {
  path: string;
  text: string;
}
/** What this computer keeps for each package. */
export interface WatchedPackage {
  name: string;
  /** Its `package.json`. */
  path: string;
  since: number;
  /**
   * The file says that it cannot be published. Some projects take that out only while they publish, such as `lodash` and
   * `graphql`. Others have such a name for a part that nobody publishes, and a stranger could take it at npm.
   */
  private: boolean;
  /** When this computer first saw that the files do not name it any more, or call it private since then. Then one sign is enough for an alarm. */
  left_on: number | null;
  /** It is at npm and belongs to the project, see `noteOwn`. That stays, also when the people at npm change. */
  own: boolean;
}

/** A path whose every part names an entry, so that it means the same file in an address. */
export const isPlainPath = (path: string): boolean =>
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !/[\\\p{Cc}]/u.test(part));

/** The files to read, out of all paths on the main branch. First those of known packages, then those near the top. */
export function filesToRead(paths: readonly string[], known: readonly WatchedPackage[] = []): string[] {
  const before = new Set(known.map(({ path }) => path));
  const order = (path: string): number => (before.has(path) ? 0 : path.split('/').length);
  return paths
    .filter((path) => path.length <= LONGEST_PATH && IS_PACKAGE.test(path) && !NOT_PUBLISHED.test(path))
    .filter(isPlainPath)
    .sort((a, b) => order(a) - order(b))
    .slice(0, MOST_PACKAGES);
}

interface Files {
  now: number;
  /** What `filesToRead` named. Null when GitHub did not answer. `complete`: whether it listed all files. */
  files: { list: readonly SourceFile[]; complete: boolean } | null;
  /** The same as it was before the oldest push of the last 14 days. Left out until `watchPackages` asks for it. */
  older?: readonly SourceFile[] | null;
}

/** All packages to look at now, also those that are gone. Null when nothing is known yet and GitHub did not answer. */
export function watchPackages(
  { now, files, older }: Files,
  before: readonly WatchedPackage[] | null,
): WatchedPackage[] | { ask: 'older' } | null {
  if (!before && files && older === undefined) return { ask: 'older' };
  const known = before ?? (older ? namesIn(older) : []).map((one) => added(one, now - DAYS_TO_END * DAY));
  if (!before && (!files || !older)) return null;
  const found = new Map(namesIn(files?.list ?? []).map((one) => [one.name, one]));
  const still = known.map((one): WatchedPackage => {
    const there = found.get(one.name);
    if (there && (one.private || !there.private)) return { ...one, ...there, left_on: null };
    return files?.complete ? { ...one, left_on: one.left_on ?? now } : one;
  });
  const names = new Set(known.map(({ name }) => name));
  const news = [...found.values()].filter(({ name }) => !names.has(name)).map((one) => added(one, now));
  return [...still, ...news]
    .filter(({ left_on }) => left_on === null || now - left_on < DAYS_TO_END * DAY)
    .sort((a, b) => a.since - b.since)
    .slice(0, MOST_WATCHED);
}

type Named = Pick<WatchedPackage, 'name' | 'path' | 'private'>;
const added = (one: Named, since: number): WatchedPackage => ({ ...one, since, left_on: null, own: false });

/** The first file with a name counts, and one that can be published before all others. */
function namesIn(files: readonly SourceFile[]): Named[] {
  const found = new Map<string, Named>();
  for (const { path, text } of files) {
    const named = readName(text);
    if (!named) continue;
    const there = found.get(named.name);
    if (!there || (there.private && !named.private)) found.set(named.name, { ...named, path });
  }
  return [...found.values()];
}

/** What a `package.json` says about its package. */
export function readName(text: string): Omit<Named, 'path'> | null {
  try {
    const file: unknown = JSON.parse(text);
    if (typeof file !== 'object' || file === null || !('name' in file)) return null;
    if (typeof file.name !== 'string' || !isPackageName(file.name)) return null;
    return { name: file.name, private: 'private' in file && file.private === true };
  } catch {
    return null;
  }
}

/** What `noteOwn` reads of a package. */
export interface Published extends Pick<NpmPackage, 'name' | 'first'> {
  /**
   * Who may publish it now, and who published it before. As far as we know, npm fills in both itself. A version also names people, and nobody
   * knows whether npm checks what the publisher sent there.
   */
  people: string[];
  /** `at`: the first version of which this is true. */
  homes: Pick<Version, 'at' | 'project' | 'attested'>[];
}

/** An honest package has one or two. The oldest ones stay, so that nobody can push them out. */
const MOST_HOMES = 50;
const MOST_PEOPLE = 500;

/** The same without repetitions, small enough to be kept. */
export function publishedOf({ name, first, maintainers, versions }: NpmPackage): Published {
  const homes = new Map<string, Published['homes'][number]>();
  for (const { at, project, attested } of versions) {
    const key = `${attested} ${project}`;
    if (!homes.has(key)) homes.set(key, { at, project, attested });
  }
  const publishers = versions.flatMap(({ by }) => (by.kind === 'account' && by.id !== '' ? [by.id] : []));
  return {
    ...{ name, first },
    people: [...new Set([...maintainers, ...publishers])].slice(0, MOST_PEOPLE),
    homes: [...homes.values()].slice(0, MOST_HOMES),
  };
}

/**
 * Notes which packages at npm belong to the project. Each has to name it as its home, in any version, because an attacker
 * who publishes the newest one could leave that out. `known_as`: all names that the project has had, because npm keeps
 * the old one after a move.
 *
 * A stranger can do that too, with a name that stands in the files and that nobody ever published. So one package needs a
 * proof, and the others need a person in common with it. Without any proof, the oldest one counts as proven. A private one
 * only does when it has named the project for over a year, because the project may never have published it.
 */
export function noteOwn(
  packages: readonly WatchedPackage[],
  published: readonly Published[],
  known_as: readonly RepoRef[],
  now: number,
): WatchedPackage[] {
  const names = new Set(known_as.map(({ owner, name }) => `${owner}/${name}`.toLowerCase()));
  const isHome = (project: string | null): boolean => project !== null && names.has(project);
  const before = new Set(packages.filter(({ own }) => own).map(({ name }) => name));
  const named = published
    .filter(({ name, homes }) => before.has(name) || homes.some(({ project }) => isHome(project)))
    .sort((a, b) => a.first - b.first);
  const proven = named.filter(({ homes }) =>
    homes.some(({ attested, project }) => attested && isHome(project)),
  );
  const hidden = new Set(packages.filter((one) => one.private).map(({ name }) => name));
  const likely = named.filter(
    ({ name, homes }) =>
      !hidden.has(name) || homes.some(({ project, at }) => isHome(project) && now - at > YEAR),
  );
  const sure = [
    ...(proven.length > 0 ? proven : likely.slice(0, 1)),
    ...named.filter(({ name }) => before.has(name)),
  ];
  const people = new Set(sure.flatMap((one) => one.people));
  const others = named.filter((one) => one.people.some((person) => people.has(person)));
  const own = new Set([...before, ...[...sure, ...others].map(({ name }) => name)]);
  return packages.map((one) => ({ ...one, own: own.has(one.name) }));
}
