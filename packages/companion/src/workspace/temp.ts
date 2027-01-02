import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { type Computer, folderIn, HERE } from '../platform/index.ts';
import { removeTree } from './files.ts';
import { lookAt, makePrivate, RIGHTS, type Rights } from './rights.ts';

/** Private temporary directories that are always removed, at the latest by the next run after a crash. */

const PREFIX = 'invitedhands-';
const MARKER = '.invitedhands-temp.json';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A folder in use says so again this often, so that it never looks left behind while its program runs. */
const STILL_HERE_MS = 60 * 60 * 1000;
const MarkerSchema = z.strictObject({ owner: z.literal('invitedhands'), pid: z.int(), created_at: z.int() });

const live = new Set<string>();
let exitHook = false;

export interface TempRoot {
  readonly path: string;
  /** Creates a private directory directly inside this one. */
  directory(name: string): Promise<string>;
  dispose(): Promise<void>;
}

export async function createTempRoot(base: string = tmpdir()): Promise<TempRoot> {
  // Resolved first: agents compare real paths, and /tmp is a link on macOS. `mkdtemp` creates mode 0700.
  const parent = await realpath(base);
  // At once and without waiting: a program that is stopped in between leaves a folder that no later run can remove.
  const path = mkdtempSync(join(parent, PREFIX));
  live.add(path);
  if (!exitHook) {
    exitHook = true;
    process.on('exit', () => {
      for (const item of live) {
        try {
          rmSync(item, { recursive: true, force: true });
        } catch {
          // The next run sweeps it.
        }
      }
    });
  }
  const marker = { owner: 'invitedhands', pid: process.pid, created_at: Date.now() };
  writeFileSync(join(path, MARKER), JSON.stringify(marker), { mode: 0o600, flag: 'wx' });
  const stillHere = setInterval(() => {
    try {
      // Only into the file that is there. A folder that is being removed gets nothing new.
      writeFileSync(join(path, MARKER), JSON.stringify({ ...marker, created_at: Date.now() }), {
        flag: 'r+',
      });
    } catch {
      // Gone, or busy for a moment.
    }
  }, STILL_HERE_MS);
  stillHere.unref();
  return {
    path,
    async directory(name) {
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new TypeError(`invalid directory name ${name}`);
      const child = join(path, name);
      await mkdir(child, { mode: 0o700 });
      return child;
    },
    async dispose() {
      try {
        await removeTree(path);
        live.delete(path);
        clearInterval(stillHere);
      } catch {
        // Finished work must not be lost over this. It is tried again when this program ends, and by the next run.
      }
    },
  };
}

/**
 * Where a folder lies whose whole path is told to others, as Claude Code does with the folder it starts in. The usual
 * place for temporary files can be inside of the person's own folder, on Windows always, and then has their name in it.
 */
export const namelessBase = (here: Computer = HERE): string =>
  // Every user of the computer may make folders there. On Windows ours is therefore closed to all others.
  here.platform === 'win32' ? (folderIn('PROGRAMDATA', here) ?? 'C:\\ProgramData') : '/tmp';

/** Why a program that shows others what is in its folder may not start in this one, or null. */
export async function whyNoStart(
  folder: string,
  home: string = homedir(),
  rights: Rights = RIGHTS,
): Promise<string | null> {
  // Looked at before the content, so that nobody else can add to it in between.
  if (rights.platform === 'win32' && !(await lookAt(folder, rights)).private)
    return 'other users of this computer may be able to change the folder in which it starts';
  if ((await readdir(folder)).length > 0) return 'the folder in which it starts is not empty';
  const way = relative(await realpath(folder), await realpath(home).catch(() => home));
  return way.startsWith('..') || isAbsolute(way)
    ? null
    : 'the home folder is inside of the folder in which it starts';
}

interface StartFolder {
  /** Empty, and nothing in the path tells who the person is. */
  readonly path: string;
  /** Creates another private directory next to it. */
  directory(name: string): Promise<string>;
  dispose(): Promise<void>;
}

export async function createStartFolder(rights: Rights = RIGHTS): Promise<StartFolder> {
  const outer = await createTempRoot(namelessBase());
  try {
    if (rights.platform === 'win32') {
      await makePrivate(outer.path, rights);
      // Whatever somebody else put there before it was closed. An assistant also reads the folders around its own.
      if ((await readdir(outer.path)).some((name) => name !== MARKER))
        throw new Error('something was put into the folder in which it starts');
    }
    const path = await outer.directory('project');
    const problem = await whyNoStart(path, homedir(), rights);
    if (problem !== null) throw new Error(problem);
    return { path, directory: outer.directory, dispose: outer.dispose };
  } catch (error) {
    await outer.dispose();
    throw error;
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes directories left behind by a crashed run. A directory qualifies only when it has our prefix, belongs to
 * this user, holds our marker file, and its owner is gone or it has not said for more than a day that it is in use.
 */
export async function sweepStaleRoots(
  base?: string,
  now = Date.now(),
  rights: Rights = RIGHTS,
): Promise<string[]> {
  if (base !== undefined) return sweep(base, now, rights);
  const bases = new Set([tmpdir(), namelessBase()]);
  // One that cannot be read has nothing of ours that we could remove.
  const removed = await Promise.all([...bases].map((place) => sweep(place, now, rights).catch(() => [])));
  return removed.flat();
}

async function sweep(base: string, now: number, rights: Rights): Promise<string[]> {
  const removed: string[] = [];
  const parent = await realpath(base);
  for (const name of await readdir(parent)) {
    if (!name.startsWith(PREFIX)) continue;
    const path = join(parent, name);
    if (live.has(path)) continue;
    try {
      // Windows has no such numbers. There it is asked below who owns what.
      const uid = rights.platform === 'win32' ? undefined : process.getuid?.();
      const directory = await lstat(path);
      const file = await lstat(join(path, MARKER));
      if (!directory.isDirectory() || !file.isFile() || file.size > 1000) continue;
      if (uid !== undefined && (directory.uid !== uid || file.uid !== uid)) continue;
      const marker = MarkerSchema.parse(JSON.parse(await readFile(join(path, MARKER), 'utf8')));
      if (isRunning(marker.pid) && now - marker.created_at < MAX_AGE_MS) continue;
      // Asked last, because asking takes a moment. A marker is only text that anybody can write.
      if (uid === undefined && !(await isOurs(path, rights))) continue;
      await removeTree(path);
      removed.push(path);
    } catch {
      // Without a readable marker there is no proof that it is ours, so it stays.
    }
  }
  return removed;
}

/** Neither the folder nor its marker is a link of any kind or belongs to somebody else. */
const isOurs = async (path: string, rights: Rights): Promise<boolean> =>
  (await lookAt(path, rights)).ours && (await lookAt(join(path, MARKER), rights)).ours;
