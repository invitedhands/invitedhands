import type { RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';

/** The only network access an adapter has: two public GitHub lists, cached and limited. */

export const CACHE_MS = 10 * 60_000;
const RETRY_MIN_MS = 60_000;
const MAX_ENTRIES = 50;
const MAX_BODY = 8_000;

const login = z.string().max(100).nullable();

const PublicIssueSchema = z.object({
  number: z.int().positive(),
  title: z.string().transform((text) => text.slice(0, 300)),
  body: z.string().transform((text) => text.slice(0, MAX_BODY)),
  author: login,
  labels: z.array(z.string().max(100)).max(100),
  updated_at: z.int().min(0),
});
export type PublicIssue = z.output<typeof PublicIssueSchema>;

const PublicCommentSchema = z.object({
  body: z.string().transform((text) => text.slice(0, MAX_BODY)),
  author: login,
  created_at: z.int().min(0),
});
export type PublicComment = z.output<typeof PublicCommentSchema>;

const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item).max(100), complete: z.boolean() });

export interface Page<T> {
  items: T[];
  /** False when there were more entries than one request returns. */
  complete: boolean;
}

/**
 * Implemented by the GitHub package. Each call is one anonymous-equivalent GET of public data with a timeout and a
 * response size cap. Both throw on any failure, optionally with `retry_after_s` on the error.
 */
export interface PublicIssuePort {
  /** `GET /repos/{owner}/{name}/issues?state=open&per_page=100`, without pull requests. */
  openIssues(repo: RepoRef): Promise<Page<PublicIssue>>;
  /** The comments of the last 24 hours on one issue, at most 100. */
  comments(repo: RepoRef, issue: number): Promise<Page<PublicComment>>;
}

export type PortReading<T> =
  | { ok: true; value: Page<T>; fetched_at: number }
  /** `last` is the last good answer, however old. It can show that something existed, never that it is gone. */
  | { ok: false; last: Page<T> | null; reason: string };

export interface CacheEntry {
  /** Whether the latest attempt succeeded. `value` may be older than that attempt. */
  ok: boolean;
  value: Page<unknown> | null;
  fetched_at: number;
  retry_at: number;
}

/** JSON-serialisable, so the board may keep it in its own store. The default lives in memory. */
export interface CacheStore {
  get(key: string): CacheEntry | undefined;
  set(key: string, entry: CacheEntry): void;
}

function memoryStore(): CacheStore {
  const entries = new Map<string, CacheEntry>();
  return {
    get: (key) => entries.get(key),
    set: (key, entry) => {
      entries.delete(key);
      entries.set(key, entry);
      const oldest = entries.keys().next().value;
      if (entries.size > MAX_ENTRIES && oldest !== undefined) entries.delete(oldest);
    },
  };
}

export interface CachedPort {
  openIssues(repo: RepoRef): Promise<PortReading<PublicIssue>>;
  comments(repo: RepoRef, issue: number): Promise<PortReading<PublicComment>>;
}

const LONGEST_WAIT_MS = 60 * 60_000;

/**
 * A stored entry may come from a file, an older version or a computer whose clock was wrong. One that does not fit, or
 * that lies in the future and would never expire, counts as missing.
 */
function usable<T>(
  entry: CacheEntry | undefined,
  now: number,
  schema: z.ZodType<Page<T>>,
): CacheEntry | undefined {
  const shape = z.object({
    ok: z.boolean(),
    value: schema.nullable(),
    fetched_at: z.int().max(now + RETRY_MIN_MS),
    retry_at: z.int().max(now + LONGEST_WAIT_MS + RETRY_MIN_MS),
  });
  return shape.safeParse(entry).data;
}

/** Keep one instance per process. It shares requests in flight, so a burst of claims costs one request. */
export class PortCache {
  readonly #port: PublicIssuePort;
  readonly #store: CacheStore;
  readonly #inFlight = new Map<string, Promise<CacheEntry>>();

  constructor(port: PublicIssuePort, store: CacheStore = memoryStore()) {
    this.#port = port;
    this.#store = store;
  }

  /** `maxAge` lets the last check before a release ask for something fresher than a listing needs. */
  at(now: number, maxAge = CACHE_MS): CachedPort {
    return {
      openIssues: (repo) =>
        this.#read(`issues:${repo.owner}/${repo.name}`, now, maxAge, pageOf(PublicIssueSchema), () =>
          this.#port.openIssues(repo),
        ),
      comments: (repo, issue) =>
        this.#read(
          `comments:${repo.owner}/${repo.name}#${issue}`,
          now,
          maxAge,
          pageOf(PublicCommentSchema),
          () => this.#port.comments(repo, issue),
        ),
    };
  }

  async #read<T>(
    rawKey: string,
    now: number,
    maxAge: number,
    schema: z.ZodType<Page<T>>,
    load: () => Promise<unknown>,
  ): Promise<PortReading<T>> {
    const key = rawKey.toLowerCase();
    const cached = usable(this.#store.get(key), now, schema);
    const fresh = cached?.ok && now - cached.fetched_at < maxAge;
    const waiting = cached && !cached.ok && now < cached.retry_at;
    let entry = cached;
    if (!fresh && !waiting) {
      let pending = this.#inFlight.get(key);
      if (!pending) {
        pending = this.#load(key, now, schema, load, cached).finally(() => this.#inFlight.delete(key));
        this.#inFlight.set(key, pending);
      }
      entry = await pending;
    }
    const value = (entry?.value ?? null) as Page<T> | null;
    if (entry?.ok && value) return { ok: true, value, fetched_at: entry.fetched_at };
    return { ok: false, last: value, reason: 'the public list could not be read' };
  }

  async #load<T>(
    key: string,
    now: number,
    schema: z.ZodType<Page<T>>,
    load: () => Promise<unknown>,
    previous: CacheEntry | undefined,
  ): Promise<CacheEntry> {
    let entry: CacheEntry;
    try {
      entry = { ok: true, value: schema.parse(await load()), fetched_at: now, retry_at: 0 };
    } catch (error) {
      // A failure is remembered too, so an outage is not made worse by asking again on every claim.
      const asked = Number((error as { retry_after_s?: unknown } | null)?.retry_after_s) * 1000;
      const wait = Math.min(Math.max(Number.isFinite(asked) ? asked : 0, RETRY_MIN_MS), LONGEST_WAIT_MS);
      entry = {
        ok: false,
        value: previous?.value ?? null,
        fetched_at: previous?.fetched_at ?? 0,
        retry_at: now + wait,
      };
    }
    this.#store.set(key, entry);
    return entry;
  }
}
