import type { CacheEntry, CacheStore } from '@invitedhands/interop';
import { z } from 'zod';
import { ensurePrivateDir, readPrivate, writePrivate } from './files.ts';
import { withLock } from './lock.ts';
import type { StatePaths } from './paths.ts';

const MAX_ENTRIES = 20;
const MAX_BYTES = 8 * 1024 * 1024;

/** Only the frame. The interop package checks each entry again before it uses one. */
const Entry = z.object({
  ok: z.boolean(),
  value: z.object({ items: z.array(z.unknown()), complete: z.boolean() }).nullable(),
  fetched_at: z.int(),
  retry_at: z.int(),
});
const FileSchema = z.object({ version: z.literal(1), entries: z.record(z.string().max(300), Entry) });

/** Answers of other platforms, kept between two runs so that they are not asked again within ten minutes. */
export class ElsewhereCache implements CacheStore {
  readonly #paths: StatePaths;

  constructor(paths: StatePaths) {
    this.#paths = paths;
  }

  #load(): z.infer<typeof FileSchema>['entries'] {
    try {
      const text = readPrivate(this.#paths.elsewhere, MAX_BYTES);
      if (text !== null) return FileSchema.parse(JSON.parse(text)).entries;
    } catch {
      // A damaged file costs one more request to a public list.
    }
    return {};
  }

  get(key: string): CacheEntry | undefined {
    const entries = this.#load();
    return Object.hasOwn(entries, key) ? entries[key] : undefined;
  }

  set(key: string, entry: CacheEntry): void {
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => {
      const entries = Object.entries({ ...this.#load(), [key]: entry })
        .sort(([, a], [, b]) => b.fetched_at - a.fetched_at)
        .slice(0, MAX_ENTRIES);
      const text = JSON.stringify({ version: 1, entries: Object.fromEntries(entries) });
      writePrivate(this.#paths.elsewhere, `${text}\n`);
    });
  }
}
