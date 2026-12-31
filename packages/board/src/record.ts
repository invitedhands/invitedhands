import { type DeviceKey, type Envelope, fromBase64, toHex } from '@invitedhands/protocol';
import {
  everythingOf,
  groupDigest,
  groupOf,
  linesIn,
  nextLine,
  openLine,
  RECORD_GROUPS,
  recordDay,
  recordFile,
  signLine,
} from '@invitedhands/protocol/record';
import { shuffled } from './assignment.ts';
import { DAY, LIMITS } from './limits.ts';

/**
 * The board's half of the public record: one signed line a day, see `record.ts` in `packages/protocol`. A workflow in
 * another repository fetches the lines here and publishes them. The board cannot write there. It only reads, before it
 * signs, so that a backup never makes it write a day twice.
 */

export interface PublicRecord {
  /** One file as it stands at GitHub, null when there is none. */
  read: (file: string) => Promise<string | null>;
}

/** What the store keeps of a line. */
export interface LineRow {
  number: number;
  day: string;
  digest: string;
  envelope: string;
  /** The fingerprints of the groups of its day. Null for a line that came back from GitHub, whose entries are lost. */
  groups: string | null;
  secret: string | null;
}
export type LastLine = Pick<LineRow, 'number' | 'day' | 'digest'>;

export interface RecordDue {
  last: LastLine | null;
  /** The day whose line is missing. */
  day: string;
}

/** No record is older than our program. */
const FIRST_YEAR = 2026;

export const nextDay = (day: string): string => recordDay(Date.parse(day) + DAY);
/** A random number for one entry, or the secret of one day. */
export const randomNumber = (): string => toHex(crypto.getRandomValues(new Uint8Array(32)));

/** The files with the last line and the one after it. When nothing is left here, all that there can be. */
export function filesFor({ last, day }: RecordDue, now: number): string[] {
  if (last) return [...new Set([last.day, day].map(recordFile))];
  const years = new Date(now).getUTCFullYear() - FIRST_YEAR + 1;
  return Array.from({ length: years }, (_, n) => recordFile(String(FIRST_YEAR + n)));
}

/** A line before anybody has looked at its signature. */
export interface Claimed {
  number: number;
  payload: string;
  content: unknown;
}
export function claimedLines(file: string): Claimed[] {
  return linesIn(file).flatMap((content) => {
    try {
      const { payload } = content as Envelope;
      const { number } = JSON.parse(new TextDecoder().decode(fromBase64(payload))) as { number: unknown };
      return typeof number === 'number' && number > 0 ? [{ number, payload, content }] : [];
    } catch {
      return [];
    }
  });
}

type Looked =
  /** Nothing at GitHub speaks against writing the next line. */
  | { state: 'fits' }
  /** Lines that we signed and do not have any more. There can be more of them. */
  | { state: 'lost'; lines: LineRow[] }
  /** We signed another line with a number that is here. Whatever comes next would make it worse. */
  | { state: 'two_lines' }
  /** Something is missing, or there is too much to check at once. */
  | { state: 'unclear' };

/** `own`: our own lines with these numbers. */
export async function compare(
  read: readonly Claimed[],
  last: LastLine | null,
  own: readonly Pick<LineRow, 'number' | 'envelope'>[],
  key: string,
): Promise<Looked> {
  const lines: LineRow[] = [];
  let [checks, at] = [LIMITS.signaturesAtOnce, last];
  const isOurs = async ({ content }: Claimed) => (checks-- > 0 ? await openLine(content, key) : null);

  for (let isMore = true; isMore && checks > 0; ) {
    isMore = false;
    for (const one of shuffled(read.filter(({ number }) => number === (at?.number ?? 0) + 1))) {
      const found = await isOurs(one);
      if (!found) continue;
      if (found.line.before !== (at?.digest ?? null)) return { state: 'two_lines' };
      if (at && found.line.day !== nextDay(at.day)) return { state: 'unclear' };
      const { number, digest, envelope } = found;
      at = { number, digest, day: found.line.day };
      lines.push({ ...at, envelope: JSON.stringify(envelope), groups: null, secret: null });
      isMore = true;
      break;
    }
  }
  if (lines.length > 0) return { state: 'lost', lines };

  const texts = new Set(own.map(({ envelope }) => (JSON.parse(envelope) as Envelope).payload));
  const beyond = read.filter(({ number }) => number > (last?.number ?? 0));
  const other = read.filter(
    ({ number, payload }) => own.some((one) => one.number === number) && !texts.has(payload),
  );
  for (const one of shuffled([...beyond, ...other]))
    if (await isOurs(one)) return { state: one.number > (last?.number ?? 0) ? 'unclear' : 'two_lines' };
  // With nothing left here, lines that we cannot read are no reason to begin anew: they can be from an older key.
  return { state: checks < 0 || (last === null && read.length > 0) ? 'unclear' : 'fits' };
}

/** The line of a day that is over. */
export async function lineFor(
  key: DeviceKey,
  { last, day }: RecordDue,
  leaves: readonly string[],
): Promise<LineRow> {
  const secret = randomNumber();
  const sorted = Array.from({ length: RECORD_GROUPS }, (): string[] => []);
  for (const leaf of leaves) sorted[groupOf(leaf)]!.push(leaf);
  const groups = await Promise.all(sorted.map((group, n) => groupDigest(secret, n, group)));
  const kept = last && {
    ...last,
    line: { form: 1, number: last.number, day: last.day, before: null },
    envelope: { payloadType: '', payload: '', signatures: [] },
  };
  const { number, digest, envelope } = await signLine(key, nextLine(kept, day, await everythingOf(groups)));
  return { number, day, digest, envelope: JSON.stringify(envelope), groups: JSON.stringify(groups), secret };
}

/** All entries of the group of this one stand between these two. */
export function groupRange(leaf: string): { from: string; to: string } {
  const size = 256 / RECORD_GROUPS;
  const at = (byte: number): string => (byte > 255 ? 'sha256:g' : `sha256:${toHex(new Uint8Array([byte]))}`);
  const first = groupOf(leaf) * size;
  return { from: at(first), to: at(first + size) };
}
