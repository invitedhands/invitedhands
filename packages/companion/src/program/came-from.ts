import { existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { System } from '../background/timer.ts';
import { lstatOrNull, readPrivate, writePrivate } from '../state/files.ts';
import { START, startFile } from './own.ts';
import type { ProgramPlace } from './place.ts';

/**
 * Where the person installed this program. The timer starts a copy of ours, so it would go on for years after somebody
 * removed the plugin or the package, and they would not know why.
 */

const FromSchema = z.object({
  /** The folders from which the person started it, newest first. The plugin and npm can both have one. */
  folders: z.array(z.string().max(4096)).max(5),
  /** When all of them were gone for the first time. An update takes them away for a moment, too. */
  gone_at: z.int().nullable(),
  /** The Node.js that the timer starts. Many people get a new one in a new folder, and the old folder goes away. */
  node: z.string().max(4096).nullable().catch(null).default(null),
});
type From = z.infer<typeof FromSchema>;

const MOST = 5;
/**
 * A folder can be on a drive that is not connected for a week, or somebody moved it and has not started it since. Nothing
 * starts meanwhile, so nobody has to hurry.
 */
export const GONE_DAYS = 30;
const GONE_MS = GONE_DAYS * 24 * 60 * 60 * 1000;
/** Claude Code puts this into the folder of a plugin that was removed or replaced, and deletes the folder much later. */
const REPLACED = '.orphaned_at';
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

const fileIn = ({ paths }: ProgramPlace): string => path.join(paths.folder, 'from.json');

function read(place: ProgramPlace): From {
  try {
    return FromSchema.parse(JSON.parse(readPrivate(fileIn(place)) ?? ''));
  } catch {
    return { folders: [], gone_at: null, node: null };
  }
}

const write = (place: ProgramPlace, from: From): void =>
  writePrivate(fileIn(place), `${JSON.stringify(from, null, 2)}\n`);

/** Null from the source, and when our own copy was started: that one says nothing about what the person installed. */
export function installedAt(place: ProgramPlace): string | null {
  const file = startFile();
  if (path.basename(file) !== path.basename(START)) return null;
  const { folder } = place.paths;
  const isOurs = existsSync(folder) && file.startsWith(realpathSync(folder) + path.sep);
  return isOurs ? null : path.dirname(path.dirname(file));
}

/** With each start, because a plugin gets a new folder with every version. Nothing before the timer has a copy. */
export function rememberWhereFrom({ place, from = null }: Pick<System, 'place' | 'from'>): void {
  if (!place || from === null || !lstatOrNull(place.paths.folder)) return;
  const known = read(place);
  if (known.folders[0] === from && known.gone_at === null) return;
  // One for each plugin, or its versions would leave no room for a package that npm installed. See `besides`.
  const others = known.folders.filter((folder) => folder !== from && !isSamePlugin(folder, from));
  try {
    write(place, { ...known, folders: [from, ...others].slice(0, MOST), gone_at: null });
  } catch {
    // A full disk is no reason to refuse the command that somebody typed.
  }
}

export function rememberNode({ place }: Pick<System, 'place'>, node: string): void {
  if (place) write(place, { ...read(place), node });
}

/** False only when it is known which one the timer starts, and that one is not there any more. */
export function hasItsNode({ place }: Pick<System, 'place'>): boolean {
  const node = place ? read(place).node : null;
  return node === null || existsSync(node);
}

const isSamePlugin = (one: string, other: string): boolean =>
  [one, other].every((folder) => VERSION.test(path.basename(folder))) &&
  path.dirname(one) === path.dirname(other);

const isThere = (folder: string): boolean =>
  existsSync(path.join(folder, START)) && !existsSync(path.join(folder, REPLACED));

/** The folder of a newer version of the same plugin stands beside the old one, and nobody may have started it yet. */
function besides(folder: string): string[] {
  if (!VERSION.test(path.basename(folder))) return [];
  const all = path.dirname(folder);
  return existsSync(all)
    ? readdirSync(all)
        .filter((name) => VERSION.test(name))
        .map((name) => path.join(all, name))
    : [];
}

/**
 * `gone`: nothing may start as long as that is so. `for_good`: it stayed like that for a month. Without a note nobody
 * knows, and that is no reason to stop.
 */
export function isInstalled({ place }: Pick<System, 'place'>, now: number): 'yes' | 'gone' | 'for_good' {
  const known = place ? read(place) : null;
  if (!place || !known || known.folders.length === 0) return 'yes';
  if (known.folders.flatMap((folder) => [folder, ...besides(folder)]).some(isThere)) {
    if (known.gone_at !== null) write(place, { ...known, gone_at: null });
    return 'yes';
  }
  // A clock that was ahead must not make it a month at once, or never.
  if (known.gone_at === null || known.gone_at > now) write(place, { ...known, gone_at: now });
  return known.gone_at !== null && now - known.gone_at >= GONE_MS ? 'for_good' : 'gone';
}
