import type { RepoRef } from '@invitedhands/protocol';
import { GitHub } from './github.ts';
import { Npm } from './npm.ts';
import { isWatched, seeProject } from './project.ts';
import { stateOf } from './show.ts';
import { entry, find, isWanted, type Watched, type WatchFile, type WatchStore } from './store.ts';
import { Dependencies, seeVersions } from './versions.ts';

/**
 * One round of the watch. It asks GitHub and npm for public data, uses no AI, downloads no
 * package and writes nothing except one file on this computer.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Once an hour, with some room because no timer is exact. */
const EVERY = 55 * MINUTE;
/** A project that nobody watches. Its maintainers may switch the watch on. */
const EVERY_OTHER = 23 * 60 * MINUTE;
/** GitHub answers 60 an hour without a login, and the rest of the program needs some as well. */
const MOST_QUESTIONS = 30;
interface Share {
  time: number;
  /** Letters that are read, unpacked. */
  letters: number;
}
const ROUND: Share = { time: 10 * MINUTE, letters: 500_000_000 };
/** Otherwise one project with many slow or large packages would take the watch from all the others. */
const EACH: Share = { time: 2 * MINUTE, letters: 200_000_000 };
/** How long what is known about a project stays here after this computer has nothing to do with it any more. */
const KEEP = 30 * DAY;

export interface World {
  store: WatchStore;
  fetch: typeof fetch;
  now: () => number;
  /** The program ends. What was not finished has its turn at the next look, as if nobody had asked. */
  signal?: AbortSignal;
}

/**
 * Looks at every project that is due. Call it as often as you like. `helped`: the projects that this computer helps, and
 * those of the person. Whether one of them asks for the watch is found out here.
 */
export async function lookAround(
  { store, fetch, now, signal }: World,
  helped: readonly RepoRef[],
): Promise<void> {
  const started = now();
  store.update((file) => {
    const known = new Set(helped.map((project) => entry(file, project)));
    for (const project of file.projects) project.helped = known.has(project);
    file.projects = file.projects.filter(
      (project) => isWanted(project) || (project.looked_at !== null && started - project.looked_at < KEEP),
    );
  });
  const [github, npm] = [new GitHub(fetch), new Npm(fetch)];
  const { projects, dependencies } = store.load();
  const known = new Dependencies(dependencies, started);
  /** Counts from now on. */
  const usesUp = ({ time, letters }: Share): (() => boolean) => {
    const read = (): number => github.letters + npm.letters;
    const [until, most] = [now() + time, read() + letters];
    return () => now() >= until || read() >= most;
  };
  const isOver = usesUp(ROUND);
  for (const project of dueNow(projects, started)) {
    if (github.questions >= MOST_QUESTIONS || isOver()) return;
    const isUsedUp = usesUp(EACH);
    github.again();
    npm.again();
    try {
      const seen = await seeProject(github, project, { now: now(), isUsedUp });
      const found = await seeVersions(npm, known, seen, { now: now(), isUsedUp });
      if (signal?.aborted) return;
      store.update((file) => {
        // The person may have said something in the meantime, so only what was found is replaced.
        const current = find(file, project.asked);
        if (!current) return;
        Object.assign(current, found);
        // After the next end, the question comes again.
        if (seen.state.state === 'on') current.go_on = null;
        file.dependencies = known.all;
      });
    } catch {
      if (signal?.aborted) return;
      // Something that a stranger wrote broke this program. The others have their turn all the same, and the person
      // hears after a day that nothing was seen of this one. A file that cannot be read fails here once more, and ends it.
      store.update((file) => {
        const current = find(file, project.asked);
        if (!current) return;
        current.looked_at = now();
        current.silent.github ??= current.looked_at;
      });
    }
  }
}

/** Whoever has waited longest comes first. */
const dueNow = (projects: readonly Watched[], now: number): Watched[] =>
  projects
    .filter((project) => isWanted(project) && lateness(project, now) >= 1)
    .sort((a, b) => lateness(b, now) - lateness(a, now));

/** Whether a round would change anything. A project that this computer helps since a moment ago has to be noted first. */
export const isAnyDue = (file: WatchFile, helped: readonly RepoRef[], now: number): boolean =>
  helped.some((project) => !find(file, project)?.helped) || dueNow(file.projects, now).length > 0;

/** One is on time. A new one is as urgent as one that waited twice as long as it should. */
function lateness(project: Watched, now: number): number {
  const { looked_at, go_on } = project;
  if (looked_at === null || looked_at > now) return 2;
  const state = stateOf(project, now);
  const often = isWatched(state, go_on) || state.state === 'unknown';
  return (now - looked_at) / (often ? EVERY : EVERY_OTHER);
}
