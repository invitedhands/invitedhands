import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { lstatOrNull } from '../state/files.ts';

/**
 * Read-only access to the one directory a person named. No name from inside it can lead out: every step is checked
 * for links, and a file that is a link is skipped instead of followed.
 */

export type FileRead =
  | { ok: true; text: string }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'refused'; why: string };

/** The first `most` bytes of the file, or all of it when it is shorter. */
function readUpTo(fd: number, most: number): Buffer {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < most) {
    const chunk = Buffer.allocUnsafe(Math.min(most - length, 64 * 1024));
    const read = readSync(fd, chunk);
    if (read === 0) break;
    chunks.push(chunk.subarray(0, read));
    length += read;
  }
  return Buffer.concat(chunks, length);
}

export class Folder {
  readonly root: string;

  constructor(named: string) {
    this.root = realpathSync(named);
    if (!lstatOrNull(this.root)?.isDirectory()) throw new Error(`${named} is not a directory`);
  }

  read(relative: string, maxBytes: number): FileRead {
    const parts = relative.split('/');
    if (parts.some((part) => part === '' || part === '.' || part === '..' || /[\\\0:]/.test(part))) {
      return { ok: false, reason: 'refused', why: 'the path leads outside the folder' };
    }
    let current = this.root;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const stats = lstatOrNull(current);
      if (!stats) return { ok: false, reason: 'missing' };
      if (stats.isSymbolicLink()) return { ok: false, reason: 'refused', why: 'it is a symbolic link' };
      const last = index === parts.length - 1;
      if (last ? !stats.isFile() : !stats.isDirectory()) {
        return { ok: false, reason: 'refused', why: 'it is not a regular file' };
      }
      if (last && stats.size > maxBytes) return { ok: false, reason: 'refused', why: 'it is too large' };
    }
    try {
      const fd = openSync(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        if (!fstatSync(fd).isFile()) return { ok: false, reason: 'refused', why: 'it is not a regular file' };
        // It can have grown since its size was looked at.
        const bytes = readUpTo(fd, maxBytes + 1);
        if (bytes.length > maxBytes) return { ok: false, reason: 'refused', why: 'it is too large' };
        return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } finally {
        closeSync(fd);
      }
    } catch {
      return { ok: false, reason: 'refused', why: 'it could not be read as text' };
    }
  }
}
