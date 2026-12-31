import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.ts';
import { rowsOf } from '../mcp/rows.ts';
import { ensurePrivateDir, lstatOrNull, removePrivate, writePrivate } from '../state/files.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * Something long that a person wants to read, such as a change before it is sent. A form shows four rows, so it goes into
 * a file that only this person can open. Each question has a file of its own, or a second window of the assistant would
 * put another text into the one that the person is reading.
 */

const NAME = /^read-[0-9a-f]{6}\.txt$/;
const DAY = 24 * 60 * 60 * 1000;

/** All that are there now. Uninstalling takes them along. */
export function filesToRead({ stateDir }: StatePaths): string[] {
  if (!lstatOrNull(stateDir)?.isDirectory()) return [];
  return readdirSync(stateDir)
    .filter((name) => NAME.test(name))
    .map((name) => path.join(stateDir, name));
}

/** In one row of a form wherever that is possible, so that somebody can copy it. Windows knows no short word for the home. */
function inOneRow(file: string, { home, platform }: Context['deps']): string {
  const [whole] = rowsOf(file);
  return whole === file || platform === 'win32' || home === '' || !file.startsWith(`${home}/`)
    ? file
    : `~${file.slice(home.length)}`;
}

export interface ToRead {
  /** Two lines that say where it is. */
  said: string;
  /** For after the answer. */
  forget(): void;
}

export async function openToRead(ctx: Context, text: string): Promise<ToRead> {
  const { paths, deps } = ctx;
  ensurePrivateDir(paths.stateDir);
  // From a program that was ended before the answer came.
  for (const old of filesToRead(paths))
    if (deps.now() - (lstatOrNull(old)?.mtimeMs ?? 0) > DAY) removePrivate(old);
  const file = path.join(paths.stateDir, `read-${randomBytes(3).toString('hex')}.txt`);
  writePrivate(file, `${text.trim()}\n`);
  // Some programs cannot read hidden folders, so it never says only that it is open. The path has a line of its own, or a
  // form could break it.
  const opened = await deps.openText?.(file);
  return {
    said: `${opened ? 'It should be open now. It is in this file:' : 'It is in this file:'}\n${inOneRow(file, deps)}`,
    forget: () => void removePrivate(file),
  };
}
