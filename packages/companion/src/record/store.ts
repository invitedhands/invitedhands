import path from 'node:path';
import {
  BoardEnvelopeSchema,
  DigestSchema,
  type Envelope,
  RecordRefSchema,
  TaskIdSchema,
} from '@invitedhands/protocol';
import { type KeptLine, ReceiptSchema } from '@invitedhands/protocol/record';
import { z } from 'zod';
import { ensurePrivateDir, readPrivate, removePrivate, StateError, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * What this computer remembers of the public record of its board: every line that it has seen, and a receipt for each
 * result that it sent. Whoever runs the board cannot change either of them.
 */

const HeldSchema = z.object({ envelope: BoardEnvelopeSchema, receipt: ReceiptSchema });

const SentSchema = z.object({
  task_id: TaskIdSchema,
  role: z.string().max(40),
  at: z.int(),
  /** Null when the board gave none, or one that does not fit. */
  first: HeldSchema.nullable(),
  /** The board entered it later, and signed that as well. The first one stays, because only it shows that. */
  late: HeldSchema.nullable().default(null),
  /** The first and the last time that the board was asked for the entry and did not show it. */
  asked_since: z.int().nullable().default(null),
  asked_last: z.int().nullable().default(null),
  found: z.boolean().default(false),
  /** The line in which it was found, because a line can lose its worth with a new key. */
  found_in: DigestSchema.nullable().default(null),
});
export type SentResult = z.infer<typeof SentSchema>;

const StateSchema = z.object({
  v: z.literal(1),
  /** When GitHub is read again, as long as the program brings the same keys as then. */
  next_at: z.int().default(0),
  asked_with: z.string().max(100).nullable().default(null),
  /** The keys with which the lines were read the last time. With others everything has to be looked at anew. */
  keys: z.string().max(100).nullable().default(null),
  /** The newest line when everything fitted the last time. */
  newest: RecordRefSchema.nullable().default(null),
  /** Since when GitHub has not answered. */
  unread_since: z.int().nullable().default(null),
  unclear: z
    .object({ since: z.int(), why: z.enum(['missing', 'day_left_out', 'ahead_of_time']) })
    .nullable()
    .default(null),
  set_aside: z.object({ at: z.int(), count: z.int().positive() }).nullable().default(null),
  /** The board signed two lines with one number. This stays for ever, also when a new key has settled it. */
  two_lines: z
    .object({
      at: z.int(),
      /** With these keys. The same ones never stop this computer a second time. */
      keys: z.string().max(100),
      proof: z.tuple([BoardEnvelopeSchema, BoardEnvelopeSchema]),
      /** The person read it and goes on. */
      went_on: z.boolean(),
      /** What this computer did not keep, also from alarms before. Left out after the person goes on. */
      refused: z.array(DigestSchema).max(1000).default([]),
    })
    .nullable()
    .default(null),
  sent: z.array(SentSchema).default([]),
});
export type RecordState = z.infer<typeof StateSchema>;

export const recordFolder = ({ stateDir }: StatePaths): string => path.join(stateDir, 'record');
const [STATE, LINES, ASIDE] = ['state.json', 'lines.jsonl', 'set-aside.jsonl'] as const;
/** Only what the board signed, so that somebody can show it to others. It stays when this computer leaves the board. */
const PROOF = 'two-versions.json';
const NAMES: readonly string[] = [STATE, LINES, ASIDE, PROOF];
export const isRecordFile = (name: string): boolean => NAMES.includes(name);

/** Thirty years of lines. */
const MOST_BYTES = 32 * 1024 * 1024;
/** Years of helping. What the board still has to show is dropped last, and the oldest of it first. */
const MOST_SENT = 2000;

/** Enough to go on with. What the board signed in it is looked at again each time. */
const KeptSchema = z.object({
  line: z.looseObject({ day: z.iso.date() }),
  number: z.int().positive(),
  digest: DigestSchema,
  envelope: BoardEnvelopeSchema,
});

export class RecordStore {
  readonly #paths: StatePaths;

  constructor(paths: StatePaths) {
    this.#paths = paths;
  }

  /** A damaged file accuses nobody: then this computer begins to remember anew. */
  load(): RecordState {
    try {
      return StateSchema.parse(JSON.parse(this.#read(STATE) ?? '{"v":1}'));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof StateError)
        return StateSchema.parse({ v: 1 });
      throw error;
    }
  }

  update(change: (state: RecordState) => void): void {
    withLock(this.#paths.stateLock, () => {
      const state = this.load();
      change(state);
      const extra = state.sent.length - MOST_SENT;
      if (extra > 0) {
        const old = new Set(state.sent.filter(({ found, late }) => found && !late).slice(0, extra));
        state.sent = state.sent.filter((one) => !old.has(one)).slice(-MOST_SENT);
      }
      this.#write(STATE, `${JSON.stringify(StateSchema.parse(state))}\n`);
    });
  }

  /** Without those that are damaged, because they are at GitHub as well. The newest one is the last. */
  lines(): KeptLine[] {
    return this.#linesOf(LINES);
  }

  /** `aside`: those of before that do not count any more. They stay for whoever wants to see them. */
  saveLines(lines: readonly KeptLine[], aside: readonly KeptLine[]): void {
    withLock(this.#paths.stateLock, () => {
      if (aside.length > 0) this.#write(ASIDE, textOf([...this.#linesOf(ASIDE), ...aside]));
      this.#write(LINES, textOf(lines.toSorted((a, b) => a.number - b.number)));
    });
  }

  /** Also the random numbers in the receipts. Without them nobody can tell any more which entries were of this person. */
  delete(): void {
    for (const name of NAMES) if (name !== PROOF) removePrivate(this.#file(name));
  }

  saveProof(versions: readonly Envelope[]): void {
    this.#write(PROOF, `${JSON.stringify(versions, null, 2)}\n`);
  }

  /** Where the two versions stand, or null when there never were two. */
  proof(): string | null {
    return this.#read(PROOF) === null ? null : this.#file(PROOF);
  }

  #linesOf(name: string): KeptLine[] {
    return (this.#read(name) ?? '').split('\n').flatMap((text) => {
      try {
        return text === '' ? [] : [KeptSchema.parse(JSON.parse(text)) as KeptLine];
      } catch {
        return [];
      }
    });
  }

  #file(name: string): string {
    return path.join(recordFolder(this.#paths), name);
  }

  #read(name: string): string | null {
    return readPrivate(this.#file(name), MOST_BYTES);
  }

  #write(name: string, text: string): void {
    ensurePrivateDir(this.#paths.stateDir);
    ensurePrivateDir(recordFolder(this.#paths));
    writePrivate(this.#file(name), text);
  }
}

const textOf = (lines: readonly KeptLine[]): string =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join('');
