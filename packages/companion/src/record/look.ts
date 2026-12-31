import { randomInt } from 'node:crypto';
import type { RecordPlace } from '@invitedhands/github';
import type { RecordRef } from '@invitedhands/protocol';
import {
  type BoardKeys,
  type Followed,
  follow,
  type KeptLine,
  linesIn,
  openLine,
  recordDay,
  recordFile,
} from '@invitedhands/protocol/record';
import type { Context } from '../context.ts';
import { localTime } from '../terminal.ts';
import { followed, type Kept, mark, newestKey } from './kept.ts';
import { lookForMine } from './receipts.ts';
import { type RecordState, RecordStore } from './store.ts';

/**
 * The comparison that makes the board honest. Once a day this computer reads the public record at GitHub, where the
 * board does not see who reads, and compares it with what it remembers. Then it looks for its own results in it. Nobody
 * is asked anything, and one thing only stops the work: two different lines that the board signed for the same day.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** No record is older than our program. */
const FIRST_YEAR = 2026;
/** Some moment of tomorrow, another one on each computer, so that not all of them come at once. */
const tomorrow = (now: number): number => (Math.floor(now / DAY) + 1) * DAY + randomInt(DAY);
const isDue = ({ next_at }: RecordState, now: number): boolean =>
  // A clock that was wrong once must not put it off for years.
  now >= next_at || next_at - now > 2 * DAY;

/** Reads what is new when it is time for it. Nobody hears of it when all is well or GitHub does not answer. */
export async function followRecord(ctx: Context): Promise<void> {
  const config = ctx.deps.record && ctx.configs.load();
  if (!config || config.paused || config.consent.network === null) return;
  const kept = await followed(ctx);
  if (!kept) return;
  const now = ctx.deps.now();
  const keys = await mark(kept);
  const before = kept.store.load();
  // The person has read what the board did and goes on. Only another key can change it.
  if (isStopped(before, keys) || (before.asked_with === keys && !isDue(before, now))) return;
  kept.store.update((state) => {
    Object.assign(state, { next_at: now + HOUR, asked_with: keys });
  });
  const mine = kept.store.lines();
  const refused = before.two_lines?.keys === keys ? before.two_lines.refused : [];
  const read = await readLines(ctx, kept.place, { mine, refused, now });
  if (read === null) {
    kept.store.update((state) => {
      state.unread_since ??= now;
    });
    return;
  }
  const { found, seen } = read;
  if (found.state === 'two_lines') {
    ctx.configs.update((config) => ({ ...config, paused: true }));
    const others = await notMine(found.proof, mine, kept.place);
    kept.store.saveProof(found.proof);
    kept.store.update((state) => {
      state.two_lines = {
        at: now,
        keys,
        proof: found.proof,
        went_on: false,
        refused: [...refused, ...others],
      };
      Object.assign(state, { keys, unread_since: null, next_at: tomorrow(now) });
    });
    return;
  }
  const lines =
    found.state === 'fits' ? found.lines : await everyLine(mine, seen, newestKey(kept), recordDay(now));
  keepLines(kept, { found, lines, mine, keys, now });
  await lookForMine(ctx, kept, lines);
}

interface WasRead {
  found: Exclude<Followed, { state: 'two_lines' }>;
  /** All that this computer remembers from now on, and what it remembered before. */
  lines: readonly KeptLine[];
  mine: readonly KeptLine[];
  keys: string;
  now: number;
}

function keepLines({ store }: Kept, { found, lines, mine, keys, now }: WasRead): void {
  const digests = new Set(lines.map(({ digest }) => digest));
  store.saveLines(
    lines,
    mine.filter(({ digest }) => !digests.has(digest)),
  );
  store.update((state) => {
    const { set_aside: count } = found;
    if (count > 0 && (state.keys !== keys || state.set_aside?.count !== count))
      state.set_aside = { at: now, count };
    state.unclear = found.state === 'fits' ? null : { since: state.unclear?.since ?? now, why: found.why };
    const last = found.lines.at(-1);
    if (found.state === 'fits' && last) state.newest = { number: last.number, digest: last.digest };
    else if (state.keys !== keys) state.newest = null;
    Object.assign(state, { keys, unread_since: null, next_at: tomorrow(now) });
    // What stood in a line that does not count any more has to be shown again.
    for (const one of state.sent)
      if (one.found_in !== null && !digests.has(one.found_in))
        Object.assign(one, { found: false, found_in: null, asked_since: null, asked_last: null });
  });
}

const isStopped = ({ two_lines }: RecordState, keys: string): boolean =>
  two_lines?.keys === keys && !two_lines.went_on;

async function openedBy(content: unknown, keys: BoardKeys): Promise<KeptLine | null> {
  for (const { key } of keys) {
    const line = await openLine(content, key);
    if (line) return line;
  }
  return null;
}

/** The fingerprints in an alarm of what this computer did not keep. */
async function notMine(
  proof: readonly unknown[],
  mine: readonly KeptLine[],
  { keys }: RecordPlace,
): Promise<string[]> {
  const kept = new Set(mine.map(({ digest }) => digest));
  const lines = await Promise.all(proof.map((content) => openedBy(content, keys)));
  return lines.flatMap((line) => (line && !kept.has(line.digest) ? [line.digest] : []));
}

/**
 * After an alarm the person went on. What they were warned about is left out from then on, with all that builds on it, so
 * that it does not stop them again. Anything else that does not fit is a new alarm.
 */
async function without(
  seen: unknown[],
  refused: readonly string[],
  { keys }: RecordPlace,
): Promise<unknown[]> {
  if (refused.length === 0) return seen;
  const out = new Set(refused);
  const read = await Promise.all(
    seen.map(async (content) => ({ content, line: await openedBy(content, keys) })),
  );
  return read
    .sort((a, b) => (a.line?.number ?? 0) - (b.line?.number ?? 0))
    .filter(({ line }) => {
      if (!line || !(out.has(line.digest) || out.has(line.line.before ?? ''))) return true;
      out.add(line.digest);
      return false;
    })
    .map(({ content }) => content);
}

/**
 * While something is unclear, whatever the newest key signed is kept as well. Otherwise a board that leaves out one day
 * could change everything after that day, and nobody would have the first version. A line for a day that has not come is
 * not kept: it would decide which year is read next, and stand in the way of the real line with its number.
 */
async function everyLine(
  mine: readonly KeptLine[],
  seen: readonly unknown[],
  key: string,
  today: string,
): Promise<KeptLine[]> {
  const all = new Map(mine.map((line) => [line.digest, line]));
  for (const content of seen) {
    const line = await openLine(content, key);
    if (line && line.line.day <= today) all.set(line.digest, line);
  }
  return [...all.values()];
}

/** `seen` is what stands at GitHub, from whomever it may be. Null when GitHub does not answer. */
async function readLines(
  ctx: Context,
  place: RecordPlace,
  { mine, refused, now }: { mine: readonly KeptLine[]; refused: readonly string[]; now: number },
): Promise<{ found: Followed; seen: unknown[] } | null> {
  const { repository, keys } = place;
  const { readRecordFile, UpstreamError } = await import('@invitedhands/github');
  const readSince = async (year: number): Promise<{ found: Followed; seen: unknown[] }> => {
    const last = new Date(now + DAY).getUTCFullYear();
    const years = Array.from({ length: Math.max(0, last - year) + 1 }, (_, at) => year + at);
    const files = await Promise.all(
      years.map((one) => readRecordFile(repository, recordFile(`${one}-01-01`), { fetch: ctx.deps.fetch })),
    );
    const published = files.flatMap((file) => linesIn(file ?? ''));
    const seen = await without(published, refused, place);
    return { found: await follow(mine, seen, keys, now), seen };
  };
  // Not from a line for a day that has not come, however it got here.
  const past = mine.filter(({ line }) => line.day <= recordDay(now));
  const newest = Number(past.at(-1)?.line.day.slice(0, 4) ?? FIRST_YEAR);
  try {
    const read = await readSince(Math.max(FIRST_YEAR, newest));
    // Before anybody hears of a missing line, all of it is read once more.
    return read.found.state === 'unclear' && newest > FIRST_YEAR ? await readSince(FIRST_YEAR) : read;
  } catch (error) {
    if (error instanceof UpstreamError) return null;
    throw error;
  }
}

const ALARM =
  'The board signed two different versions of its public record. So somebody changed the past there, or somebody else has its key. This computer takes no more jobs from it, and keeps both as a proof. Ask the people who run the board what happened before you go on.';

/** What an alarm says, until the person goes on. */
export function recordAlarm(ctx: Context): string | null {
  if (!ctx.deps.record) return null;
  const store = new RecordStore(ctx.paths);
  const two = store.load().two_lines;
  if (!two || two.went_on) return null;
  const file = store.proof();
  return `Alarm, ${localTime(two.at)}: ${ALARM}${file ? ` The proof is in this file, and nothing in it is about you: ${file}` : ''}`;
}

/** For whoever leaves, which many people do after an alarm. `stays`: only the board is left, and not the program. */
export function aboutProof(ctx: Context, stays: boolean): string[] {
  const file = new RecordStore(ctx.paths).proof();
  if (file === null) return [];
  const what = 'the proof that the board signed two versions of its public record';
  return [
    stays
      ? `This file stays, with ${what}: ${file}`
      : `One file is ${what}. It goes too. If you want to keep it, copy it first: ${file}`,
  ];
}

/** The person said "resume" after they read it. */
export function goOnAllTheSame(ctx: Context): void {
  if (!ctx.deps.record) return;
  const store = new RecordStore(ctx.paths);
  if (store.load().two_lines === null) return;
  store.update((state) => {
    if (state.two_lines) state.two_lines.went_on = true;
  });
}

/**
 * The newest line for whatever this computer signs, as a witness. Only one from a day on which everything fitted, and
 * none after an alarm until the person goes on.
 */
export async function newestLine(ctx: Context): Promise<RecordRef | undefined> {
  const kept = await followed(ctx);
  if (!kept) return undefined;
  const state = kept.store.load();
  const keys = await mark(kept);
  if (state.keys !== keys || isStopped(state, keys)) return undefined;
  const newest = kept.store.lines().find(({ digest }) => digest === state.newest?.digest);
  for (const { key } of newest ? kept.place.keys.toReversed() : []) {
    const line = await openLine(newest?.envelope, key);
    if (line) return { number: line.number, digest: line.digest };
  }
  return undefined;
}
