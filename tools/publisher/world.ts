import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { deviceIdOf, type Envelope, openEnvelope, PRODUCT } from '@invitedhands/protocol/basics';
import {
  AnyLineSchema,
  type KnownVersions,
  MOST_LINES,
  ourProject,
  type PublisherKeys,
  readLines,
  VERSIONS_FILE,
  VersionListSchema,
} from '../../packages/companion/src/program/lines.ts';
import type { Files } from '../../packages/companion/src/program/package.ts';
import { fetchList } from '../../packages/companion/src/program/update.ts';
import { fromBoard } from './board.ts';
import type { LockedKey } from './keys.ts';
import type { Drive } from './places.ts';
import { plain, type Talk } from './talk.ts';

/** What the commands share. */

export interface Asked {
  command: string;
  rest: string[];
  values: { paper?: boolean; replace?: boolean; key?: string };
}

/** Everything that the commands touch. Tests replace all of it. */
export interface World {
  talk: Talk;
  /** Where the command was typed, mostly a copy of the project. Whoever has our GitHub account can change all of it. */
  root: string;
  keys: PublisherKeys | null;
  /** The two keys before these, which programs out there still know. */
  older?: PublisherKeys | null;
  /** The folder of the key, when the program that signs runs from there. */
  home?: string | null;
  /** Where the key can live besides this computer. Only `keys` asks for it. */
  drives?: () => Drive[];
  /** The public board. There is none yet. */
  board?: string | null;
  /** The newest commit of the main branch at GitHub. */
  newest: () => Promise<string>;
  /** What the package and the program that signs are made of, as GitHub gives it to everybody. */
  sourceAt: (commit: string) => Promise<Files>;
  fetch: typeof fetch;
  /** Puts the program that signs into the folder of the key. Left out when it runs from there. */
  putProgram?: ((home: string) => Promise<void>) | undefined;
  /** Tests take less, because each guess is slow on purpose. */
  work?: number;
}

/** The person can do something about it, so it is said without anything technical around it. */
export class Problem extends Error {}

/** For what is made out of the source of the project, which anybody with our GitHub account can break. */
export function orProblem<T>(make: () => T): T {
  try {
    return make();
  } catch (error) {
    throw new Problem(
      `The source at GitHub cannot be used: ${plain((error as Error).message)}. Nothing was signed.`,
    );
  }
}

export const ADDRESS = PRODUCT.home;

/** The locked key, and what is public about the other ones. */
export interface KeyFile extends LockedKey {
  paper_key: string;
  before: PublisherKeys | null;
}
export function readKey(file: string): KeyFile | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as KeyFile;
  } catch {
    throw new Problem(`${file} is damaged. Take your copy of the folder.`);
  }
}

export function knownKeys({ keys }: World): PublisherKeys {
  if (!keys) throw new Problem('This program names no keys yet. First: node tools/publisher.mjs keys');
  return keys;
}

// ---------------------------------------------------------------- the list

/** Neither through a link, nor waiting at something that only looks like a file. */
function readOrdinary(file: string): { text: string; mode: number } {
  if (!lstatSync(file).isFile()) throw new Error('not an ordinary file');
  // Windows has neither of the two, and there the look before has to do.
  const open = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = openSync(file, open);
  try {
    const found = fstatSync(handle);
    if (!found.isFile()) throw new Error('not an ordinary file');
    return { text: readFileSync(handle, 'utf8'), mode: found.mode };
  } finally {
    closeSync(handle);
  }
}

export function readList(root: string): unknown[] {
  const file = path.join(root, VERSIONS_FILE);
  if (!lstatSync(file, { throwIfNoEntry: false })) return [];
  try {
    return VersionListSchema.parse(JSON.parse(readOrdinary(file).text)).lines;
  } catch {
    throw new Problem(`${file} is damaged. Please get it from GitHub again.`);
  }
}

/** Whoever has a line can write it in many ways, but can change nothing of what stands here. */
export const nameOf = ({ signatures, payloadType, payload }: Envelope): string =>
  [signatures[0]!.keyid, payloadType, payload].join();
export const once = (lines: readonly Envelope[]): Envelope[] => [
  ...new Map(lines.map((line) => [nameOf(line), line])).values(),
];

export interface WholeList {
  lines: Envelope[];
  /** Lines that stand only there may be missing, so the list in this folder must not be replaced by this one. */
  noGitHub: boolean;
  noBoard: boolean;
}

/**
 * The list at GitHub and the one of the board, because every computer takes versions from both. Then what stands only in
 * this folder because it was not pushed yet, and what was signed on this computer. Strangers can write into the first
 * ones, so only what we signed stays.
 */
export async function wholeList(world: World, signedHere: readonly Envelope[]): Promise<WholeList> {
  const { talk, older, board } = world;
  const [atGitHub, atBoard] = await Promise.all([fromGitHub(world), fromBoard(world)]);
  const { there, noGitHub } = atGitHub;
  const noBoard = Boolean(board) && atBoard === null;
  const missing = 'so lines that stand only there are missing here.';
  if (there === null) talk.say(`GitHub gave out no ${VERSIONS_FILE}, ${missing}`, '');
  if (noBoard) talk.say(`The board did not answer, ${missing}`, '');
  const found = [...(there?.lines ?? []), ...(atBoard ?? []), ...inFolder(world)];
  const keys = [knownKeys(world), older].flatMap((one) => (one ? [one.daily, one.paper] : []));
  const all = once([...(await signedBy(found, keys)), ...signedHere]);
  const strange = strangeIn(found, all);
  if (strange > 0)
    talk.say(
      `In the lists at GitHub, at the board or in this folder, ${strange} lines have no signature of yours. They are left out.`,
      '',
    );
  return { lines: all, noGitHub, noBoard };
}

/** When GitHub says that there is no such file, nothing is missing: before the first version there is none. */
async function fromGitHub({
  fetch,
}: World): Promise<{ there: { lines: unknown[] } | null; noGitHub: boolean }> {
  let status = 0;
  const watched: typeof globalThis.fetch = async (input, init) => {
    const response = await fetch(input, init);
    status = response.status;
    return response;
  };
  try {
    return { there: await fetchList({ fetch: watched, project: ourProject() }), noGitHub: false };
  } catch {
    return { there: null, noGitHub: status !== 404 };
  }
}

function inFolder({ root, talk }: World): unknown[] {
  try {
    return readList(root);
  } catch {
    talk.say(`The ${VERSIONS_FILE} in this folder is damaged, so it is written anew.`, '');
    return [];
  }
}

async function signedBy(lines: readonly unknown[], keys: readonly string[]): Promise<Envelope[]> {
  const byId = new Map(await Promise.all(keys.map(async (key) => [await deviceIdOf(key), key] as const)));
  const checked = lines.map(async (one) => {
    const line = AnyLineSchema.safeParse(one).data;
    const key = line && byId.get(line.signatures[0]!.keyid);
    return key && (await openEnvelope(line, line.payloadType, key)) !== null ? [line] : [];
  });
  return (await Promise.all(checked)).flat();
}

const strangeIn = (found: readonly unknown[], ours: readonly Envelope[]): number => {
  const known = new Set(ours.map(({ payload }) => payload));
  const strange = found.filter((line) => !known.has((line as Partial<Envelope> | null)?.payload ?? ''));
  return new Set(strange.map((line) => JSON.stringify(line))).size;
};

/** `first` stays when there is no room for everything: somebody with a stolen key can sign as much as they like. */
export function writeList(root: string, all: readonly Envelope[], first: readonly Envelope[]): void {
  const lines = all.length > MOST_LINES ? once([...first, ...all]).slice(0, MOST_LINES) : all;
  const file = path.join(root, VERSIONS_FILE);
  // A new file takes its place in one step, so the list is never missing or half written. The step replaces a link
  // itself and never writes through it, which could lead to any file of this person.
  const next = `${file}.${randomBytes(8).toString('hex')}.new`;
  const open = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const handle = openSync(next, open);
  try {
    try {
      writeFileSync(handle, `${JSON.stringify({ lines }, null, 2)}\n`);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(next, file);
  } finally {
    rmSync(next, { force: true });
  }
}

export const PLUGIN_FILE = '.claude-plugin/marketplace.json';

/** Whoever installs the plugin gets the version that this file names. False when it is not in this folder. */
export function offerVersion(root: string, version: string): boolean {
  const file = path.join(root, PLUGIN_FILE);
  // A link could lead to a private file, and what stands in that one would be pushed next.
  if (!existsSync(file) || realpathSync(file) !== path.join(realpathSync(root), PLUGIN_FILE)) return false;
  let old: { text: string; mode: number };
  try {
    old = readOrdinary(file);
  } catch {
    return false;
  }
  // A new file takes its place, so nothing is written through a link that appears in the meantime.
  const next = `${file}.${process.pid}.new`;
  rmSync(next, { force: true });
  const handle = openSync(next, 'wx');
  try {
    fchmodSync(handle, old.mode);
    writeFileSync(handle, old.text.replace(/(?<="version": ")[^"]*/, version));
  } finally {
    closeSync(handle);
  }
  renameSync(next, file);
  return true;
}

/** What counts today. Of the two keys before these only the paper, because the other one may have been stolen. */
export async function readFor(world: World, list: readonly unknown[]): Promise<KnownVersions[]> {
  const before = world.older && { daily: world.older.paper, paper: world.older.paper };
  const all = [knownKeys(world), ...(before ? [before] : [])];
  return Promise.all(all.map((keys) => readLines(list, keys)));
}

/** Names of files come from the project, and a terminal obeys some signs. */
export const listed = (names: readonly string[], most = 30): string[] => [
  ...names.slice(0, most).map((name) => `  ${name.replace(/[^\w@./+-]/g, '?')}`),
  ...(names.length > most ? [`  and ${names.length - most} more`] : []),
];
