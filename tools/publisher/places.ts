import { existsSync, readdirSync, statfsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import type { Talk } from './talk.ts';

/** Where the folder with the usual key and its program lies: on a USB stick, or on this computer. */

const NAME = 'invitedhands-publisher';
/** On this computer, unless somebody names another file for the key. */
export const HOME = path.join(homedir(), `.${NAME}`);
/** Nothing hides on a stick, so there the name has no point in front. */
export const onStick = (stick: string): string => path.join(stick, NAME);
export const isOnStick = (home: string): boolean => path.basename(home) === NAME;
/** Where something was signed. What was signed is remembered next to the key. */
export const hereIn = (home: string | null | undefined): string =>
  home && isOnStick(home) ? 'with this stick' : 'on this computer';

export interface Drive {
  folder: string;
  gigabytes: number | null;
}

/** A person types this name into a terminal, which obeys some signs even between quotation marks. */
const IS_HARMLESS = /^[\p{L}\p{N} ._()+:/\\-]+$/u;

/** What is in this computer besides its own disk. No system says simply which of them are sticks. */
export function pluggedIn(): Drive[] {
  const { platform, env } = process;
  const own = env.SystemDrive?.toUpperCase();
  const all =
    platform === 'win32'
      ? [...'DEFGHIJKLMNOPQRSTUVWXYZ'].filter((one) => `${one}:` !== own).map((one) => `${one}:\\`)
      : (platform === 'darwin' ? ['/Volumes'] : ['/media', '/run/media'].map(ofPerson)).flatMap(foldersIn);
  return all
    .filter((folder) => IS_HARMLESS.test(folder) && existsSync(folder))
    .map((folder) => ({ folder, gigabytes: sizeOf(folder) }));
}

const ofPerson = (folder: string): string => path.join(folder, userInfo().username);

function foldersIn(folder: string): string[] {
  try {
    // The own disk of a Mac stands there as a link, and a link is no folder here.
    const all = readdirSync(folder, { withFileTypes: true }).filter((one) => one.isDirectory());
    return all.map(({ name }) => path.join(folder, name));
  } catch {
    return [];
  }
}

function sizeOf(folder: string): number | null {
  try {
    const { bsize, blocks } = statfsSync(folder);
    return Math.round((bsize * blocks) / 1e9);
  } catch {
    return null;
  }
}

/** The folder for the key. A stick is best, because nobody reaches what lies on it while it is not in. */
export async function askPlace(talk: Talk, drives: () => Drive[]): Promise<string> {
  for (;;) {
    const found = drives();
    const places = [...found.map(({ folder }) => onStick(folder)), HOME];
    const sizes = found.map(({ gigabytes }) => (gigabytes ? `  (${gigabytes} GB)` : ''));
    talk.say(
      'Where should the key live with which you sign new versions, and the program for it?',
      'Best is a USB stick that is only in this computer while you sign.',
      '',
      ...found.map(({ folder }, at) => `  ${at + 1}.  ${folder}${sizes[at]}`),
      `  ${places.length}.  this computer: ${HOME}`,
      '',
      found.length > 0
        ? 'If your stick is not in this list, put it in and press Enter.'
        : 'No USB stick is in this computer. Put one in and press Enter.',
    );
    const typed = await talk.ask('Which number?');
    const place = places[Number(typed) - 1];
    if (place) return place;
    if (typed) talk.say(`Please type a number from 1 to ${places.length}.`);
    talk.say('');
  }
}

/** Whoever looks at the changes for a while may have taken the stick out. */
export async function untilItIsIn(talk: Talk, home: string): Promise<void> {
  const stick = path.dirname(home);
  while (isOnStick(home) && !existsSync(stick))
    await talk.ask(`The USB stick with your key is not in (${stick}). Put it in and press Enter.`);
}
