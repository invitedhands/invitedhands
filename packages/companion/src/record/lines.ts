import { hasStopped, type KeptLine, RecordLineSchema, recordDay } from '@invitedhands/protocol/record';
import type { Context } from '../context.ts';
import { subjectOf } from '../state/history.ts';
import { dayInWords, plural } from '../terminal.ts';
import { type RecordState, RecordStore, type SentResult } from './store.ts';

/**
 * What a person reads about the public record, in `status` and through their assistant. Only our own words, numbers, days
 * and names that passed the check for names. Nothing here stops anything, and nothing says more than we know.
 */

const DAY = 24 * 60 * 60 * 1000;
/** Before that it is "not known": a computer is offline, GitHub has a bad day, or the board was off. */
const PATIENCE = 3 * DAY;
const MISTAKE = 'It can be a mistake.';
/** So long somebody reads about something that is over. */
const TOLD_FOR = 90 * DAY;

interface AboutRecord {
  /** Things that do not fit. */
  wrong: string[];
  /** One line when all is well or not known. Null while there is nothing to say. */
  quiet: string | null;
}

/** Asks nobody. */
export function aboutRecord(ctx: Context): AboutRecord {
  if (!ctx.deps.record) return { wrong: [], quiet: null };
  const store = new RecordStore(ctx.paths);
  const now = ctx.deps.now();
  const state = store.load();
  const lines = store.lines();
  const wrong = [
    ...twoLines(state.two_lines),
    ...whatDoesNotFit(ctx, state, now),
    ...tooOld(state, lines, now),
  ];
  return { wrong, quiet: wrong.length > 0 ? null : quietly(state, lines.at(-1), now) };
}

const isLong = (since: number | null, now: number): boolean => since !== null && now - since >= PATIENCE;
const isFresh = (at: number, now: number): boolean => now - at < TOLD_FOR;

/** Until the person goes on, the alarm says it. */
const twoLines = (two: RecordState['two_lines']): string[] =>
  two?.went_on
    ? [
        `On ${dayInWords(two.at)} this computer found two different versions of the board's public record, both signed. You went on all the same.`,
      ]
    : [];

const WHY: Record<NonNullable<RecordState['unclear']>['why'], string> = {
  missing: 'A line of the public record is missing',
  day_left_out: 'The board left out a day in its public record',
  ahead_of_time:
    'The public record has a line for a day that has not come yet, or the clock of this computer is wrong',
};

function whatDoesNotFit(ctx: Context, { set_aside, unclear, sent }: RecordState, now: number): string[] {
  const jobs = new Map(ctx.history.read().entries.map((entry) => [jobOf(entry), subjectOf(entry)]));
  return [
    ...(set_aside && isFresh(set_aside.at, now)
      ? [
          `Since ${dayInWords(set_aside.at)}, ${plural(set_aside.count, 'line')} of the public record that this computer had read ${set_aside.count === 1 ? 'does' : 'do'} not count any more, because this program came with a new key for the board. Whoever makes the program should have said why.`,
        ]
      : []),
    ...(unclear && isLong(unclear.since, now)
      ? [`${WHY[unclear.why]}. This computer noticed it on ${dayInWords(unclear.since)}. ${MISTAKE}`]
      : []),
    ...sent.flatMap((one) => aboutResult(one, jobs.get(jobOf(one)), now)),
  ];
}

/**
 * A result whose day has a line in a newer form. Without this sentence a board could end every search by writing its
 * lines in a form that nobody knows.
 */
function tooOld({ sent }: RecordState, lines: readonly KeptLine[], now: number): string[] {
  const unknown = new Set(
    lines
      .filter(({ line }) => !RecordLineSchema.safeParse(line).success && isLong(Date.parse(line.day), now))
      .map(({ line }) => line.day),
  );
  const isIn = ({ found, first, late }: SentResult): boolean => {
    const receipt = (late ?? first)?.receipt;
    return !found && receipt !== undefined && unknown.has(recordDay(receipt.received_at));
  };
  return sent.some(isIn)
    ? [
        'This program is too old to look for your results in the public record of the board, so nobody checks now whether they stand there. A newer version can.',
      ]
    : [];
}

const jobOf = ({ task_id, role }: Pick<SentResult, 'task_id' | 'role'>): string => `${role} ${task_id}`;

/** `subject`: null when the person deleted the list of their jobs. */
function aboutResult(
  { at, first, late, asked_since, asked_last, found }: SentResult,
  subject: string | undefined,
  now: number,
): string[] {
  const what = subject === undefined ? 'a result of yours' : `your result for ${subject}`;
  const day = dayInWords(first?.receipt.received_at ?? at);
  if (first === null)
    return isFresh(at, now) ? [`The board gave no valid receipt for ${what} on ${day}. ${MISTAKE}`] : [];
  // Only after it was asked again days later. A computer that was off or without a network accuses nobody.
  if (!found && asked_last !== null && isLong(asked_since, asked_last))
    return [`The board received ${what} on ${day} and does not show it in its public record. ${MISTAKE}`];
  return found && late && isFresh(late.receipt.received_at, now)
    ? [
        `The board received ${what} on ${day} and entered it in its public record only on ${dayInWords(late.receipt.received_at)}. ${MISTAKE}`,
      ]
    : [];
}

function quietly({ unread_since }: RecordState, last: KeptLine | undefined, now: number): string | null {
  if (unread_since !== null && isLong(unread_since, now))
    return `The public record of the board could not be read at GitHub since ${dayInWords(unread_since)}.`;
  if (!last) return null;
  return hasStopped(last, now)
    ? `The public record has stopped. Its last line is for ${dayInWords(Date.parse(last.line.day), 'UTC')}.`
    : 'Public record of the board: everything fits.';
}
