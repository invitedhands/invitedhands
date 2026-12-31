import { DigestSchema, PlanSchema, type RepoRef, RepoRefSchema, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import { CliError, EXIT } from '../errors.ts';
import { ensurePrivateDir, readPrivate, removePrivate, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * Splits that a maintainer has open on this computer: what they changed, and how far the posting came. It never holds a
 * token. An entry disappears when everything is posted.
 */

const PostingSchema = z.object({
  /** The plan that the person said yes to. */
  digest: DigestSchema,
  /** The account that opens the issues. */
  login: z.string().min(1).max(100),
  /** The part that was just being sent, on GitHub's clock. Without an answer nobody knows whether its issue exists. */
  trying: z.object({ part: z.string().max(40), at: z.int() }).nullable(),
  issues: z.record(
    z.string().max(40),
    z.object({ number: z.int().positive(), id: z.int().positive(), created_at: z.int() }),
  ),
});
export type Posting = z.infer<typeof PostingSchema>;

const OpenSplitSchema = z.object({
  repository: RepoRefSchema,
  parent: z.int().positive(),
  origin: z.enum(['volunteers', 'assistant']),
  plan: PlanSchema,
  /** The person changed it, so it is not what the volunteers signed any more. */
  changed: z.boolean(),
  /** Who wrote and who read it, in our own words. */
  about: z.array(z.string().max(500)).max(20),
  /** Written by strangers or their agents. */
  objections: z.array(z.string().max(1000)).max(200),
  saved_at: z.int(),
  posting: PostingSchema.nullable(),
});
export type OpenSplit = z.infer<typeof OpenSplitSchema>;

const FileSchema = z.object({ version: z.literal(1), splits: z.array(OpenSplitSchema) });
const MOST = 20;
const MOST_BYTES = 16 * 1024 * 1024;

const isFor =
  (repo: RepoRef, parent: number) =>
  (split: OpenSplit): boolean =>
    split.parent === parent && repoKey(split.repository) === repoKey(repo);

export class SplitStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;

  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  #load(): OpenSplit[] {
    const text = readPrivate(this.#paths.splits, MOST_BYTES);
    if (text === null) return [];
    try {
      return FileSchema.parse(JSON.parse(text)).splits;
    } catch {
      // Starting again from nothing could post something twice.
      throw new CliError(
        EXIT.problem,
        `${this.#paths.splits} is damaged, so it is not known what was posted already. Nothing was done.`,
        'Look on GitHub which parts exist. Then delete that file to start again.',
      );
    }
  }

  find(repo: RepoRef, parent: number): OpenSplit | null {
    return this.#load().find(isFor(repo, parent)) ?? null;
  }

  #change(change: (splits: OpenSplit[]) => OpenSplit[]): void {
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => {
      const splits = change(this.#load());
      if (splits.length === 0) removePrivate(this.#paths.splits);
      else writePrivate(this.#paths.splits, `${JSON.stringify(FileSchema.parse({ version: 1, splits }))}\n`);
    });
  }

  save(split: Omit<OpenSplit, 'saved_at'>): void {
    this.#change((all) => {
      const others = all.filter((item) => !isFor(split.repository, split.parent)(item));
      const drafts = others.filter((item) => item.posting === null);
      // Only drafts are dropped. What was posted in part must not be forgotten.
      const old = new Set(
        drafts.sort((a, b) => a.saved_at - b.saved_at).slice(0, Math.max(0, others.length + 1 - MOST)),
      );
      return [...others.filter((item) => !old.has(item)), { ...split, saved_at: this.#now() }];
    });
  }

  remove(repo: RepoRef, parent: number): void {
    this.#change((all) => all.filter((item) => !isFor(repo, parent)(item)));
  }
}
