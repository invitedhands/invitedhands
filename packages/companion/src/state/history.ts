import {
  CommitSchema,
  DigestSchema,
  OwnerSchema,
  RepoNameSchema,
  ROLES,
  repoKey,
  TaskIdSchema,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { appendPrivate, ensurePrivateDir, readPrivate, removePrivate, writePrivate } from './files.ts';
import { withLock } from './lock.ts';
import type { StatePaths } from './paths.ts';

/** What this computer did, one JSON object per line. It never leaves the computer. */
const HistoryEntrySchema = z.object({
  v: z.literal(1),
  at: z.int(),
  board: z.string().max(300),
  owner: OwnerSchema,
  name: RepoNameSchema,
  issue: z.int().positive(),
  role: z.enum(ROLES),
  task_id: TaskIdSchema,
  /** `started` is written before the work begins, so that a job that was cut off is in the list as well. */
  outcome: z.enum(['started', 'declined', 'stopped', 'not_uploaded', 'uploaded', 'upload_failed']),
  detail: z.string().max(400),
  candidate: DigestSchema.nullable(),
  minutes: z.number().min(0),
  simulated: z.boolean(),
  log: z.string().max(1000).nullable(),
  /** Set when the job was to check a pull request that already existed. Its number is then in `issue`. */
  checked_commit: CommitSchema.optional(),
  /** Set when the job was about how to split large work. */
  plan: z.literal(true).optional(),
  /** Set when the job started by itself. */
  alone: z.literal(true).optional(),
  /** Set when a reviewer had something against the change, also when the service did not take it. */
  objected: z.literal(true).optional(),
  /** Set when an assistant was to do the job, and it ended before that one was started. */
  assistant_started: z.literal(false).optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

/** Written on this computer, and a pull request can be made of it. A split into parts never becomes one. */
export const isOwnChange = ({ role, outcome, plan, simulated, candidate }: HistoryEntry): boolean =>
  role === 'implementer' && outcome === 'uploaded' && !plan && !simulated && candidate !== null;

export const subjectOf = ({ owner, name, issue, checked_commit: commit }: HistoryEntry): string =>
  commit === undefined
    ? `${owner}/${name} #${issue}`
    : `${owner}/${name} pull request #${issue} at ${commit.slice(0, 12)}`;
export const pullRequestLink = (repo: { owner: string; name: string }, number: number): string =>
  `https://github.com/${repo.owner}/${repo.name}/pull/${number}`;
export const linkOf = (entry: HistoryEntry): string =>
  entry.checked_commit === undefined
    ? `https://github.com/${entry.owner}/${entry.name}/issues/${entry.issue}`
    : pullRequestLink(entry, entry.issue);

/** A start is left out once its end is there. What remains runs now or was cut off. */
function withoutEnded(entries: HistoryEntry[]): HistoryEntry[] {
  const ended = new Set<string>();
  const kept: HistoryEntry[] = [];
  for (const entry of entries.toReversed()) {
    const job = `${entry.task_id} ${entry.role}`;
    if (entry.outcome === 'started' && ended.delete(job)) continue;
    // A no comes before a start, so it ends none.
    if (!['started', 'declined'].includes(entry.outcome)) ended.add(job);
    kept.push(entry);
  }
  return kept.reverse();
}

const LedgerSchema = z.object({
  version: z.literal(1),
  starts: z.array(z.int()).max(5000),
  /** The final checks in somebody's own projects, which have a limit of their own. */
  own: z.array(z.int()).max(5000).default([]),
});
type Ledger = Omit<z.infer<typeof LedgerSchema>, 'version'>;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 8 * 1024 * 1024;

export class HistoryStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;

  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  /** Oldest first. A damaged line is skipped and counted, never fatal. */
  read(): { entries: HistoryEntry[]; damaged: number } {
    const entries: HistoryEntry[] = [];
    let damaged = 0;
    for (const line of (readPrivate(this.#paths.history, MAX_BYTES) ?? '').split('\n')) {
      if (line === '') continue;
      try {
        entries.push(HistoryEntrySchema.parse(JSON.parse(line)));
      } catch {
        damaged++;
      }
    }
    return { entries: withoutEnded(entries), damaged };
  }

  append(entry: Omit<HistoryEntry, 'v' | 'at'>): void {
    const line = JSON.stringify(HistoryEntrySchema.parse({ v: 1, at: this.#now(), ...entry }));
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => appendPrivate(this.#paths.history, `${line}\n`));
  }

  delete(): number {
    return withLock(this.#paths.stateLock, () => {
      const count = this.read().entries.length;
      removePrivate(this.#paths.history);
      return count;
    });
  }

  /** Only what still counts. */
  #lastWeek(): Ledger {
    const text = readPrivate(this.#paths.ledger);
    if (text === null) return { starts: [], own: [] };
    // A damaged counter must not turn into a fresh budget, so this throws instead of returning nothing.
    const { starts, own } = LedgerSchema.parse(JSON.parse(text));
    const recent = (times: number[]): number[] => times.filter((at) => at > this.#now() - WEEK);
    return { starts: recent(starts), own: recent(own) };
  }

  /**
   * Jobs started in the last seven days. Kept apart from the history and holding only times, so that deleting the
   * history does not reset the weekly limit.
   */
  startedThisWeek(kind: keyof Ledger = 'starts'): number {
    return this.#lastWeek()[kind].length;
  }

  /** When the next job may start, or null when one may start now. */
  nextStart(limit: number): number | null {
    const recent = this.#lastWeek().starts.sort((a, b) => a - b);
    // With a limit of nothing there is no such time, and the caller says why.
    return recent.length < limit || limit === 0 ? null : recent[recent.length - limit]! + WEEK;
  }

  /** Counts a job before it starts, so a crash cannot hide it. Returns false when the limit is already reached. */
  tryStart(limit: number, kind: keyof Ledger = 'starts'): boolean {
    ensurePrivateDir(this.#paths.stateDir);
    return withLock(this.#paths.stateLock, () => {
      const recent = this.#lastWeek();
      if (recent[kind].length >= limit) return false;
      const next = { version: 1, ...recent, [kind]: [...recent[kind], this.#now()] };
      writePrivate(this.#paths.ledger, `${JSON.stringify(next)}\n`);
      return true;
    });
  }

  /** Results sent for one repository in the current calendar month (UTC). */
  uploadedThisMonth(repo: { owner: string; name: string }): number {
    const month = new Date(this.#now()).toISOString().slice(0, 7);
    return this.read().entries.filter(
      (entry) =>
        entry.outcome === 'uploaded' &&
        !entry.simulated &&
        repoKey(entry) === repoKey(repo) &&
        new Date(entry.at).toISOString().startsWith(month),
    ).length;
  }
}
