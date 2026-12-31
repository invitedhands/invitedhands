import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensurePrivateDir, lstatOrNull, readPrivate, removePrivate, writePrivate } from './files.ts';
import type { HistoryEntry } from './history.ts';
import type { StatePaths } from './paths.ts';

/**
 * Word for word what left this computer for others to read. Nobody looks at a job that starts by itself before it is
 * sent, so the person has to be able to look afterwards. It stays only here.
 */

const SentSchema = z.object({
  v: z.literal(1),
  at: z.int(),
  /** A result goes to the board, a pull request to the project. */
  kind: z.enum(['result', 'pull_request']),
  text: z.string(),
  /** Of the pull request. */
  number: z.int().positive().nullable(),
  /** Where the person opens it with one click, when this program did not. */
  page: z.string().max(10_000).nullable().default(null),
  /** Whether the board knows of the pull request. */
  reported: z.boolean().default(false),
  /** What did not work next to it, in our own words. */
  notes: z.array(z.string().max(400)).default([]),
});
export type Sent = z.infer<typeof SentSchema>;

/** Which job it belongs to. */
export type SentFor = Pick<HistoryEntry, 'board' | 'task_id' | 'role' | 'candidate'>;

export const sentFolder = ({ stateDir }: StatePaths): string => path.join(stateDir, 'sent');
export const SENT_NAME = /^(?:result|pull_request)-[0-9a-f]{32}\.json$/;
const MAX_BYTES = 8 * 1024 * 1024;
/** Far more than anybody has open at once. */
const MOST = 1000;

const nameOf = (kind: Sent['kind'], { board, task_id, role, candidate }: SentFor): string =>
  `${kind}-${createHash('sha256')
    .update(JSON.stringify([board, task_id, role, candidate]))
    .digest('hex')
    .slice(0, 32)}.json`;

export class SentStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;

  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  #all(): { file: string; at: number }[] {
    const folder = sentFolder(this.#paths);
    if (!lstatOrNull(folder)?.isDirectory()) return [];
    return readdirSync(folder)
      .filter((name) => SENT_NAME.test(name))
      .map((name) => path.join(folder, name))
      .map((file) => ({ file, at: lstatOrNull(file)?.mtimeMs ?? 0 }));
  }

  save(job: SentFor, sent: Pick<Sent, 'kind' | 'text'> & Partial<Sent>): void {
    ensurePrivateDir(this.#paths.stateDir);
    ensurePrivateDir(sentFolder(this.#paths));
    const whole = SentSchema.parse({ v: 1, at: this.#now(), number: null, ...sent });
    writePrivate(path.join(sentFolder(this.#paths), nameOf(sent.kind, job)), `${JSON.stringify(whole)}\n`);
    const old = this.#all().sort((a, b) => b.at - a.at);
    for (const { file } of old.slice(MOST)) removePrivate(file);
  }

  /** Null when nothing was sent, or when it cannot be read any more. */
  find(kind: Sent['kind'], job: SentFor): Sent | null {
    return this.#read(nameOf(kind, job));
  }

  /** By a name from `idsOf`, for the page. */
  byId(id: string): Sent | null {
    return SENT_NAME.test(`${id}.json`) ? this.#read(`${id}.json`) : null;
  }

  /** What there is to read of this job, first the result and then the pull request. */
  idsOf(job: SentFor): string[] {
    return (['result', 'pull_request'] as const)
      .map((kind) => nameOf(kind, job))
      .filter((name) => lstatOrNull(path.join(sentFolder(this.#paths), name)))
      .map((name) => name.replace(/\.json$/, ''));
  }

  #read(name: string): Sent | null {
    try {
      const text = readPrivate(path.join(sentFolder(this.#paths), name), MAX_BYTES);
      return text === null ? null : SentSchema.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** Pull requests that were opened from here since then. */
  openedSince(since: number): number {
    return this.#all()
      .map(({ file }) => path.basename(file))
      .filter((name) => name.startsWith('pull_request-'))
      .map((name) => this.#read(name))
      .filter((sent) => sent !== null && sent.number !== null && sent.at > since).length;
  }

  delete(): void {
    for (const { file } of this.#all()) removePrivate(file);
  }
}
