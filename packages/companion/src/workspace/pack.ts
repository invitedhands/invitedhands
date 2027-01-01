import { createHash } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';
import { WorkspaceError } from './files.ts';

/**
 * Reads the format in which Git sends the content of a repository. Every object gets the name that is calculated from
 * its content here. So whoever looks something up by its name has that very content, whoever sent it.
 *
 * https://git-scm.com/docs/gitformat-pack
 */

type GitKind = 'commit' | 'tree' | 'blob' | 'tag';
export interface GitObject {
  kind: GitKind;
  data: Buffer;
}
export type GitObjects = ReadonlyMap<string, GitObject>;

interface PackLimits {
  objects: number;
  /** For each object, after it was unpacked. */
  object_bytes: number;
  /** For all of them together. */
  unpacked_bytes: number;
  /** Counts them across several packs, when `unpacked_bytes` is meant for all of these. */
  tally?: { bytes: number };
}

const KINDS: Record<number, GitKind> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };
/** The object is written as what is different from one that comes before it, so many bytes back. */
const FROM_OFFSET = 6;
const ID_BYTES = 20;

const broken = (what: string): WorkspaceError => new WorkspaceError(`the download cannot be read: ${what}`);
const nameOf = ({ kind, data }: GitObject): string =>
  createHash('sha1').update(`${kind} ${data.length}\0`).update(data).digest('hex');

/** Reads bytes one after the other. Behind the end there is nothing. */
class Bytes {
  readonly #bytes: Buffer;
  at: number;
  constructor(bytes: Buffer, at = 0) {
    this.#bytes = bytes;
    this.at = at;
  }
  get over(): boolean {
    return this.at >= this.#bytes.length;
  }
  next(): number {
    const byte = this.#bytes[this.at++];
    if (byte === undefined) throw broken('it ends too early');
    return byte;
  }
  /** Seven bits in each byte, the lowest first. */
  size(first = 0, factor = 1): number {
    let value = first;
    for (let more = true; more; factor *= 128) {
      const byte = this.next();
      value += (byte & 127) * factor;
      more = byte > 127;
      if (value > Number.MAX_SAFE_INTEGER / 256) throw broken('a size is impossible');
    }
    return value;
  }
}

/** Not on the thread for so long that nothing else in this program gets a turn. */
const LONGEST_MS = 50;

export async function readPack(
  pack: Buffer,
  limits: PackLimits,
  signal?: AbortSignal | undefined,
): Promise<GitObjects> {
  const end = pack.length - ID_BYTES;
  if (end < 12 || pack.toString('latin1', 0, 4) !== 'PACK' || pack.readUInt32BE(4) !== 2)
    throw broken('it is no pack of version 2');
  if (createHash('sha1').update(pack.subarray(0, end)).digest('hex') !== pack.toString('hex', end))
    throw broken('its checksum is wrong');
  const count = pack.readUInt32BE(8);
  if (count > limits.objects)
    throw new WorkspaceError(`the repository has more than ${limits.objects} parts`);

  const byName = new Map<string, GitObject>();
  const byPlace = new Map<number, GitObject>();
  // Without the checksum, which could look like one more part.
  const parts = pack.subarray(0, end);
  const input = new Bytes(parts, 12);
  const tally = limits.tally ?? { bytes: 0 };
  const room = (size: number): number => {
    if (size > limits.object_bytes)
      throw new WorkspaceError(`a part has more than ${limits.object_bytes} bytes`);
    tally.bytes += size;
    if (tally.bytes > limits.unpacked_bytes)
      throw new WorkspaceError(
        `it has more than ${Math.floor(limits.unpacked_bytes / 2 ** 20)} MB in all, which is too much for this program`,
      );
    return size;
  };
  let since = performance.now();
  for (let index = 0; index < count; index++) {
    if (performance.now() - since > LONGEST_MS) {
      await breathe();
      signal?.throwIfAborted();
      since = performance.now();
    }
    const start = input.at;
    const first = input.next();
    const kind = (first >> 4) & 7;
    const size = first > 127 ? input.size(first & 15, 16) : first & 15;
    const base = kind === FROM_OFFSET ? byPlace.get(start - distance(input)) : null;
    const data = unpack(parts, input, room(size));
    const object = base === null ? { kind: KINDS[kind], data } : base && patched(base, data, room);
    // Everything else is a form that nobody asked for.
    if (object?.kind === undefined) throw broken('a part refers to something that is not there');
    const known = { kind: object.kind, data: object.data };
    byPlace.set(start, known);
    byName.set(nameOf(known), known);
  }
  if (input.at !== end) throw broken('something is left over');
  return byName;
}

/** How far back the other object begins. Every byte but the last counts one more, so that no number has two forms. */
function distance(input: Bytes): number {
  let byte = input.next();
  let value = byte & 127;
  while (byte > 127) {
    byte = input.next();
    value = (value + 1) * 128 + (byte & 127);
    if (value > Number.MAX_SAFE_INTEGER / 256) throw broken('a distance is impossible');
  }
  return value;
}

interface Inflated {
  buffer: Buffer;
  engine: { bytesWritten: number };
}

function unpack(pack: Buffer, input: Bytes, size: number): Buffer {
  let inflated: Inflated;
  try {
    // With `info` the answer also says how much was read. One byte more, so that a longer content is noticed.
    inflated = inflateSync(pack.subarray(input.at), {
      info: true,
      maxOutputLength: size + 1,
      chunkSize: Math.max(64, size + 1),
    }) as unknown as Inflated;
  } catch {
    throw broken('a part is damaged');
  }
  if (inflated.buffer.length !== size) throw broken('a part has another size than it says');
  input.at += inflated.engine.bytesWritten;
  return inflated.buffer;
}

/** Puts an object together from pieces of another one and new bytes. */
function patched(base: GitObject, steps: Buffer, room: (size: number) => number): GitObject {
  const input = new Bytes(steps);
  if (input.size() !== base.data.length) throw broken('a part does not fit to the one before');
  const data = Buffer.allocUnsafe(room(input.size()));
  let to = 0;
  while (!input.over) {
    const step = input.next();
    if (step === 0) throw broken('a step is unknown');
    let from = 0;
    let length = step;
    if (step > 127) {
      length = 0;
      for (let bit = 0; bit < 4; bit++) if (step & (1 << bit)) from += input.next() * 2 ** (8 * bit);
      for (let bit = 0; bit < 3; bit++) if (step & (16 << bit)) length += input.next() * 2 ** (8 * bit);
      length ||= 0x10000;
    }
    const source = step > 127 ? base.data : steps;
    if (step <= 127) from = input.at;
    if (from + length > source.length || to + length > data.length) throw broken('a step leads outside');
    source.copy(data, to, from, from + length);
    if (step <= 127) input.at += length;
    to += length;
  }
  // Without this, bytes that nobody wrote could be in there.
  if (to !== data.length) throw broken('a part is not complete');
  return { kind: base.kind, data };
}
