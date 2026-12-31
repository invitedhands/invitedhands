import { constants, type Stats } from 'node:fs';
import { chmod, lstat, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** File access that never follows a link and never leaves the directory it was given. */

/** Something is wrong with the files or with their names. Trouble of this computer keeps the error of the system. */
export class WorkspaceError extends Error {}

export interface TreeEntry {
  size: number;
  executable: boolean;
}

export interface TreeWalk {
  files: Map<string, TreeEntry>;
}

export const TREE_LIMITS = { files: 20_000, file_bytes: 10 * 1024 * 1024, total_bytes: 400 * 1024 * 1024 };

/** Null when nothing has this path, also when a folder on the way to it is missing. */
const lstatOrNull = async (path: string): Promise<Stats | null> => {
  try {
    return await lstat(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
};

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Exact text of a file, or null when it is binary or not valid UTF-8. */
export function asText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

function kindOf(stats: Stats): string {
  if (stats.isSymbolicLink()) return 'a symbolic link';
  if (stats.isFIFO()) return 'a named pipe';
  if (stats.isSocket()) return 'a socket';
  if (stats.isBlockDevice() || stats.isCharacterDevice()) return 'a device';
  return 'not a regular file';
}

/** Fails when any directory between `root` and `path` is missing, a link or a file. */
async function checkParents(root: string, path: string): Promise<void> {
  const parts = path.split('/').slice(0, -1);
  let current = root;
  for (const part of ['', ...parts]) {
    if (part !== '') current = join(current, part);
    const stats = await lstatOrNull(current);
    if (!stats?.isDirectory()) throw new WorkspaceError(`${path}: parent is not a plain directory`);
  }
}

/**
 * Windows cannot refuse to follow a link when a file is opened: `O_NOFOLLOW` does not exist there and counts as
 * nothing. So it is looked at first. Between the two looks only this person's own programs could swap the file, because
 * our folders are private. There are no named pipes in folders there, so `O_NONBLOCK` is not missed.
 */
async function refuseLink(root: string, path: string): Promise<void> {
  if (constants.O_NOFOLLOW || !(await lstatOrNull(join(root, path)))?.isSymbolicLink()) return;
  throw new WorkspaceError(`${path}: is a symbolic link`);
}

export async function readRegular(
  root: string,
  path: string,
  maxBytes: number = TREE_LIMITS.file_bytes,
): Promise<Buffer> {
  await checkParents(root, path);
  await refuseLink(root, path);
  // Non-blocking, so that a named pipe swapped in at the last moment cannot hang us.
  const handle = await open(
    join(root, path),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new WorkspaceError(`${path}: is ${kindOf(stats)}`);
    if (stats.size > maxBytes) throw new WorkspaceError(`${path}: larger than ${maxBytes} bytes`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Windows refuses for a moment while a program that just ended, or a virus scanner, still has a file open. */
const PATIENT = { recursive: true, force: true, maxRetries: 5 } as const;

/** Deletes a tree even if something inside removed its own permissions. Links are unlinked, never followed. */
export async function removeTree(path: string): Promise<void> {
  try {
    await rm(path, PATIENT);
  } catch {
    await openUp(path);
    await rm(path, PATIENT);
  }
}

async function openUp(path: string): Promise<void> {
  const stats = await lstatOrNull(path);
  if (!stats?.isDirectory()) return;
  await chmod(path, 0o700);
  for (const name of await readdir(path, { encoding: 'buffer' })) {
    await openUp(join(path, name.toString('utf8')));
  }
}
