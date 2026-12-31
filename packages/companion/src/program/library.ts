import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { foldName, pathProblem } from '@invitedhands/protocol/basics';
import { z } from 'zod';
import { readCapped } from '../http.ts';
import { type Files, isFromNpm } from './package.ts';

/** Fetches one library from npm, exactly the one whose fingerprint stands in our source. Runs nothing of it. */

const LockSchema = z.object({
  packages: z.record(
    z.string(),
    z.object({ version: z.string(), resolved: z.string().optional(), integrity: z.string().optional() }),
  ),
});

export interface Library {
  name: string;
  version: string;
  resolved: string;
  integrity: string;
}

const LIMITS = { packed: 30 * 1024 * 1024, unpacked: 150 * 1024 * 1024, files: 20_000, ms: 120_000 };
const IN_LOCK = /^node_modules\/((?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*)$/;

/** Out of an `npm-shrinkwrap.json` of ours. */
export function librariesOf(lock: string): Library[] {
  const { packages } = LockSchema.parse(JSON.parse(lock));
  return Object.entries(packages).flatMap(([place, { version, resolved = '', integrity = '' }]) => {
    if (place === '') return [];
    const name = IN_LOCK.exec(place)?.[1];
    if (!name || !isFromNpm(name, version, resolved, integrity))
      throw new Error(`${place} has no fingerprint, or does not come from npm`);
    return [{ name, version, resolved, integrity }];
  });
}

export async function fetchLibrary(fetcher: typeof fetch, library: Library): Promise<Files> {
  const response = await fetcher(library.resolved, {
    redirect: 'error',
    signal: AbortSignal.timeout(LIMITS.ms),
  });
  if (response.status !== 200) throw new Error(`npm did not give out ${library.name}`);
  const packed = await readCapped(response, LIMITS.packed);
  if (`sha512-${createHash('sha512').update(packed).digest('base64')}` !== library.integrity)
    throw new Error(`${library.name} at npm is not the one that our source names`);
  return unpack(gunzipSync(packed, { maxOutputLength: LIMITS.unpacked }));
}

const BLOCK = 512;

/** Reads a `.tar` of npm: ordinary files below one folder. Everything else in it stops this. */
export function unpack(tar: Buffer): Files {
  const files = new Map<string, Uint8Array>();
  const places = new Map<string, Place>();
  let top: string | null = null;
  /** What the line before says about the next entry. */
  let extended: Extended | null = null;
  for (let at = 0; ; ) {
    const head = tar.subarray(at, at + BLOCK);
    // Two empty blocks end an archive. Without them, a part of it may be missing.
    if (head.length === BLOCK && head.every((byte) => byte === 0)) {
      const next = tar.subarray(at + BLOCK, at + 2 * BLOCK);
      if (next.length === BLOCK && next.every((byte) => byte === 0) && !extended) return files;
    }
    if (head.length < BLOCK || head.every((byte) => byte === 0)) throw new Error('an archive is damaged');
    // Cut exactly as npm does: after a line break, what follows the first NUL stays, and is then refused.
    const field = (from: number, length: number): string =>
      head.toString('utf8', from, from + length).replace(/\0.*/, '');
    // npm skips a header with a wrong sum, and would install other files than we read.
    if (!sumIsRight(head)) throw new Error('an archive is damaged');
    const magic = head.toString('latin1', 257, 263);
    if (magic !== 'ustar\0' && magic !== 'ustar ') throw new Error('an archive is damaged');
    const octal = field(124, 12).trim() || '0';
    const size = /^[0-7]+$/.test(octal) ? Number.parseInt(octal, 8) : Number.NaN;
    const end = at + BLOCK + size;
    if (!Number.isSafeInteger(size) || size < 0 || end > tar.length) throw new Error('an archive is damaged');
    const data = tar.subarray(at + BLOCK, end);
    const kind = field(156, 1) || '0';
    at = at + BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    // A `g` would change every entry after it, and npm writes none.
    if (kind === 'g') throw new Error('an archive holds something odd: facts for all of it');
    if (kind === 'x') {
      if (extended) throw new Error('an archive is damaged');
      extended = extendedIn(data);
      continue;
    }
    // Other readers take the size from the line before, and none for a folder. They would see other files.
    if ((extended?.size ?? size) !== size || (kind === '5' && size !== 0))
      throw new Error('an archive holds something odd: two sizes for one entry');
    const prefix = field(345, 155);
    // npm puts this before the name only after exactly these eight bytes.
    if (prefix && head.toString('latin1', 257, 265) !== 'ustar\u000000')
      throw new Error('an archive holds something odd: a first part of a name that npm leaves out');
    const full = extended?.path ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    extended = null;
    const is_folder = kind === '5';
    // The one folder at the top is called `package`, but not always.
    const [first = '', ...rest] = full.split('/');
    let name = rest.join('/');
    // A folder ends with a slash. The one at the top has no name of its own.
    if (is_folder) name = name.replace(/\/$/, '');
    top ??= first;
    const is_top = is_folder && name === '';
    const is_odd = first === '' || first !== top || (!is_top && pathProblem(name) !== null);
    if (
      (kind !== '0' && !is_folder) ||
      is_odd ||
      files.size >= LIMITS.files ||
      !takes(places, name, is_folder)
    )
      throw new Error(`an archive holds something odd: ${JSON.stringify(full).slice(0, 100)}`);
    if (!is_folder) files.set(name, new Uint8Array(data));
  }
}

/** The sum of all bytes of a header, with the field of the sum itself counted as spaces. */
function sumIsRight(head: Buffer): boolean {
  const written = head
    .toString('latin1', 148, 156)
    .replace(/\0[\s\S]*$/, '')
    .trim();
  let sum = 0;
  for (let at = 0; at < BLOCK; at++) sum += at >= 148 && at < 156 ? 0x20 : head[at]!;
  return /^[0-7]+$/.test(written) && Number.parseInt(written, 8) === sum;
}

interface Place {
  name: string;
  is_folder: boolean;
}

/**
 * Notes a file or folder and every folder above it. False when two spellings would be one place on Windows or macOS,
 * which do not tell upper and lower case apart, nor some ways to write the same sign, or when one place would have to
 * be a file and a folder, or two files.
 */
function takes(places: Map<string, Place>, name: string, is_folder: boolean): boolean {
  if (name === '') return true;
  const parts = name.split('/');
  for (let count = 1; count <= parts.length; count++) {
    const own = parts.slice(0, count);
    const place = { name: own.join('/'), is_folder: count < parts.length || is_folder };
    const as_one = own.map(foldName).join('\0');
    const before = places.get(as_one);
    if (before && !(before.is_folder && place.is_folder && before.name === place.name)) return false;
    places.set(as_one, place);
  }
  return true;
}

interface Extended {
  path?: string | undefined;
  size?: number;
}

/** What npm writes there: a long name, and with it the size and the time. */
const RECORDS: Record<string, RegExp> = { path: /./, size: /^(?:0|[1-9]\d*)$/, mtime: /^\d+(?:\.\d+)?$/ };
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Lines such as `30 path=some/long/name`, where the number counts the whole line. Readers of `.tar` differ in what they
 * make of anything unusual, so only exactly this form passes, with each name once and no line break in a value.
 */
function extendedIn(data: Buffer): Extended {
  const found = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const digits = /^[1-9]\d{0,6}(?= )/.exec(data.toString('latin1', at, at + 8))?.[0] ?? '';
    const end = at + Number(digits);
    if (!digits || end > data.length || data[end - 1] !== 0x0a) throw new Error('an archive is damaged');
    const record = utf8.decode(data.subarray(at + digits.length + 1, end - 1));
    const [, key = '', value = ''] = /^([^=]*)=([^\n\0]*)$/.exec(record) ?? [];
    if (!Object.hasOwn(RECORDS, key) || found.has(key) || !RECORDS[key]!.test(value))
      throw new Error(`an archive holds something odd: ${JSON.stringify(record).slice(0, 100)}`);
    found.set(key, value);
    at = end;
  }
  const size = found.get('size');
  return { path: found.get('path'), ...(size === undefined ? {} : { size: Number(size) }) };
}
