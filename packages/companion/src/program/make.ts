import { type RepoRef, repoKey } from '@invitedhands/protocol/basics';
import { z } from 'zod';
import { readPublic, repoPath } from '../github-public.ts';
import type { InMemory, LoadOptions } from '../workspace/index.ts';
import { fetchLibrary, librariesOf } from './library.ts';
import { compareVersions, LIBRARY_DAYS, type VersionLine } from './lines.ts';
import type { OwnPackage } from './on-disk.ts';
import { fingerprint, isNeeded, makePackage } from './package.ts';

/**
 * Makes a new version on this computer, out of the commit that the signed line names, and compares it with the line.
 * What lies at npm takes no part in that. Nothing of the new version is run here.
 */

export interface MakeDeps {
  fetch: typeof fetch;
  project: RepoRef;
  load: (options: LoadOptions) => Promise<InMemory>;
  /** A library that stays the same does not wait. Its bytes come from npm all the same. */
  own: () => OwnPackage;
  node: string;
}

/**
 * Why a version is not taken. `for_good`: asking again tomorrow changes nothing on this computer. That is so only for
 * what the signed line and its commit say. Whoever gives a wrong answer for one day must not stop a repair for ever.
 */
export class NotTaken extends Error {
  readonly for_good: boolean;
  constructor(why: string, for_good: boolean) {
    super(why);
    this.for_good = for_good;
  }
}

interface Made {
  version: string;
  engines?: { node?: string };
}

const CompareSchema = z.object({ status: z.enum(['diverged', 'ahead', 'behind', 'identical']) });
const LOCK = 'npm-shrinkwrap.json';
const decoder = new TextDecoder();

export async function makeVersion(
  deps: MakeDeps,
  line: VersionLine,
  /** The commit of the version that is replaced. */
  before: string,
  /** How long this computer has known the line. */
  known_ms: number,
): Promise<OwnPackage> {
  const { version, commit } = line;
  // GitHub gives out the commits of copies under the name of the project as well.
  if (!(await follows(deps, before, commit)) || !(await follows(deps, commit, 'HEAD')))
    throw new NotTaken('its commit does not come after the last one in our project', false);
  const url = `https://github.com/${repoKey(deps.project)}`;
  const { tree, skipped } = await deps.load({ url, commit, only: isNeeded });
  const odd = skipped.find(({ path }) => isNeeded(path));
  if (odd) throw new NotTaken(`${odd.path} in the source is not an ordinary file`, true);
  const source = new Map<string, Uint8Array>();
  for (const path of (await tree.walk()).files.keys()) source.set(path, await tree.read(path));
  if (fingerprint(source) !== line.source)
    throw new NotTaken('its source at GitHub is not the one that was signed', true);

  const files = packageOf(source);
  const made = JSON.parse(decoder.decode(files.get('package.json'))) as Made;
  if (made.version !== version) throw new NotTaken('its source names another version', true);
  // `start.mjs` would refuse it, and then nothing starts any more.
  const needs = /^>=(\d+\.\d+\.\d+)$/.exec(made.engines?.node ?? '')?.[1];
  if (needs && compareVersions(needs, deps.node) > 0)
    throw new NotTaken(`it needs Node.js ${needs} or newer, and this computer has ${deps.node}`, true);
  if (fingerprint(files) !== line.package)
    throw new NotTaken(
      deps.node === line.node
        ? 'made here, it is not the same as the one that was signed'
        : `it can only be compared with Node.js ${line.node}, and this computer has ${deps.node}`,
      true,
    );
  return { version, files, libraries: await librariesFor(deps, files, known_ms) };
}

function packageOf(source: ReadonlyMap<string, Uint8Array>): Map<string, Uint8Array> {
  try {
    return makePackage(source);
  } catch (error) {
    throw new NotTaken(`its source cannot be put together here (${(error as Error).message})`, true);
  }
}

async function follows({ fetch, project }: MakeDeps, one: string, other: string): Promise<boolean> {
  const between = `${encodeURIComponent(one)}...${encodeURIComponent(other)}`;
  // The second page has no files.
  const path = `${repoPath(project)}/compare/${between}?per_page=1&page=2`;
  const found = await readPublic(fetch, path, CompareSchema);
  return found?.data.status === 'ahead' || found?.data.status === 'identical';
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Always out of npm, checked against the fingerprint in the signed source. That fingerprint is of the packed archive, so
 * nothing can say whether the unpacked files here are still the ones, and changed ones would go into every next version.
 */
export async function librariesFor(
  { fetch, own }: Pick<MakeDeps, 'fetch' | 'own'>,
  files: ReadonlyMap<string, Uint8Array>,
  known_ms: number,
): Promise<OwnPackage['libraries']> {
  const here = own();
  const [mine, wanted] = [here.files, files].map((all) => librariesOf(decoder.decode(all.get(LOCK)))) as [
    ReturnType<typeof librariesOf>,
    ReturnType<typeof librariesOf>,
  ];
  const libraries = new Map<string, ReadonlyMap<string, Uint8Array>>();
  for (const library of wanted) {
    const same = mine.some((one) => one.name === library.name && one.integrity === library.integrity);
    if (!same && known_ms < LIBRARY_DAYS * DAY)
      throw new NotTaken(
        `it brings another version of the library ${library.name}, so it waits ${LIBRARY_DAYS} days in all`,
        false,
      );
    try {
      libraries.set(library.name, await fetchLibrary(fetch, library));
    } catch (error) {
      throw new NotTaken((error as Error).message, false);
    }
  }
  return libraries;
}
