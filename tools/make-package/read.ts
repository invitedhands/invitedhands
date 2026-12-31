import { globSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNeeded } from './build.ts';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// A name that begins with a point is found only when the pattern says so.
const PLUGIN = 'packages/plugins/claude-code';
const PLACES = [
  '*',
  'packages/*/package.json',
  'packages/*/src/**',
  `${PLUGIN}/**`,
  `${PLUGIN}/.*`,
  `${PLUGIN}/.*/**`,
];

/** Everything that the package is made of, out of a copy of this project. */
export function readSource(root = ROOT): Map<string, Uint8Array> {
  const names = globSync(PLACES, { cwd: root });
  const wanted = names.map((name) => name.replaceAll('\\', '/')).filter(isNeeded);
  const real = realpathSync(root);
  // A link could lead to any file of this person, which would then be in the package.
  const files = wanted.filter((name) => {
    const file = path.join(root, name);
    const found = lstatSync(file);
    if (found.isSymbolicLink() || realpathSync(file) !== path.join(real, name))
      throw new Error(`${name} is a link or lies behind one. The package takes ordinary files only.`);
    // A second name of a file cannot be told from the first one, so it could be a file from anywhere.
    if (found.isFile() && found.nlink > 1)
      throw new Error(`${name} is a hard link. The package takes ordinary files only.`);
    return found.isFile();
  });
  files.sort();
  return new Map(files.map((name) => [name, readFileSync(path.join(root, name))]));
}
