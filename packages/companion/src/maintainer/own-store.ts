import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { type RepoRef, RepoRefSchema, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import {
  FileAnswersSchema,
  HOW_OFTEN_READ,
  type OwnJob,
  OwnJobSchema,
  OwnProgressSchema,
  OwnResultSchema,
} from '../own/types.ts';
import { ensurePrivateDir, lstatOrNull, readPrivate, removePrivate, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * What a maintainer gave to their own AI: the yes for each project, and each job with what is finished of it. It has
 * nothing to do with volunteering and is kept apart from it. Nothing of it leaves this computer.
 */

const ProjectSchema = z.strictObject({
  repository: RepoRefSchema,
  /** The `id` of the assistant that writes, and of another one that reads, if the person wants one. */
  writer: z.string().max(60),
  reader: z.string().max(60).nullable(),
  /** The last yes, which named these two. */
  at: z.int(),
  /** May the program `gh` be used with its login? Null: nobody was asked yet. */
  github_login: z.boolean().nullable(),
  run_tests: z.boolean(),
  how_often_read: z.enum(HOW_OFTEN_READ),
  /** Where the main branch was when the person last saw nothing unusual. Null: nobody has looked yet. */
  main: z.strictObject({ branch: z.string().max(250), commit: z.string().max(64) }).nullable(),
  /** The number that GitHub gives a project. Another name does not change it. Null: nobody has looked yet. */
  id: z.int().positive().nullable(),
});
export type OwnProject = z.infer<typeof ProjectSchema>;
const ProjectsSchema = z.strictObject({ v: z.literal(1), projects: z.array(ProjectSchema).max(500) });

const EntrySchema = z.strictObject({
  v: z.literal(1),
  id: z.string().regex(/^[0-9a-f]{16}$/),
  /** The first yes, and the last time that something happened. */
  at: z.int(),
  changed_at: z.int(),
  job: OwnJobSchema,
  progress: OwnProgressSchema.nullable(),
  files: FileAnswersSchema.nullable(),
  /** Null before the first run, and again once the change is at GitHub. */
  result: OwnResultSchema.nullable(),
  /** What the assistant did in each run. They stay on this computer until they are old. */
  logs: z.array(z.string().max(4096)).max(200),
  uploaded: z
    .strictObject({ at: z.int(), url: z.string().max(20_000), number: z.int().positive().nullable() })
    .nullable(),
});
export type OwnEntry = z.infer<typeof EntrySchema>;

const PROJECTS = 'projects.json';
const JOB = /^job-([0-9a-f]{16})\.json$/;
export const ownFolder = ({ stateDir }: StatePaths): string => path.join(stateDir, 'own-project');
export const isOwnFile = (name: string): boolean => name === PROJECTS || JOB.test(name);

/** A change can be long, and a job holds up to three of them. */
const MAX_BYTES = 64 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

/** `goes_on`: it never started, was stopped, or waits for the allowance. */
export type OwnState = 'goes_on' | 'asks' | 'changed' | 'ready' | 'read' | 'ended' | 'uploaded';
export function stateOf({ result, uploaded }: Pick<OwnEntry, 'result' | 'uploaded'>): OwnState {
  if (uploaded) return 'uploaded';
  if (!result || result.outcome === 'waiting') return 'goes_on';
  if (result.outcome === 'asks' || result.outcome === 'changed') return result.outcome;
  if (result.outcome === 'written') return 'ready';
  if (result.outcome === 'checked') return 'read';
  return result.progress || result.code === 'cancelled' ? 'goes_on' : 'ended';
}
/** Nothing is left to do or to decide. */
const OVER: ReadonlySet<OwnState> = new Set(['read', 'ended', 'uploaded']);
export const isOver = (entry: OwnEntry): boolean => OVER.has(stateOf(entry));

const keyOf = ({ repository, request }: OwnJob): string =>
  JSON.stringify([
    repoKey(repository),
    request.kind,
    request.kind === 'sentence' ? request.text.trim() : request.number,
  ]);

export class OwnStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;

  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  #file = (name: string): string => path.join(ownFolder(this.#paths), name);

  #projects(): OwnProject[] {
    const text = readPrivate(this.#file(PROJECTS), MAX_BYTES);
    if (text === null) return [];
    try {
      return ProjectsSchema.parse(JSON.parse(text)).projects;
    } catch {
      // Then the person is asked once more. A yes that cannot be read is none.
      return [];
    }
  }

  project(repository: RepoRef): OwnProject | null {
    return this.#projects().find((one) => repoKey(one.repository) === repoKey(repository)) ?? null;
  }

  /** The same project at GitHub, under all names that it had here. */
  withNumber(id: number): OwnProject[] {
    return this.#projects().filter((one) => one.id === id);
  }

  keepProject(project: OwnProject): void {
    ensurePrivateDir(this.#paths.stateDir);
    ensurePrivateDir(ownFolder(this.#paths));
    withLock(this.#paths.stateLock, () => {
      const others = this.#projects().filter(
        (one) => repoKey(one.repository) !== repoKey(project.repository),
      );
      const projects = ProjectsSchema.parse({ v: 1, projects: [...others, project] });
      writePrivate(this.#file(PROJECTS), JSON.stringify(projects));
    });
  }

  /** The newest first. One that cannot be read is left out and stays where it is. */
  jobs(repository: RepoRef): OwnEntry[] {
    const folder = ownFolder(this.#paths);
    if (!lstatOrNull(folder)?.isDirectory()) return [];
    return readdirSync(folder)
      .flatMap((name) => {
        const id = JOB.exec(name)?.[1];
        return (id && this.job(id)) || [];
      })
      .filter(({ job }) => repoKey(job.repository) === repoKey(repository))
      .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  }

  /** What goes on later, in the order in which it was given. */
  waiting(repository: RepoRef): OwnEntry[] {
    return this.jobs(repository)
      .filter((entry) => stateOf(entry) === 'goes_on')
      .reverse();
  }

  job(id: string): OwnEntry | null {
    // It can come from a form of the page, and it becomes a part of a file name.
    if (!JOB.test(`job-${id}.json`)) return null;
    try {
      const text = readPrivate(this.#file(`job-${id}.json`), MAX_BYTES);
      return text === null ? null : EntrySchema.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** What was begun for the same request and is not over. */
  open(job: OwnJob): OwnEntry | null {
    return this.jobs(job.repository).find((one) => keyOf(one.job) === keyOf(job) && !isOver(one)) ?? null;
  }

  add(job: OwnJob): OwnEntry {
    this.tidy(job.repository);
    // Several are added within one moment, and they keep their order.
    const at = Math.max(this.#now(), (this.jobs(job.repository)[0]?.at ?? 0) + 1);
    const id = randomBytes(8).toString('hex');
    return this.save({
      ...{ v: 1, id, at, changed_at: at, job },
      ...{ progress: null, files: null, result: null, logs: [], uploaded: null },
    });
  }

  save(entry: OwnEntry): OwnEntry {
    const next = EntrySchema.parse({ ...entry, changed_at: this.#now() });
    ensurePrivateDir(this.#paths.stateDir);
    ensurePrivateDir(ownFolder(this.#paths));
    writePrivate(this.#file(`job-${next.id}.json`), JSON.stringify(next));
    return next;
  }

  drop({ id }: Pick<OwnEntry, 'id'>): void {
    removePrivate(this.#file(`job-${id}.json`));
  }

  /** What is over goes after a month. A change that nobody has read stays for a year. */
  tidy(repository: RepoRef): void {
    const now = this.#now();
    for (const entry of this.jobs(repository))
      if (now - entry.changed_at > (isOver(entry) ? 30 : 365) * DAY) this.drop(entry);
  }
}
