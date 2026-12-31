import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import path from 'node:path';
import { constants, inflateSync } from 'node:zlib';
import type { Folder } from '../discovery/folder.ts';
import { lstatOrNull } from '../state/files.ts';

/**
 * Reads the messages of the last commits straight from `.git`. Git itself is not started: a repository's own settings
 * can name programs that Git then runs. Anything unusual, such as a worktree or a SHA-256 repository, gives no commits.
 */

const HASH = /^[0-9a-f]{40}$/;
const COMMIT = 1;
const OFFSET_DELTA = 6;
const REFERENCE_DELTA = 7;
/** Commits are small. A larger one is skipped. */
const OBJECT_BYTES = 256 * 1024;
const MAX_CHAIN = 60;
const MAX_PACKS = 200;

export interface Commit {
  parents: string[];
  message: string;
}

class Pack {
  readonly #index: number;
  readonly #data: number;
  readonly #count: number;
  readonly #size: number;

  constructor(file: string) {
    this.#index = openSync(`${file}.idx`, 'r');
    try {
      this.#data = openSync(`${file}.pack`, 'r');
    } catch (error) {
      closeSync(this.#index);
      throw error;
    }
    this.#size = fstatSync(this.#data).size;
    const header = this.#at(this.#index, 0, 8);
    const version2 = header.readUInt32BE(0) === 0xff744f63 && header.readUInt32BE(4) === 2;
    this.#count = version2 ? this.#at(this.#index, 8 + 255 * 4, 4).readUInt32BE(0) : 0;
  }

  close(): void {
    closeSync(this.#index);
    closeSync(this.#data);
  }

  #at(file: number, position: number, length: number): Buffer {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, readSync(file, buffer, 0, length, position));
  }

  offsetOf(hash: string): number | null {
    const wanted = Buffer.from(hash, 'hex');
    const first = wanted[0]!;
    const fan = (byte: number): number => this.#at(this.#index, 8 + byte * 4, 4).readUInt32BE(0);
    if (this.#count === 0) return null;
    let low = first === 0 ? 0 : fan(first - 1);
    let high = fan(first);
    const names = 8 + 256 * 4;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const order = this.#at(this.#index, names + middle * 20, 20).compare(wanted);
      if (order === 0) return this.#offset(names, middle);
      if (order < 0) low = middle + 1;
      else high = middle;
    }
    return null;
  }

  #offset(names: number, entry: number): number | null {
    const offsets = names + this.#count * 24;
    const short = this.#at(this.#index, offsets + entry * 4, 4).readUInt32BE(0);
    if (short < 2 ** 31) return short;
    const long = this.#at(this.#index, offsets + this.#count * 4 + (short - 2 ** 31) * 8, 8);
    return Number(long.readBigUInt64BE(0));
  }

  read(offset: number, byHash: (hash: string) => Buffer | null, chain = 0): Buffer | null {
    if (chain > MAX_CHAIN || offset < 12 || offset >= this.#size) return null;
    const bytes = this.#at(this.#data, offset, OBJECT_BYTES);
    let at = 0;
    let byte = bytes[at++]!;
    const type = (byte >> 4) & 7;
    let size = byte & 15;
    for (let shift = 4; byte & 0x80; shift += 7) {
      byte = bytes[at++]!;
      size += (byte & 0x7f) * 2 ** shift;
    }
    if (size > OBJECT_BYTES) return null;
    if (type === COMMIT) return inflate(bytes.subarray(at));
    let base: Buffer | null = null;
    if (type === OFFSET_DELTA) {
      byte = bytes[at++]!;
      let back = byte & 0x7f;
      while (byte & 0x80) {
        byte = bytes[at++]!;
        back = (back + 1) * 128 + (byte & 0x7f);
      }
      base = this.read(offset - back, byHash, chain + 1);
    } else if (type === REFERENCE_DELTA) {
      base = byHash(bytes.subarray(at, at + 20).toString('hex'));
      at += 20;
    }
    return base && applyDelta(base, inflate(bytes.subarray(at)));
  }
}

const inflate = (bytes: Uint8Array): Buffer =>
  inflateSync(bytes, { maxOutputLength: OBJECT_BYTES, finishFlush: constants.Z_SYNC_FLUSH });

function applyDelta(base: Buffer, delta: Buffer): Buffer | null {
  let at = 0;
  const size = (): number => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = delta[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
    }
  };
  if (size() !== base.length) return null;
  const length = size();
  if (length > OBJECT_BYTES) return null;
  const parts: Buffer[] = [];
  let written = 0;
  while (at < delta.length && written <= length) {
    const code = delta[at++]!;
    let part: Buffer;
    if (code & 0x80) {
      let from = 0;
      let count = 0;
      for (let i = 0; i < 4; i++) if (code & (1 << i)) from += delta[at++]! * 2 ** (8 * i);
      for (let i = 0; i < 3; i++) if (code & (16 << i)) count += delta[at++]! * 2 ** (8 * i);
      part = base.subarray(from, from + (count || 0x10000));
    } else {
      part = delta.subarray(at, at + code);
      at += code;
      if (code === 0) return null;
    }
    parts.push(part);
    written += part.length;
  }
  return written === length ? Buffer.concat(parts) : null;
}

function parseCommit(bytes: Buffer): Commit | null {
  const text = bytes.toString('utf8');
  const end = text.indexOf('\n\n');
  if (end < 0) return null;
  const parents = [...text.slice(0, end).matchAll(/^parent ([0-9a-f]{40})$/gm)].map((match) => match[1]!);
  return { parents, message: text.slice(end + 2) };
}

/** The last commits on the checked-out branch along the first parent, newest first. */
export function lastCommits(folder: Folder, count: number, late: () => boolean): Commit[] {
  const packs: Pack[] = [];
  try {
    const head = headCommit(folder);
    if (!head) return [];
    const store = path.join(folder.root, '.git/objects');
    if (!isFolder(store)) return [];
    const packFolder = path.join(store, 'pack');
    const names = isFolder(packFolder) ? readdirSync(packFolder) : [];
    for (const name of names.filter((item) => /^pack-[0-9a-f]{40}\.idx$/.test(item)).slice(0, MAX_PACKS)) {
      const file = path.join(packFolder, name.slice(0, -4));
      if (lstatOrNull(`${file}.idx`)?.isFile() && lstatOrNull(`${file}.pack`)?.isFile())
        packs.push(new Pack(file));
    }
    const read = (hash: string, chain = 0): Buffer | null => {
      if (chain > MAX_CHAIN) return null;
      const loose = path.join(store, hash.slice(0, 2), hash.slice(2));
      const stats = isFolder(path.dirname(loose)) ? lstatOrNull(loose) : null;
      if (stats?.isFile() && stats.size <= OBJECT_BYTES) {
        const object = inflate(readAll(loose, stats.size));
        return object.subarray(0, 7).toString() === 'commit ' ? object.subarray(object.indexOf(0) + 1) : null;
      }
      for (const pack of packs) {
        const offset = pack.offsetOf(hash);
        if (offset !== null) return pack.read(offset, (base) => read(base, chain + 1), chain);
      }
      return null;
    };
    const commits: Commit[] = [];
    let next: string | undefined = head;
    while (next && commits.length < count && !late()) {
      const bytes = read(next);
      const commit = bytes && parseCommit(bytes);
      if (!commit) break;
      commits.push(commit);
      next = commit.parents[0];
    }
    return commits;
  } catch {
    // A damaged or unknown store only costs the hint about titles.
    return [];
  } finally {
    for (const pack of packs) pack.close();
  }
}

const isFolder = (target: string): boolean => lstatOrNull(target)?.isDirectory() ?? false;

function readAll(file: string, size: number): Buffer {
  const descriptor = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(size);
    return buffer.subarray(0, readSync(descriptor, buffer, 0, size, 0));
  } finally {
    closeSync(descriptor);
  }
}

function headCommit(folder: Folder): string | null {
  const line = (file: string): string | null => {
    const read = folder.read(file, 4096);
    return read.ok ? read.text.trim() : null;
  };
  const head = line('.git/HEAD');
  if (head === null) return null;
  if (HASH.test(head)) return head;
  const ref = /^ref: (refs\/heads\/[\w./-]{1,200})$/.exec(head)?.[1];
  if (!ref) return null;
  const direct = line(`.git/${ref}`);
  if (direct !== null) return HASH.test(direct) ? direct : null;
  const packed = folder.read('.git/packed-refs', 4 * 1024 * 1024);
  if (!packed.ok) return null;
  const found = packed.text
    .split('\n')
    .find((item) => item.endsWith(` ${ref}`))
    ?.split(' ')[0];
  return found && HASH.test(found) ? found : null;
}
