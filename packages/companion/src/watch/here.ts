import { type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { SeenStore } from '../program/seen.ts';
import { isIgnored } from '../repositories.ts';
import { StateError } from '../state/files.ts';
import { isAnyDue, lookAround } from './look.ts';
import { type Shown, whatToShow } from './show.ts';
import { find, isAsked, WatchStore } from './store.ts';

/** What the rest of the program calls about the watch. */

/** When this is off, nothing of the watch is asked, done or shown. */
export const WATCH_ON: boolean = true;

const DAY = 86_400_000;

export const isOn = ({ deps }: Context): boolean => deps.watch === true;
export const watchStore = ({ paths }: Context): WatchStore => new WatchStore(paths);

/** From memory. Throws when the file cannot be read, and the person has to hear that. */
export function shownHere(ctx: Context): Shown[] {
  const now = ctx.deps.now();
  return whatToShow(watchStore(ctx).load(), [], now, new SeenStore(ctx.paths).signedLately(now));
}

/** By the name that the person knows, or by the one that it has now. */
export function shownFor(ctx: Context, repo: RepoRef): Shown | undefined {
  const known = find(watchStore(ctx).load(), repo);
  const key = known && repoKey(known.remembered ?? known.asked);
  return shownHere(ctx).find(({ project }) => repoKey(project) === key);
}

/** Those that the person chose, and those for which this computer did something in the last month. */
export function helpedHere(ctx: Context): RepoRef[] {
  const config = ctx.configs.load();
  if (!config || config.consent.network === null) return [];
  const since = ctx.deps.now() - 30 * DAY;
  const lately = ctx.history.read().entries.filter(({ at }) => at > since);
  return [...config.projects, ...lately]
    .filter((project) => !isIgnored(config, project))
    .map(({ owner, name }) => ({ owner, name }));
}

/** The yes for the timer. It has nothing to do with jobs, and counts as long as there is something to watch. */
export function looksByItself(ctx: Context): boolean {
  if (!isOn(ctx)) return false;
  const { by_itself: answer, projects } = watchStore(ctx).load();
  return answer?.yes === true && projects.some(isAsked);
}

/**
 * Somebody who saves the policy of a project does not have to say once more whose it is. A file that cannot be read does
 * not stop them, and every screen of the watch says so.
 */
export function noteMine(ctx: Context, repo: RepoRef | null): void {
  if (!isOn(ctx) || repo === null) return;
  const store = watchStore(ctx);
  try {
    if ((find(store.load(), repo)?.mine ?? null) === null) store.maintain(repo);
  } catch (error) {
    if (!(error instanceof StateError)) throw error;
  }
}

// ---------------------------------------------------------------- looking

export const isDue = (ctx: Context): boolean =>
  isOn(ctx) && isAnyDue(watchStore(ctx).load(), helpedHere(ctx), ctx.deps.now());

/** Can take some minutes, and asks nobody anything when nothing is due. */
export async function lookNow(ctx: Context, signal?: AbortSignal): Promise<void> {
  if (!isOn(ctx)) return;
  const { fetch, now } = ctx.deps;
  const stoppable: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: AbortSignal.any([signal, init?.signal].flatMap((one) => one ?? [])) });
  const world = { store: watchStore(ctx), now, fetch: signal ? stoppable : fetch };
  await lookAround({ ...world, ...(signal ? { signal } : {}) }, helpedHere(ctx));
}

/** For the timer, where nobody reads an error. Every screen says when the file is damaged. */
export const lookAlone = (ctx: Context): Promise<void> => lookNow(ctx).catch(() => undefined);

interface Looking {
  over: Promise<void>;
  end: AbortController;
}
const looking = new WeakMap<Context, Looking>();

/** Begins to look when something is due, while the person does something else. Returns whether it looks now. */
export function lookMeanwhile(ctx: Context): boolean {
  if (looking.has(ctx)) return true;
  if (!isDue(ctx)) return false;
  const end = new AbortController();
  const over = lookNow(ctx, end.signal)
    .catch(() => undefined)
    .finally(() => looking.delete(ctx));
  looking.set(ctx, { over, end });
  return true;
}

/** Before the program ends. Otherwise it would go on for minutes, and nobody could see why. */
export async function stopLooking(ctx: Context): Promise<void> {
  const now = looking.get(ctx);
  now?.end.abort();
  await now?.over;
}
