import { readdirSync, readFileSync, statSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import path from 'node:path';
import { type Files, isPart } from './package.ts';

/** A package as it lies on this computer, with its libraries. */

/** What starts it. The timer has a copy of this file. */
export const START = 'companion/start.mjs';

export interface OwnPackage {
  version: string;
  files: Files;
  /** Each library with the files that belong to it. */
  libraries: ReadonlyMap<string, Files>;
}

/** The whole package in memory, about 10 MB with the libraries. */
export function readOwn(folder: string): OwnPackage {
  const files = readFiles(folder, isPart);
  const { version, dependencies } = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')) as {
    version: string;
    dependencies: Record<string, string>;
  };
  return { version, files, libraries: ownLibraries(Object.keys(dependencies), folder) };
}

/**
 * From the `node_modules` of the package itself, or else from the one that the package lies in, where npm puts what it
 * needs. Never from further up: a folder there can belong to a project of anybody.
 */
function ownLibraries(names: readonly string[], folder: string): OwnPackage['libraries'] {
  // `…/node_modules/name`, or `…/node_modules/@scope/name`.
  let around = path.dirname(path.resolve(folder));
  if (path.basename(around).startsWith('@')) around = path.dirname(around);
  const trees = [path.join(folder, 'node_modules')];
  if (path.basename(around) === 'node_modules') trees.push(around);
  return new Map(
    names.map((name) => {
      const found = trees
        .map((tree) => path.join(tree, name))
        .find((place) => statSync(place, { throwIfNoEntry: false })?.isDirectory());
      if (!found) throw new Error(`${name} is missing`);
      return [name, readFiles(found, () => true)];
    }),
  );
}

/** As the code in this folder finds them, also above it. For our own source, where npm puts them at the top. */
export const readLibraries = (names: readonly string[], folder: string): OwnPackage['libraries'] =>
  new Map(
    names.map((name) => {
      const manifest = findPackageJSON(name, path.join(folder, 'package.json'));
      if (!manifest) throw new Error(`${name} is missing`);
      return [name, readFiles(path.dirname(manifest), () => true)];
    }),
  );

/** Ordinary files only, and never through a link. */
function readFiles(folder: string, belongs: (name: string) => boolean): Files {
  const files = new Map<string, Uint8Array>();
  const walk = (prefix: string): void => {
    for (const entry of readdirSync(path.join(folder, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(`${name}/`);
      } else if (entry.isFile() && belongs(name)) files.set(name, readFileSync(path.join(folder, name)));
    }
  };
  walk('');
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}
