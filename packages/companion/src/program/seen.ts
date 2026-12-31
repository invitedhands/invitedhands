import { DigestSchema } from '@invitedhands/protocol';
import { compareVersions, MOST_LINES, VersionSchema } from '@invitedhands/protocol/versions';
import { z } from 'zod';
import type { StatePaths } from '../platform/index.ts';
import { ensurePrivateDir, readPrivate, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';

/**
 * What this computer knows about new versions, and since when. It saw each line itself. What time it was then, GitHub's
 * answer said, because the clock of a computer can be wrong, and be set right a day later.
 */

const time = z.number().int().nonnegative();
const SeenSchema = z.object({
  form: z.literal(1),
  /** By the own clock: when it first wanted to know, and when it last asked. */
  since: time,
  asked_at: time.nullable(),
  /** When the board last gave out its list, by the own clock. */
  board_at: time.nullable(),
  /** When it last got the whole list, in the time of GitHub and by the own clock. */
  heard: z.object({ at: time, here: time }).nullable(),
  /** When it last tried to make a new version, by the own clock. */
  tried_at: time.nullable(),
  /** Every line with a valid signature, also when the list has lost it. */
  lines: z.array(z.unknown()).max(MOST_LINES),
  /** There are more lines that matter than this file holds. That must never happen. */
  is_full: z.boolean(),
  /** For each line about a version, with everything that it says. In the time of GitHub. */
  first_seen: z.record(DigestSchema, z.object({ at: time, version: VersionSchema.nullable() })),
  /** Lines whose version was not taken for good, by which version of this program and with which Node. */
  not_taken: z.record(DigestSchema, z.object({ by: z.string(), node: z.string(), why: z.string().max(400) })),
  /** For the person: what happened last, or what it waits for. */
  said: z.string().max(600).nullable(),
  /** Good news stays until then, by the own clock. Null for everything that counts only now. */
  said_until: time.nullable().default(null),
});
export type Seen = z.infer<typeof SeenSchema>;

/** Twice as long as the computers of volunteers wait with it. */
const LATELY = 14 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 12 * 1024 * 1024;

export class SeenStore {
  readonly #paths: Pick<StatePaths, 'stateDir' | 'versions' | 'stateLock'>;
  constructor(paths: Pick<StatePaths, 'stateDir' | 'versions' | 'stateLock'>) {
    this.#paths = paths;
  }

  /**
   * Versions that were signed lately, for whoever publishes: somebody else may have the key. In a list that this
   * computer has just read for the first time, everything is new, so only the newest one counts there.
   */
  signedLately(now: number): { id: string; version: string; at: number }[] {
    const { first_seen, heard } = this.load(now);
    const all = Object.entries(first_seen).flatMap(([id, { at, version }]) =>
      version === null ? [] : [{ id, version, at }],
    );
    const begin = Math.min(...all.map(({ at }) => at));
    const [newest] = all
      .filter(({ at }) => at === begin)
      .sort((a, b) => compareVersions(b.version, a.version));
    return all.filter((one) => (one.at > begin || one === newest) && one.at > (heard?.at ?? now) - LATELY);
  }

  /** A damaged file counts as none. Then every version waits its days again, which is the safe side. */
  load(now: number): Seen {
    const none: Seen = {
      ...{ form: 1, since: now, asked_at: null, board_at: null, heard: null, tried_at: null },
      ...{ lines: [], is_full: false, first_seen: {}, not_taken: {}, said: null, said_until: null },
    };
    try {
      const parsed = SeenSchema.safeParse(JSON.parse(readPrivate(this.#paths.versions, MAX_BYTES) ?? ''));
      return parsed.success ? parsed.data : none;
    } catch {
      return none;
    }
  }

  update(now: number, change: (seen: Seen) => void): Seen {
    ensurePrivateDir(this.#paths.stateDir);
    return withLock(this.#paths.stateLock, () => {
      const seen = this.load(now);
      change(seen);
      writePrivate(this.#paths.versions, `${JSON.stringify(SeenSchema.parse(seen))}\n`);
      return seen;
    });
  }
}
