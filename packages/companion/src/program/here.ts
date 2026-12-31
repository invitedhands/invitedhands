import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { alone } from '../flow/alone.ts';
import { ourProject, PUBLISHER_KEYS, type PublisherKeys } from './lines.ts';
import { ownFolder, ownVersion, readOwn } from './own.ts';
import type { UpdateDeps } from './update.ts';

/** What the rest of the program calls about its own versions. */

export type Updates = Omit<UpdateDeps, 'now' | 'fetch' | 'store' | 'board'>;

/** Undefined as long as nobody has made the keys, and for a program that runs from the source. */
export function updatesHere(
  keys: PublisherKeys | null = PUBLISHER_KEYS,
): (() => Promise<Updates>) | undefined {
  const folder = ownFolder();
  if (keys === null || folder === null) return undefined;
  return async () => {
    // Only when it is needed, so that every command starts fast. All that fetches the next version is loaded here,
    // because a new version has to load it in its trial. Without that part, it could never be replaced.
    const [{ loadProject }, { startsWell }] = await Promise.all([
      import('../workspace/index.ts'),
      import('./trial.ts'),
      import('./update.ts'),
      import('./seen.ts'),
    ]);
    return {
      ...{ keys, running: ownVersion(), node: process.versions.node, startsWell, load: loadProject },
      ...{ project: ourProject(), own: () => readOwn(folder) },
    };
  };
}

async function look(ctx: Context) {
  const { updates, now, fetch } = ctx.deps;
  if (!updates) return null;
  const [update, { SeenStore }] = await Promise.all([import('./update.ts'), import('./seen.ts')]);
  const deps: UpdateDeps = {
    ...(await updates()),
    now,
    fetch,
    board: boardOf(ctx),
    store: new SeenStore(ctx.paths),
  };
  return { update, deps, found: await update.readList(deps) };
}

/** Null as well when nobody can read the settings. GitHub has the same list, and a repair has to arrive all the same. */
function boardOf(ctx: Context): string | null {
  try {
    return ctx.configs.load()?.board ?? null;
  } catch {
    return null;
  }
}

/** One sentence when this version must not start any volunteer work, or null. Asks GitHub at most once an hour. */
export async function whyThisVersionRests(ctx: Context): Promise<string | null> {
  const all = await look(ctx);
  return all?.update.whyItRests(all.found, all.deps.running, ctx.deps.now()) ?? null;
}

export async function refuseEndedVersion(ctx: Context): Promise<void> {
  const why = await whyThisVersionRests(ctx);
  if (why) throw new CliError(EXIT.blocked, why);
}

/** For the timer: takes a new version when there is one. The next start uses it. */
export async function updateAlone(ctx: Context): Promise<void> {
  const place = ctx.deps.system?.place ?? null;
  const all = place && (await look(ctx));
  if (all) await alone(ctx, () => all.update.takeNewVersion(all.deps, place, all.found));
}

/** For whoever asks how things are. Null when there is nothing to say, and as long as nobody has made the keys. */
export async function aboutThisVersion(ctx: Context): Promise<string | null> {
  const all = await look(ctx);
  if (!all) return null;
  const now = ctx.deps.now();
  return all.update.whyItRests(all.found, all.deps.running, now) ?? all.update.aboutUpdates(all.found, now);
}
