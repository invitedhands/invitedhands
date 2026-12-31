import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { mkdir, open, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { CommitSchema } from '@invitedhands/protocol/basics';
import { compareVersions, VersionSchema } from '@invitedhands/protocol/versions';
import { z } from 'zod';
import { accountHome, type ProgramPaths, programPaths } from '../platform/index.ts';
import { ensurePrivateDir, lstatOrNull, readPrivate, replaceFile, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import { type OwnPackage, START } from './on-disk.ts';
import { fingerprint } from './package.ts';

/**
 * A folder of our own for the program that the timer starts. Where npm or an assistant puts a program is no place for
 * that: it moves with every version. `start.mjs` reads what is written here, so an older copy of that file has to
 * understand it for ever.
 */

/** `which.json`. `start.mjs` needs only the version. */
const WhichSchema = z.object({
  version: VersionSchema,
  /** Of all files of the package, without the libraries. */
  package: z.string(),
  /**
   * Out of its signed line, so that the next version can be compared with it. Null until that line is known. It stays
   * here, because after a theft the key that signed the line counts no more.
   */
  commit: CommitSchema.nullable().catch(null),
  /** Conversations that are still open may run from it. */
  before: VersionSchema.nullable(),
});
export type Which = z.infer<typeof WhichSchema>;

/** A version, or one that is not finished or on its way out. Nothing else in the folder is ours. */
const FOLDER = /^(?:\d{1,6}\.\d{1,6}\.\d{1,6}|(?:new|old)-[0-9a-f]{12})$/;
/** With what a crash can leave of them. */
const FILE = /^(?:place\.lock|(?:which\.json|from\.json|start\.mjs)(?:\.\d+-[0-9a-f]{12}\.tmp)?)$/;
/** Twelve signs: the process that makes it, and chance. */
const passing = (kind: 'new' | 'old'): string =>
  `${kind}-${process.pid.toString(16).padStart(8, '0')}${randomBytes(2).toString('hex')}`;

/** A folder that another process is writing or trying right now. After a crash, nobody has its number any more. */
function isInUse(name: string): boolean {
  if (!name.startsWith('new-')) return false;
  try {
    return process.kill(Number.parseInt(name.slice(4, 12), 16), 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class ProgramPlace {
  readonly paths: ProgramPaths;

  constructor(paths: ProgramPaths) {
    this.paths = paths;
  }

  /** The version that the timer starts. Null when there is none, or not a complete one. */
  get current(): Which | null {
    if (!lstatOrNull(this.paths.folder)) return null;
    const parsed = WhichSchema.safeParse(parse(readOrNull(this.paths.which)));
    if (!parsed.success || !existsSync(path.join(this.folderOf(parsed.data.version), START))) return null;
    return parsed.data;
  }

  folderOf(version: string): string {
    return path.join(this.paths.folder, VersionSchema.parse(version));
  }

  /**
   * Writes a version completely before anything points to it, so whoever starts the program at the same moment gets the
   * old one or the new one, and never a half. `isGood` looks at the finished folder. When it says no, nothing changed.
   * That takes a while, and when somebody put a newer version here meanwhile, that one stays. Returns whether this
   * version counts now.
   */
  async put(
    made: OwnPackage,
    {
      commit = null,
      isGood = async () => true,
    }: { commit?: string | null; isGood?: (folder: string) => Promise<boolean> } = {},
  ): Promise<boolean> {
    const { folder, start } = this.paths;
    const starts = made.files.get(START);
    if (!starts) throw new Error(`${START} is missing`);
    ensurePrivateDir(path.dirname(folder));
    ensurePrivateDir(folder);
    const target = this.folderOf(made.version);
    const fresh = path.join(folder, passing('new'));
    try {
      await writeWhole(fresh, made);
      if (!(await isGood(fresh))) return false;
      // Nobody else may come between the look at what counts and the change of it, or an older one could win.
      return this.#locked(() => {
        const before = this.current;
        if (before && compareVersions(before.version, made.version) > 0) return false;
        if (lstatOrNull(target)) replaceFile(target, path.join(folder, passing('old')));
        replaceFile(fresh, target);
        writePrivate(start, new TextDecoder().decode(starts));
        this.#point({
          version: made.version,
          package: fingerprint(made.files),
          commit,
          before: before?.version === made.version ? before.before : (before?.version ?? null),
        });
        return true;
      });
    } finally {
      rmSync(fresh, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  /** Short and without a wait inside, so that it also works twice in one process. */
  #locked<T>(body: () => T): T {
    return withLock(path.join(this.paths.folder, 'place.lock'), body);
  }

  /** What the signed line says about the version that is here. */
  rememberCommit(commit: string): void {
    if (!this.current) return;
    this.#locked(() => {
      const { current } = this;
      if (current && current.commit !== commit) this.#point({ ...current, commit });
    });
  }

  #point(to: Which): void {
    writePrivate(this.paths.which, `${JSON.stringify(to, null, 2)}\n`);
  }

  /**
   * Only while the lock for work is held. A job loads some of its parts when it needs them, and breaks when they are
   * gone. The version before the current one stays, because a conversation can still use it.
   */
  tidy(): void {
    if (!this.current) return;
    this.#locked(() => {
      const { current } = this;
      if (!current) return;
      for (const name of this.#own('folders'))
        if (name !== current.version && name !== current.before && !isInUse(name)) this.#remove(name);
    });
  }

  get exists(): boolean {
    return lstatOrNull(this.paths.folder) !== null;
  }

  /** Everything of ours. What else lies there stays, and so does the folder then. */
  remove(): void {
    if (!this.exists) return;
    // First the files, so that nothing starts from a half.
    for (const name of [...this.#own('files'), ...this.#own('folders')]) this.#remove(name);
    if (readdirSync(this.paths.folder).length === 0) rmdirSync(this.paths.folder);
  }

  #own(kind: 'files' | 'folders'): string[] {
    // Refuses a link in place of the folder.
    ensurePrivateDir(this.paths.folder);
    return readdirSync(this.paths.folder, { withFileTypes: true })
      .filter((entry) =>
        kind === 'files'
          ? entry.isFile() && FILE.test(entry.name)
          : entry.isDirectory() && FOLDER.test(entry.name),
      )
      .map(({ name }) => name);
  }

  #remove(name: string): void {
    rmSync(path.join(this.paths.folder, name), { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The place on this computer, or null where the account has no home folder. */
export function placeHere(): ProgramPlace | null {
  const home = accountHome();
  return home === null ? null : new ProgramPlace(programPaths(process.platform, home));
}

/**
 * After the person said yes to the background. A version that is there already stays when it is the same or a newer one:
 * it was checked, and nobody checked the one that runs now.
 */
export async function settle(place: ProgramPlace, own: OwnPackage): Promise<void> {
  const { current } = place;
  if (current && compareVersions(current.version, own.version) >= 0) return;
  await place.put(own);
}

/** A link, a folder or a file that nobody may read in its place names no version. */
function readOrNull(file: string): string | null {
  try {
    return readPrivate(file);
  } catch {
    return null;
  }
}

function parse(text: string | null): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return null;
  }
}

/** Every file reaches the disk before the folder gets its name. After a power failure, half a program would be worse. */
export async function writeWhole(
  folder: string,
  made: Pick<OwnPackage, 'files' | 'libraries'>,
): Promise<void> {
  const files = [
    ...made.files,
    ...[...made.libraries].flatMap(([name, all]) =>
      [...all].map(([file, bytes]) => [`node_modules/${name}/${file}`, bytes] as const),
    ),
  ];
  const folders = new Set(files.map(([name]) => path.join(folder, path.dirname(name))));
  for (const one of folders) await mkdir(one, { recursive: true, mode: 0o700 });
  const waiting = [...files];
  const writer = async (): Promise<void> => {
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const file = await open(path.join(folder, next[0]), 'wx', 0o600);
      try {
        await file.writeFile(next[1]);
        await file.sync();
      } finally {
        await file.close();
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, writer));
}

/** On Windows, a virus scanner that reads the new files keeps the folder from getting its name for a moment. */
export async function move(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const busy = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (process.platform !== 'win32' || !busy || attempt === 8) throw error;
      await wait(50 * attempt);
    }
  }
}
