import { ApiError, DigestSchema, digestOf, type Envelope, fromBase64, say } from '@invitedhands/protocol';
import {
  type EntryAnswer,
  EntryRequestSchema,
  leafOf,
  openLine,
  ownReceipt,
  proveEntry,
  type Receipt,
  ReceiptSchema,
  type RecordAnswer,
  recordDay,
  recordFile,
  signReceipt,
} from '@invitedhands/protocol/record';
import { shuffled } from '../assignment.ts';
import { DAY, LIMITS } from '../limits.ts';
import {
  type Claimed,
  claimedLines,
  compare,
  filesFor,
  lineFor,
  type PublicRecord,
  type RecordDue,
  randomNumber,
} from '../record.ts';
import type { Arrival, Caller } from '../rows.ts';
import type { FoundEntry } from '../store/record.ts';
import { type Board, parse } from './board.ts';

/** The public record: receipts, the daily line, and the proof for an entry. See `record.ts`. */

/** What the store needs to put something that arrives into the record. Null while there is none. */
export async function arrivalOf(board: Board, envelope: unknown): Promise<Arrival | null> {
  if (!board.options.record) return null;
  const nonce = randomNumber();
  return { nonce, leaf: await leafOf({ nonce, of: await digestOf(envelope) }) };
}

/** A finished change as soon as everybody can read about it. Its fingerprint stands in public, so it needs no number. */
export const finishedLeaf = async (board: Board, evidence: string): Promise<string | null> =>
  board.options.record ? leafOf({ nonce: null, of: evidence }) : null;

/** The same one every time that somebody asks again. */
export async function receiptFor(
  board: Board,
  envelope: unknown,
  { nonce, received_at }: { nonce: string | null; received_at: number },
): Promise<{ receipt?: Envelope }> {
  if (nonce === null) return {};
  return { receipt: await sign(board, { form: 1, of: await digestOf(envelope), nonce, received_at }) };
}
const sign = (board: Board, receipt: Receipt): Promise<Envelope> => signReceipt(board.config.key, receipt);

/**
 * A statement can name the newest line that its computer has seen, however old that is. One that never existed is
 * refused: next to the finished change it would look as if we had taken a line away.
 */
export async function requireKnownLine(
  board: Board,
  named: { number: number; digest: string } | undefined,
): Promise<void> {
  const { record } = board.options;
  if (!record || !named) return;
  const { last, lines } = await board.store.recordLines([named.number]);
  const [line] = lines;
  if (line?.digest === named.digest) return;
  if (!line && (await isLostLine(board, record, last, named))) return;
  throw new ApiError(
    'unprocessable',
    say('statement_refused'),
    'It names a line of the public record that does not exist.',
  );
}

/** After a backup was played back, GitHub can have lines that are not here yet. */
async function isLostLine(
  board: Board,
  record: PublicRecord,
  last: RecordDue['last'],
  { number, digest }: { number: number; digest: string },
): Promise<boolean> {
  const now = board.now();
  // There is one for each day, so the number says which day it is for. Before that day is over there cannot be one.
  const at = last ? Date.parse(last.day) + (number - last.number) * DAY : now - DAY;
  if (at + DAY > now) return false;
  const day = recordDay(at);
  const files = last ? [recordFile(day)] : filesFor({ last, day }, now);
  const found = (await readFiles(record, files, day)).filter((one) => one.number === number);
  for (const { content } of shuffled(found).slice(0, LIMITS.signaturesAtOnce))
    if ((await openLine(content, board.config.key.publicKey))?.digest === digest) return true;
  return false;
}

async function readFiles(record: PublicRecord, files: string[], day: string): Promise<Claimed[]> {
  const texts = await Promise.all(files.map(record.read));
  const isThere = texts.some((text) => text !== null);
  // Early in January there can be no file for the new year yet. Without the one before it is the wrong project, or
  // somebody took it away. In a new one there is an empty file.
  if (!isThere && (await record.read(recordFile(String(Number(day.slice(0, 4)) - 1)))) === null)
    throw new Error('no_record_there');
  return texts.flatMap((text) => (text === null ? [] : claimedLines(text)));
}

export async function recordLines(board: Board, after: string | null): Promise<RecordAnswer> {
  if (after !== null && !/^\d{1,9}$/.test(after))
    throw new ApiError('bad_request', say('request_not_accepted'));
  const lines = board.options.record
    ? await board.store.recordAfter(after === null ? null : Number(after))
    : [];
  return { lines: lines.map((line) => JSON.parse(line) as Envelope) };
}

/** What a receipt says, whoever signed it. */
function contentOf({ payload }: Envelope): Receipt | null {
  try {
    return ReceiptSchema.parse(JSON.parse(new TextDecoder().decode(fromBase64(payload))));
  } catch {
    return null;
  }
}

/**
 * Whoever has the receipt may ask. We do not know any more whose it is when the statement is gone here, and nobody else
 * has the number in it. So one that leads to an entry is ours, also when an old key signed it. For an entry that is not
 * there the signature counts, because a thief with the old key can write receipts.
 */
export async function recordEntry(board: Board, caller: Caller, body: unknown): Promise<EntryAnswer> {
  const { receipt } = parse(EntryRequestSchema, body);
  const said = board.options.record ? contentOf(receipt) : null;
  const isOurs = said !== null && (await ownReceipt(receipt, board.config.key.publicKey)) !== null;
  const leaf = said && (await leafOf(said));
  const found = leaf && (await board.store.recordEntry(caller, recordDay(said.received_at), leaf, isOurs));
  if (!found)
    throw new ApiError('unprocessable', say('request_not_accepted'), 'This is no receipt of this board.');
  const proof = await proofOf(leaf, found);
  const { late } = found;
  return late === null ? { proof } : { proof, receipt: await sign(board, { ...said, received_at: late }) };
}

const proofOf = async (leaf: string, { leaves, line }: FoundEntry): Promise<EntryAnswer['proof']> =>
  line && {
    number: line.number,
    entry: await proveEntry(line.secret!, leaf, { leaves, groups: JSON.parse(line.groups!) as string[] }),
  };

/**
 * Whether a finished change stands in the record, for anybody who has its evidence. `day`: when it was decided. It went
 * in when everybody could read about it, so that day or one of the next. Nothing is entered here, whatever is asked.
 */
export async function finishedEntry(
  board: Board,
  of: string | null,
  day: string | null,
): Promise<EntryAnswer> {
  const at = /^\d{4}-\d\d-\d\d$/.test(day ?? '') ? Date.parse(day!) : Number.NaN;
  if (Number.isNaN(at) || !DigestSchema.safeParse(of).success)
    throw new ApiError('bad_request', say('request_not_accepted'), 'It needs `of`, a digest, and `day`.');
  const leaf = await finishedLeaf(board, of!);
  const found = leaf && (await board.store.finishedEntry(at, leaf));
  if (!found)
    throw new ApiError(
      'not_found',
      say('no_such_result'),
      'Nothing with this fingerprint went into the public record in the two weeks from that day on.',
    );
  return { proof: await proofOf(leaf, found) };
}

/** Writes the lines of the days that are over. False when there was nothing to do. */
export async function writeLines(board: Board): Promise<boolean> {
  const { record } = board.options;
  let due = record ? await board.store.recordDue() : null;
  if (!record || !due) return false;
  const { key } = board.config;
  const read = await readFiles(record, filesFor(due, board.now()), due.day);
  // The newest of those that are there and here. Each line holds the one before, so the last ones say enough.
  const numbers = [...new Set(read.map(({ number }) => number))]
    .filter((number) => number <= (due?.last?.number ?? 0))
    .sort((a, b) => b - a)
    .slice(0, LIMITS.signaturesAtOnce);
  const { lines } = await board.store.recordLines(numbers);
  const looked = await compare(read, due.last, lines, key.publicKey);
  if (looked.state === 'lost') await board.store.takeBackLines(looked.lines);
  else if (looked.state !== 'fits') throw new Error(looked.state);
  else
    for (let n = 0; due && n < LIMITS.record.daysAtOnce; n++) {
      const leaves = await board.store.recordEntries(due.day);
      due = await board.store.addLine(await lineFor(key, due, leaves), leaves.length);
    }
  return true;
}
