import { BoardEnvelopeSchema, type Envelope } from '@invitedhands/protocol';
import {
  type EntryAnswer,
  type KeptLine,
  openReceipt,
  ownReceipt,
  type Receipt,
  recordDay,
  standsIn,
} from '@invitedhands/protocol/record';
import { BoardError } from '../client.ts';
import type { Context } from '../context.ts';
import { followed, type Kept, newestKey } from './kept.ts';
import type { SentResult } from './store.ts';

/** The results of this person: the receipt for each, and whether it stands in the public record. */

const DAY = 24 * 60 * 60 * 1000;
/** On one day. More than one person may hand in on a day, so that nothing waits longer and longer. */
const MOST_QUESTIONS = 20;

/** Right after the board took something. `answer` is what it gave as the receipt, and nobody has looked at it yet. */
export async function keepReceipt(
  ctx: Context,
  job: { task_id: string; role: string },
  handedIn: Envelope,
  answer: unknown,
): Promise<void> {
  const kept = await followed(ctx);
  if (!kept) return;
  const now = ctx.deps.now();
  const first = await held(answer, (envelope) => openReceipt(envelope, newestKey(kept), handedIn, now));
  // As long as this board keeps no record, a missing receipt says nothing.
  if (first === null && kept.store.lines().length === 0) return;
  const { task_id, role } = job;
  kept.store.update((state) => {
    state.sent.push({
      ...{ task_id, role, at: now, first, late: null },
      ...{ asked_since: null, asked_last: null, found: false, found_in: null },
    });
  });
}

type Held = NonNullable<SentResult['first']>;

async function held(
  answer: unknown,
  open: (envelope: Envelope) => Promise<Receipt | null>,
): Promise<Held | null> {
  const envelope = BoardEnvelopeSchema.safeParse(answer).data;
  const receipt = envelope && (await open(envelope));
  return receipt ? { envelope, receipt } : null;
}

/** By their day, for finding the one in which a result has to stand. */
type Lines = ReadonlyMap<string, KeptLine>;
const lineOf = (lines: Lines, { receipt }: Held): KeptLine | undefined =>
  lines.get(recordDay(receipt.received_at));

/**
 * Asks the board for the proof that a result stands in the line of its day, as soon as that line is here. A day that has
 * none, while later ones have, is asked for as well: nothing can show the result then.
 */
export async function lookForMine(ctx: Context, kept: Kept, all: readonly KeptLine[]): Promise<void> {
  const lines: Lines = new Map(all.map((line) => [line.line.day, line]));
  const newest = all.at(-1)?.line.day ?? '';
  const now = ctx.deps.now();
  const open = kept.store
    .load()
    .sent.filter((one) => {
      const receipt = one.late ?? one.first;
      return (
        !one.found && receipt && (lineOf(lines, receipt) || recordDay(receipt.receipt.received_at) < newest)
      );
    })
    // The one that waited longest comes first, counted from its own day as long as nobody asked. So neither new results
    // nor those that the board does not show keep the others back.
    .sort((a, b) => (a.asked_last ?? a.at) - (b.asked_last ?? b.at))
    .slice(0, MOST_QUESTIONS);
  if (open.length === 0) return;
  // Noted before asking: a board that gives no answer for days counts like one that says no.
  change(kept, open, (one) => {
    one.asked_since ??= now;
    one.asked_last = now;
  });
  const client = ctx.client(kept.board, kept);
  for (const one of open) {
    const asked = (one.late ?? one.first)!;
    let answer: EntryAnswer;
    try {
      answer = await client.recordEntry(asked.envelope);
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      // There is no answer at all, so the others would only have to wait.
      if (error.status === 0) return;
      continue;
    }
    const came = await whatCame(kept, lines, asked, answer, now);
    change(kept, [one], (own) => Object.assign(own, came));
  }
}

/** Compares the answer with the receipt and with the line that everybody can read. Returns what has to be noted. */
async function whatCame(
  kept: Kept,
  lines: Lines,
  asked: Held,
  { receipt, proof }: EntryAnswer,
  now: number,
): Promise<Partial<SentResult>> {
  const late = await held(receipt, async (envelope) => {
    const second = await ownReceipt(envelope, newestKey(kept));
    const { of, nonce, received_at } = asked.receipt;
    const isSame = second?.of === of && second.nonce === nonce;
    // It can be from a question of some days ago, whose answer never came here.
    return isSame && second.received_at >= received_at && second.received_at <= now + DAY ? second : null;
  });
  const line = lineOf(lines, late ?? asked);
  const found =
    proof !== null &&
    line?.number === proof.number &&
    (await standsIn(line.line, (late ?? asked).receipt, proof.entry));
  return {
    ...(late ? { late } : {}),
    ...(found ? { found, found_in: line!.digest } : {}),
    // This program is too old to read that line, and that proves nothing. `status` says so after some days.
    ...(found === null ? { asked_since: null } : {}),
  };
}

const idOf = ({ task_id, role, at }: SentResult): string => JSON.stringify([task_id, role, at]);
/** Read again each time, because another command can have added a result meanwhile. */
function change(kept: Kept, wanted: readonly SentResult[], to: (one: SentResult) => void): void {
  const ids = new Set(wanted.map(idOf));
  kept.store.update((state) => {
    for (const one of state.sent) if (ids.has(idOf(one))) to(one);
  });
}
