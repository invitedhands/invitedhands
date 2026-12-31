import { setTimeout as wait } from 'node:timers/promises';
import type { Context } from '../context.ts';
import { acquireLock, Busy } from '../state/lock.ts';
import type { Person } from './person.ts';
import { saidYes } from './setup.ts';

/** "Stop everything" is a line in the settings, so it reaches a job in any window, app or process of this person. */

const LOOK_MS = 500;
const PATIENCE_MS = 20_000;

/** Why nothing may run any more, or null. Settings that are gone or damaged allow nothing. `alone`: it started by itself. */
export function whyStopped(ctx: Context, alone = false): string | null {
  try {
    const config = ctx.configs.load();
    if (config === null) return 'your settings were removed';
    if (config.paused) return 'you stopped everything';
    return alone && !saidYes(config) ? 'you took back that jobs start by themselves' : null;
  } catch {
    return 'your settings could not be read';
  }
}

/**
 * Calls back once when the person stopped everything, wherever they did it. Returns how to end the watch. It has to see
 * it twice, because Windows can refuse to read a file at the very moment in which it is replaced.
 */
export function whenStopped(ctx: Context, stop: (why: string) => void, alone = false): () => void {
  let seen = false;
  const timer = setInterval(() => {
    const why = whyStopped(ctx, alone);
    if (why !== null && seen) {
      clearInterval(timer);
      stop(why);
    }
    seen = why !== null;
  }, LOOK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export function jobRuns(ctx: Context): boolean {
  try {
    acquireLock(ctx.paths.workLock, 0).release();
    return false;
  } catch (error) {
    if (error instanceof Busy) return true;
    throw error;
  }
}

/** Reaches every job at the latest half a second later. */
export const pauseAll = (ctx: Context): unknown =>
  ctx.configs.update((config) => ({ ...config, paused: true }));

/** Says what became of the job that was running, only once that is known. Empty when there was none. */
export async function untilOver(ctx: Context): Promise<string[]> {
  if (!jobRuns(ctx)) return [];
  const { sleep = wait } = ctx.deps;
  for (let waited = 0; waited < PATIENCE_MS; waited += 200) {
    await sleep(200);
    if (!jobRuns(ctx)) return ['The job that was running has ended.'];
  }
  return ['A job is still open in another window or app. It cannot go on, and its result cannot be sent.'];
}

type Stop = (why: string) => void;

/**
 * Whatever can end a running job: the person, and each of `watches`, which says how to end its watch. The first reason
 * counts, and the person reads it.
 */
export function stopping(
  person: Person,
  ...watches: ((stop: Stop) => () => void)[]
): { signal: AbortSignal; end: () => void } {
  const controller = new AbortController();
  const stop: Stop = (why) => {
    if (controller.signal.aborted) return;
    person.tell(`Stopping: ${why}.`);
    controller.abort(new Error(why));
  };
  const ends = [...watches, (each: Stop) => person.onStop(each)].map((watch) => watch(stop));
  return {
    signal: controller.signal,
    end: () => {
      for (const end of ends) end();
    },
  };
}

/** Something short that the person can stop. */
export async function whileWanted<T>(person: Person, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const stopListening = person.onStop((why) => controller.abort(new Error(why)));
  try {
    return await work(controller.signal);
  } finally {
    stopListening();
  }
}
