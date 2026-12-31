import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/** File access for our own private directories: owner-only, atomic, and never through a symbolic link. */

const posix = process.platform !== 'win32';
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export class StateError extends Error {}

export function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function assertOwned(stats: Stats, target: string): void {
  if (posix && process.getuid && stats.uid !== process.getuid()) {
    throw new StateError(`${target} belongs to another user. Nothing was read or changed.`);
  }
}

/** Creates or verifies a directory of ours. Parents such as ~/.config may be links; ours may not. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(path.dirname(dir), { recursive: true });
  if (!lstatOrNull(dir)) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stats = lstatSync(dir);
  if (stats.isSymbolicLink()) throw new StateError(`${dir} is a symbolic link. Remove it and try again.`);
  if (!stats.isDirectory()) throw new StateError(`${dir} exists and is not a directory.`);
  assertOwned(stats, dir);
  if (posix && (stats.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Refuses anything that is not a regular file of ours. Null when it does not exist. */
export function checkPrivateFile(target: string): Stats | null {
  const stats = lstatOrNull(target);
  if (!stats) return null;
  if (stats.isSymbolicLink()) throw new StateError(`${target} is a symbolic link. Remove it and try again.`);
  if (!stats.isFile()) throw new StateError(`${target} is not a regular file.`);
  assertOwned(stats, target);
  return stats;
}

export function readPrivate(target: string, maxBytes = 1024 * 1024): string | null {
  if (!checkPrivateFile(target)) return null;
  const fd = openSync(target, constants.O_RDONLY | NOFOLLOW);
  try {
    const size = fstatSync(fd).size;
    if (size > maxBytes) throw new StateError(`${target} is larger than expected (${size} bytes).`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** On Windows, a virus scanner that reads the old file keeps it from being replaced for a moment. */
export function replaceFile(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const busy = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (posix || !busy || attempt === 6) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt);
    }
  }
}

/** Writes a new file next to the target and renames it, so a crash leaves either the old text or the new. */
export function writePrivate(target: string, text: string): void {
  checkPrivateFile(target);
  const temporary = `${target}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(temporary);
    throw error;
  }
  closeSync(fd);
  try {
    replaceFile(temporary, target);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

export function appendPrivate(target: string, text: string): void {
  checkPrivateFile(target);
  const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Makes sure an empty owner-only file exists, for libraries that would otherwise create it with looser rights. */
export function touchPrivate(target: string): void {
  if (checkPrivateFile(target)) return;
  closeSync(openSync(target, constants.O_WRONLY | constants.O_CREAT | NOFOLLOW, 0o600));
}

export function removePrivate(target: string): boolean {
  if (!lstatOrNull(target)) return false;
  // unlink removes a link itself, never what it points to.
  unlinkSync(target);
  return true;
}

/** Permission bits that let somebody else read the file, or 0. Always 0 where the platform has no such bits. */
export function exposedBits(stats: Stats): number {
  return posix ? stats.mode & 0o077 : 0;
}
