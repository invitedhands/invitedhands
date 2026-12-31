import { z } from 'zod';
import { canonicalJson, digestOf } from './canonical.ts';
import { type DeviceKey, type Envelope, signEnvelope } from './keys.ts';
import { BoardEnvelopeSchema, DigestSchema, type RecordRef } from './primitives.ts';
import { openSigned } from './signed.ts';

/**
 * The public record. Once a day the board signs one line, and each line holds the fingerprint of the one before. So
 * whoever changes the past has to change every line after it, and everybody who kept a copy sees that.
 *
 * Only the board writes lines, and no line hangs on a review. A review names the newest line that its computer has
 * seen, as a witness. If each one signed the next, two people who work at the same time would make two ends.
 */

const FORM = 1;
const LINE_TYPE = 'application/vnd.invitedhands.record-line+json';
const RECEIPT_TYPE = 'application/vnd.invitedhands.receipt+json';
const DAY_MS = 86_400_000;

/** Days begin at midnight UTC, for everybody at the same moment. */
export const recordDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayAfter = (day: string): string => recordDay(Date.parse(day) + DAY_MS);

const fixed = {
  /** The first line has 1. There is one for each day, also when nothing happened, so a missing day stands out. */
  number: z.int().positive(),
  day: z.iso.date(),
  /** The fingerprint of the line before. Only the first line has none. */
  before: DigestSchema.nullable(),
};
export const RecordLineSchema = z.strictObject({
  form: z.literal(FORM),
  ...fixed,
  /** One fingerprint for everything that happened on this day. It does not say how much that was. */
  everything: DigestSchema,
});
export type RecordLine = z.infer<typeof RecordLineSchema>;
/**
 * These four stay in every form for ever. So a program follows lines of a form that it does not know, and a board cannot
 * tell two stories by writing them in a newer one.
 */
const AnyLineSchema = z.looseObject({ form: z.int().positive(), ...fixed });
export type AnyLine = z.infer<typeof AnyLineSchema>;

export interface KeptLine extends RecordRef {
  line: AnyLine;
  envelope: Envelope;
}

/** The line after this one. Null asks for the first of a new record. */
export function nextLine(last: KeptLine | null, day: string, everything: string): RecordLine {
  if (last && day !== dayAfter(last.line.day))
    throw new Error(`the next line is for ${dayAfter(last.line.day)}`);
  return { form: FORM, number: (last?.number ?? 0) + 1, day, before: last?.digest ?? null, everything };
}

export async function signLine(key: DeviceKey, content: RecordLine): Promise<KeptLine> {
  const line = RecordLineSchema.parse(content);
  const envelope = await signEnvelope(key, LINE_TYPE, canonicalJson(line));
  return { line, number: line.number, digest: await digestOf(line), envelope };
}

// ------------------------------------------------------------------------------- what happened on one day

/**
 * Something that happened. `of` is its fingerprint. `nonce` is a random number of 32 bytes, new for each entry: when it
 * is deleted everywhere, nobody can tell any more that the entry was about this person. So it never stands in public.
 * It is null only for a finished change, whose fingerprint is public already.
 */
const NonceSchema = z.string().regex(/^[0-9a-f]{64}$/);
export interface RecordEntry {
  nonce: string | null;
  of: string;
}
/** What the board keeps of an entry. It stays when the number is deleted, or the day would not add up any more. */
export const leafOf = ({ nonce, of }: RecordEntry): Promise<string> => digestOf({ nonce, of });

/**
 * The entries of a day are sorted into groups by the beginning of their fingerprints. Then the board needs a few
 * milliseconds for a day with thousands of entries, and somebody who looks for one entry gets only its group.
 */
export const RECORD_GROUPS = 64;
export const groupOf = (leaf: string): number => Number.parseInt(leaf.slice(7, 9), 16) >> 2;

/** `secret` is a random number of the board, new for each day. Without it an empty group would look like every other. */
const saltOf = (secret: string, group: number): Promise<string> => digestOf({ group, secret });
const digestOfGroup = (group: number, salt: string, leaves: readonly string[]): Promise<string> =>
  digestOf({ group, leaves, salt });
const sortedOnce = (leaves: readonly string[]): string[] => [...new Set(leaves)].sort();

export async function groupDigest(secret: string, group: number, leaves: readonly string[]): Promise<string> {
  return digestOfGroup(group, await saltOf(secret, group), sortedOnce(leaves));
}
export const everythingOf = (groups: readonly string[]): Promise<string> => digestOf(groups);

/** Shows that an entry stands in the line of its day. It says how many share its group, and nothing about the rest. */
const EntryProofSchema = z.strictObject({
  salt: DigestSchema,
  leaves: z.array(DigestSchema).min(1).max(5000),
  groups: z.array(DigestSchema).length(RECORD_GROUPS),
});
export type EntryProof = z.infer<typeof EntryProofSchema>;

export async function proveEntry(
  secret: string,
  leaf: string,
  { leaves, groups }: { leaves: readonly string[]; groups: readonly string[] },
): Promise<EntryProof> {
  return { salt: await saltOf(secret, groupOf(leaf)), leaves: sortedOnce(leaves), groups: [...groups] };
}

/** Null when this program is too old to read what the line says about its day. */
export async function standsIn(
  line: AnyLine,
  entry: RecordEntry,
  proof: EntryProof,
): Promise<boolean | null> {
  const known = RecordLineSchema.safeParse(line);
  if (!known.success) return null;
  const leaf = await leafOf(entry);
  const group = groupOf(leaf);
  return (
    proof.leaves.includes(leaf) &&
    (await digestOfGroup(group, proof.salt, proof.leaves)) === proof.groups[group] &&
    (await everythingOf(proof.groups)) === known.data.everything
  );
}

// ------------------------------------------------------------------------------- the receipt

/** The board signs it when something arrives. It promises that the line of that day will hold it. */
export const ReceiptSchema = z.strictObject({
  form: z.literal(FORM),
  /** Fingerprint of the whole signed statement that was handed in. */
  of: DigestSchema,
  nonce: NonceSchema,
  received_at: z.int().min(0).max(8_000_000_000_000),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

export const signReceipt = (key: DeviceKey, receipt: Receipt): Promise<Envelope> =>
  signEnvelope(key, RECEIPT_TYPE, canonicalJson(ReceiptSchema.parse(receipt)));

/** For the board: a receipt of its own that somebody shows again, however old. */
export const ownReceipt = (envelope: Envelope, key: string): Promise<Receipt | null> =>
  openSigned(ReceiptSchema, envelope, RECEIPT_TYPE, key);

/**
 * For the moment in which it arrives. A receipt for something else is none, and neither is one with a time that is not
 * now: with a day in a hundred years nobody would ever miss the entry. Keep what this returns.
 */
export async function openReceipt(
  envelope: Envelope,
  boardKey: string,
  handedIn: Envelope,
  now: number,
): Promise<Receipt | null> {
  const receipt = await openSigned(ReceiptSchema, envelope, RECEIPT_TYPE, boardKey);
  if (receipt?.of !== (await digestOf(handedIn))) return null;
  return Math.abs(now - receipt.received_at) <= DAY_MS ? receipt : null;
}

// ------------------------------------------------------------------------------- what the board answers

/** `GET /v1/record?after=214`: up to 100 lines after this one. Without a number the newest 100. */
const RecordAnswerSchema = z.object({ lines: z.array(BoardEnvelopeSchema).max(100) });
export type RecordAnswer = z.infer<typeof RecordAnswerSchema>;

/** `POST /v1/record/entry`: whoever has the receipt asks for the proof. */
export const EntryRequestSchema = z.strictObject({ receipt: BoardEnvelopeSchema });
export const EntryAnswerSchema = z.object({
  /** Null while the day of the receipt has no line yet. The next one comes an hour after midnight UTC. */
  proof: z.object({ number: z.int().positive(), entry: EntryProofSchema }).nullable(),
  /**
   * Set when the entry was not there, which happens after a backup was played back. It is in the record of today now.
   * Keep the old receipt as well: it shows that the entry came late. This one has the same `of` and `nonce`, and any
   * other is refused.
   */
  receipt: BoardEnvelopeSchema.optional(),
});
export type EntryAnswer = z.infer<typeof EntryAnswerSchema>;

// ------------------------------------------------------------------------------- following the record

/** One file for each year, with one signed line in each of its lines. */
export const recordFile = (day: string): string => `${day.slice(0, 4)}.jsonl`;
export const MOST_BYTES_A_YEAR = 512 * 1024;
export function linesIn(file: string): unknown[] {
  return file
    .slice(0, MOST_BYTES_A_YEAR)
    .split('\n')
    .flatMap((text) => {
      try {
        return text.trim() === '' ? [] : [JSON.parse(text)];
      } catch {
        return [];
      }
    });
}

/**
 * The keys that a board has used, the newest one at the end. They come with this program and never from the board. `last`
 * is the last line that an ended key signed: that key counts only for the lines that lead there, and the next one only
 * for those after it. So whoever stole the old key can neither go on with it nor write an old line anew.
 */
export type BoardKeys = readonly { key: string; last?: RecordRef }[];

const LineEnvelopeSchema = BoardEnvelopeSchema.extend({
  payloadType: z.literal(LINE_TYPE),
  /** The longest one has fewer, and a year of them has to fit into its file. */
  payload: z.string().max(1100),
});

/** Null when this key did not sign it. Whether it fits the lines before it is for `follow` to say. */
export async function openLine(content: unknown, key: string): Promise<KeptLine | null> {
  const envelope = LineEnvelopeSchema.safeParse(content).data;
  const line = envelope && (await openSigned(AnyLineSchema, envelope, LINE_TYPE, key));
  return line ? { line, number: line.number, digest: await digestOf(line), envelope } : null;
}

export type Followed =
  /** Everything fits. `lines` is all of the record, the first line first. */
  | { state: 'fits'; lines: KeptLine[]; set_aside: number }
  /**
   * The board signed two different lines with one number or for one day, or a line that names another line before it than
   * the one it signed. Then there are two as well, and it showed only one. With these two everybody can check that it changed the
   * past. The computer stops working for this board.
   */
  | { state: 'two_lines'; proof: [Envelope, Envelope] }
  /**
   * `missing`: a line is gone or damaged, here or at GitHub. Read the files of all years once more, and keep what is
   * here until it fits. `day_left_out`: the board signed no line for a day. `ahead_of_time`: it signed one for a day that
   * has not come, or the clock here is wrong. None of them shows that something was changed. `lines` is what is sure.
   */
  | {
      state: 'unclear';
      why: 'missing' | 'day_left_out' | 'ahead_of_time';
      lines: KeptLine[];
      set_aside: number;
    };

/**
 * Goes on from what this computer has kept. `read` has to come from GitHub and never from the board, because GitHub does
 * not tell the board who reads, so it cannot show one person another record. Whatever has no signature of the board is
 * passed over, or a stranger could stop everybody with a false line. Of what is kept here only the signed text counts,
 * because one wrong letter in the own file must not accuse the board. `set_aside`: how many kept lines do not count any
 * more, because somebody signed them with a key that was ended before.
 */
export async function follow(
  kept: readonly KeptLine[],
  read: readonly unknown[],
  keys: BoardKeys,
  now: number,
): Promise<Followed> {
  const mine = kept.map(({ envelope }) => envelope);
  const own = await openLines(mine, keys);
  const others = await openLines(read, keys);
  const counted = new Map<number, KeptLine>();
  /** What the newest key signed for each day. A board that jumps ahead in its numbers has only one line a day, too. */
  const days = new Map<string, KeptLine>();
  /** For each key the number from which on it is certain which of its lines count. */
  const certain: number[] = [];
  let ended = 0;
  for (const [at, { last }] of keys.entries()) {
    const signed = new Map([...own[at]!, ...others[at]!]);
    if (last) {
      const lines = leadingTo(last, ended, signed);
      for (const line of lines) counted.set(line.number, line);
      // The lowest of them names the one before it. Whatever is below that is not known when a line is missing.
      certain[at] = last.number - lines.length;
      ended = last.number;
      continue;
    }
    for (const line of signed.values()) {
      const same = days.get(line.line.day);
      if (same) return twoLines(same, line);
      days.set(line.line.day, line);
      if (line.number <= ended) continue;
      const other = counted.get(line.number);
      if (other) return twoLines(other, line);
      counted.set(line.number, line);
    }
  }
  for (const line of counted.values()) {
    const before = counted.get(line.number - 1);
    if (before && line.line.before !== before.digest) return twoLines(before, line);
  }

  const today = recordDay(now);
  const lines: KeptLine[] = [];
  const why = (): 'missing' | 'day_left_out' | 'ahead_of_time' | null => {
    for (;;) {
      const next = counted.get(lines.length + 1);
      const last = lines.at(-1);
      if (!next) return lines.length === counted.size ? null : 'missing';
      if (next.line.before !== (last?.digest ?? null)) return 'missing';
      if (last && next.line.day !== dayAfter(last.line.day)) return 'day_left_out';
      // The day itself may still go on, because a clock can be wrong by some hours.
      if (next.line.day > today) return 'ahead_of_time';
      lines.push(next);
    }
  };
  const counts = ({ number, digest }: RecordRef): boolean => counted.get(number)?.digest === digest;
  const reason = why();
  const isOut = (line: KeptLine, at: number): boolean => !counts(line) && line.number >= (certain[at] ?? 0);
  const set_aside = own.flatMap((of, at) => [...of.values()].filter((line) => isOut(line, at))).length;
  const isWhole = lines.length >= kept.length - set_aside && keys.every(({ last }) => !last || counts(last));
  if (reason === null && isWhole) return { state: 'fits', lines, set_aside };
  return { state: 'unclear', why: reason ?? 'missing', lines, set_aside };
}

const twoLines = (one: KeptLine, other: KeptLine): Followed => ({
  state: 'two_lines',
  proof: [one.envelope, other.envelope],
});

/** What each key signed, by its fingerprint. */
async function openLines(contents: readonly unknown[], keys: BoardKeys): Promise<Map<string, KeptLine>[]> {
  const signed = keys.map(() => new Map<string, KeptLine>());
  for (const content of contents) {
    for (const [at, { key }] of keys.entries()) {
      const line = await openLine(content, key);
      if (!line) continue;
      signed[at]!.set(line.digest, line);
      break;
    }
  }
  return signed;
}

/** From the last line of an ended key back to the first one that it signed. `ended`: where the key before it stopped. */
function leadingTo(last: RecordRef, ended: number, signed: ReadonlyMap<string, KeptLine>): KeptLine[] {
  const lines: KeptLine[] = [];
  let next = signed.get(last.digest);
  if (next?.number !== last.number) return [];
  while (next && next.number > ended) {
    lines.push(next);
    next = next.line.before === null ? undefined : signed.get(next.line.before);
  }
  return lines;
}

/** No line for three days longer than usual. Then people read that the record has stopped, and nothing worse. */
export const hasStopped = (last: KeptLine, now: number): boolean =>
  now - Date.parse(last.line.day) > (2 + 3) * DAY_MS;
