import type { Published, Remembered, Unusual, WatchedPackage } from '@invitedhands/interop/watch';
import { type RepoRef, RepoRefSchema, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import { ensurePrivateDir, readPrivate, StateError, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * What this computer remembers of the projects that it watches. It never leaves the computer. Everything that has a name
 * from a stranger is in a list and not a key, because a package can be called `__proto__`.
 */

const MOST_BYTES = 64 * 1024 * 1024;
const Time = z.int();

const RememberedSchema = z.object({
  id: Time,
  owner: z.string(),
  name: z.string(),
  seen_on: Time.nullable(),
  read_to: Time,
  changes: z.array(z.object({ at: Time, on: z.boolean() })),
  lost: z.object({ since: Time, why: z.enum(['gone', 'another']) }).nullable(),
}) satisfies z.ZodType<Remembered>;

const PackageSchema = z.object({
  name: z.string(),
  path: z.string(),
  since: Time,
  private: z.boolean(),
  left_on: Time.nullable(),
  own: z.boolean(),
}) satisfies z.ZodType<WatchedPackage>;

const From = z.enum(['npm', 'copy', 'elsewhere']);
const Who = z.enum(['new_account', 'new_workflow', 'back_after_a_year']);
const DetailSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dependency'), name: z.string(), from: From, hours: Time.nullable() }),
  z.object({ kind: z.literal('unanswered'), name: z.string() }),
  z.object({ kind: z.literal('many'), count: Time }),
  z.object({ kind: z.literal('many_versions'), count: Time }),
  z.object({ kind: z.literal('listed'), link: z.string() }),
  z.object({ kind: z.literal('script'), text: z.string(), another: z.boolean() }),
  z.object({ kind: z.literal('elsewhere'), project: z.string().nullable() }),
  z.object({ kind: z.literal('publisher'), who: Who }),
]);
const UnusualSchema = z.object({
  package: z.string(),
  version: z.string(),
  at: Time,
  signs: z.array(
    z.object({
      sign: z.enum([
        ...(['young_dependency', 'new_script', 'not_confirmed', 'listed'] as const),
        ...(['by_hand', 'new_publisher', 'other_dependency', 'new_address', 'many_versions'] as const),
      ]),
      version: z.string(),
      detail: DetailSchema.nullable(),
    }),
  ),
  gone: z.boolean(),
  also: z.array(z.string()),
  alarm: z.boolean(),
}) satisfies z.ZodType<Unusual>;

const PublishedSchema = z.object({
  name: z.string(),
  first: Time,
  people: z.array(z.string()),
  homes: z.array(z.object({ at: Time, project: z.string().nullable(), attested: z.boolean() })),
}) satisfies z.ZodType<Published>;

const AtNpmSchema = z.object({
  name: z.string(),
  asked_at: Time,
  /** Null when something was missing, so that the next look reads everything again. */
  etag: z.string().nullable(),
  /** Whether one sign was enough when `unusual` was found. */
  stricter: z.boolean(),
  /** The versions about which the list is asked at each look. */
  look_up: z.array(z.string()),
  listed: z.array(z.object({ version: z.string(), link: z.string() })),
  published: PublishedSchema,
  unusual: z.array(UnusualSchema),
  /** Alarms of the last days for which there was no room in `unusual`. */
  more: Time,
});
export type AtNpm = z.infer<typeof AtNpmSchema>;

const FilesSchema = z.object({
  at: Time,
  pushed_at: z.string().nullable(),
  commit: z.string(),
  /** Each `package.json`, and what it says about its package. Empty for a project that nobody watches. */
  list: z.array(
    z.object({
      path: z.string(),
      sha: z.string(),
      package: z.object({ name: z.string(), private: z.boolean() }).nullable(),
    }),
  ),
  complete: z.boolean(),
});
export type Files = z.infer<typeof FilesSchema>;

const WatchedSchema = z.object({
  /** The name under which this computer came to know it. */
  asked: RepoRefSchema,
  /** This computer helps the project, or the person maintains it. */
  helped: z.boolean(),
  /** The person asked for the watch. */
  chosen: z.boolean(),
  /** Whether they said that it is their project. Null when nobody has said anything about that. */
  mine: z.boolean().nullable().default(null),
  /** The answer to "Go on watching for yourself?" after the project switched its watch off. */
  go_on: z.boolean().nullable(),
  /** Versions about which a maintainer said "That was me". */
  was_me: z.array(z.object({ name: z.string(), version: z.string() })),

  looked_at: Time.nullable(),
  remembered: RememberedSchema.nullable(),
  /** All names that the project has had. npm keeps the old one after a move. */
  known_as: z.array(RepoRefSchema),
  moved: z.object({ at: Time, from: RepoRefSchema }).nullable(),
  files: FilesSchema.nullable(),
  packages: z.array(PackageSchema).nullable(),
  /** Packages that left the files before this time are not known, because there were too many pushes to read. */
  packages_since: Time.nullable(),
  at_npm: z.array(AtNpmSchema),
  /** Names in the files that npm does not know. */
  not_at_npm: z.array(z.object({ name: z.string(), asked_at: Time })),
  /** Since when there was no usable answer. */
  silent: z.object({
    github: Time.nullable(),
    /** `brought_by`: the package of the project that brings it. Null for those of the project itself. */
    npm: z.array(z.object({ name: z.string(), brought_by: z.string().nullable(), since: Time })),
  }),
});
export type Watched = z.infer<typeof WatchedSchema>;
/** What a look finds out. Everything else in `Watched` belongs to the person. */
export type Found = Omit<Watched, 'asked' | 'helped' | 'chosen' | 'mine' | 'go_on' | 'was_me'>;

/** Then the oldest ones are forgotten, and shown once more. */
const MOST_READ = 300;

const FileSchema = z.object({
  version: z.literal(1),
  /** Whether this computer may look once an hour by itself. Null when nobody has said anything about that. */
  by_itself: z.object({ at: Time, yes: z.boolean() }).nullable().default(null),
  /** What the person has read in a form. It says only what comes next, and hides nothing. */
  read: z.array(z.string()).max(MOST_READ).default([]),
  projects: z.array(WatchedSchema),
  /** Dependencies that npm was asked about. `facts` is null when it does not know one. */
  dependencies: z.array(
    z.object({
      name: z.string(),
      asked_at: Time,
      facts: z.object({ first: Time, maintainers: z.array(z.string()) }).nullable(),
    }),
  ),
});
export type WatchFile = z.infer<typeof FileSchema>;

const nothingYet = (asked: RepoRef): Watched => ({
  asked: { owner: asked.owner, name: asked.name },
  ...{ helped: false, chosen: false, mine: null, go_on: null, was_me: [] },
  ...{ looked_at: null, remembered: null, known_as: [], moved: null, files: null, packages: null },
  ...{ packages_since: null, at_npm: [], not_at_npm: [], silent: { github: null, npm: [] } },
});

export class WatchStore {
  readonly #paths: StatePaths;

  constructor(paths: StatePaths) {
    this.#paths = paths;
  }

  /** A file that cannot be read is an error and no empty list. Otherwise the watch would end, and nobody would know. */
  load(): WatchFile {
    const text = readPrivate(this.#paths.watched, MOST_BYTES);
    if (text === null) return FileSchema.parse({ version: 1, projects: [], dependencies: [] });
    try {
      return FileSchema.parse(JSON.parse(text));
    } catch {
      throw new StateError(
        `${this.#paths.watched} cannot be read, so this computer watches no project at the moment. Move the file away, and the watch starts again. Projects that you chose to watch have to be named once more.`,
      );
    }
  }

  update(change: (file: WatchFile) => void): void {
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => {
      const file = this.load();
      change(file);
      const text = `${JSON.stringify(FileSchema.parse(file))}\n`;
      // What cannot be read again would end the watch of all projects.
      if (Buffer.byteLength(text) > MOST_BYTES)
        throw new StateError(`${this.#paths.watched} would become too large, so nothing was written.`);
      writePrivate(this.#paths.watched, text);
    });
  }

  /** `watch <owner/name>`, also for people who help nobody. */
  choose(project: RepoRef): void {
    this.update((file) => {
      entry(file, project).chosen = true;
    });
  }

  /** The person maintains it. So they hear more, and are asked "Was this you?". */
  maintain(project: RepoRef): void {
    this.update((file) => {
      entry(file, project).mine = true;
    });
  }

  lookByItself(at: number, yes: boolean): void {
    this.update((file) => {
      file.by_itself = { at, yes };
    });
  }

  wasRead(id: string): void {
    this.update((file) => {
      file.read = [...file.read.filter((one) => one !== id), id].slice(-MOST_READ);
    });
  }

  /** Ends only what the person began. A project that this computer helps stays watched. */
  leave(project: RepoRef): void {
    this.update((file) => {
      const known = find(file, project);
      if (known)
        Object.assign(known, { chosen: false, mine: false, go_on: known.go_on === null ? null : false });
      // The answer was about these projects.
      if (!file.projects.some(isAsked)) file.by_itself = null;
    });
  }

  goOn(project: RepoRef, yes: boolean): void {
    this.update((file) => {
      entry(file, project).go_on = yes;
    });
  }

  /** Counts for this one version, on this computer. */
  thatWasMe(project: RepoRef, version: { name: string; version: string }): void {
    this.update((file) => {
      const { was_me: known } = entry(file, project);
      if (!known.some((one) => one.name === version.name && one.version === version.version))
        known.push({ name: version.name, version: version.version });
    });
  }
}

/** Whether the person asked for it, and does not only help the project. */
export const isAsked = ({ chosen, mine, go_on }: Watched): boolean =>
  chosen || mine === true || go_on === true;
/** Whether this computer looks at it, for whatever reason. */
export const isWanted = (project: Watched): boolean => project.helped || isAsked(project);

/** By the name that the person knows, or by the one that it has now. */
export const find = ({ projects }: WatchFile, project: RepoRef): Watched | undefined =>
  projects.find(({ asked }) => repoKey(asked) === repoKey(project)) ??
  projects.find(({ remembered }) => remembered !== null && repoKey(remembered) === repoKey(project));

export function entry(file: WatchFile, project: RepoRef): Watched {
  const known = find(file, project);
  if (known) return known;
  const added = nothingYet(project);
  file.projects.push(added);
  return added;
}
