import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The package that this very program runs from, as npm or an assistant put it on this computer. */

export * from './on-disk.ts';

/** Null when it runs from the source, as developers start it. */
export const ownFolder = (): string | null =>
  path.extname(import.meta.url) === '.js' ? fileURLToPath(new URL('../../', import.meta.url)) : null;

/**
 * What the settings of another program have to name. `start.mjs` picks the version, so this holds after an update as
 * well. It is the one that the person started, also when a newer version works in its place.
 */
export function startFile(): string {
  const [, started = ''] = process.argv;
  const file = existsSync(started) ? realpathSync(started) : '';
  return path.basename(file) === 'start.mjs' ? file : fileURLToPath(import.meta.resolve('../cli.ts'));
}

/** From the one place that names it: the `package.json` two folders above, in the package and in the source. */
export function ownVersion(): string {
  const file = new URL('../../package.json', import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
}

/** What a report of a mistake has to say. */
export const versionAndSystem = (platform: NodeJS.Platform): string =>
  `version ${ownVersion()}, on ${platform} ${process.arch}`;
