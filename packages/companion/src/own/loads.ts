import { isBuiltin } from 'node:module';
import path from 'node:path';

/**
 * What the scripts of a workflow load: a release script is often one line that calls a file next to it. JavaScript and
 * TypeScript are followed. "Sure" is only what was followed to its end: a script that starts another program, or that
 * loads a file by a name which it works out, can run any file of the project.
 */

export interface Sources {
  /** Null when it is too large or no text. */
  text(path: string): string | null;
  has(path: string): boolean;
  /** A name that stands for a folder of the project, and not for a package from a registry. */
  isOwnPackage(name: string): boolean;
}
export interface Loaded {
  paths: ReadonlySet<string>;
  sure: boolean;
}

const MOST_FILES = 2000;
const JAVASCRIPT = /\.[cm]?[jt]sx?$/i;
const ENDINGS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx', '.json'];

const NAME = /(['"`])([^'"`$\n]{1,300})\1/.source;
const LOADS = new RegExp(`(?:\\bfrom|\\bimport|\\b(?:require|import)\\s{0,9}\\()\\s{0,9}${NAME}`, 'g');
const CALLS = /\b(?:require|import)\s{0,9}\(/g;
const PLAIN_CALLS = new RegExp(`\\b(?:require|import)\\s{0,9}\\(\\s{0,9}${NAME}\\s{0,9}[,)]`, 'g');

/** With one of these a script can start something that its text does not name. */
const STARTS_MORE =
  /child_process|worker_threads|\bcreateRequire\b|\beval\s{0,9}\(|\bnew\s+Function\b|\bdlopen\b|getBuiltinModule|\bregister(?:Hooks)?\s{0,9}\(|\bDeno\b|\bBun\b|import\.meta\.(?:glob|require|resolve)|mainModule|\brequire\s{0,9}[.[]|[=,(]\s{0,9}require\s{0,9}(?:[,);]|$)|\bprocess\.binding\b/m;
const STARTING_PARTS = new Set(
  ['child_process', 'worker_threads', 'cluster', 'vm', 'module', 'repl', 'inspector', 'test', 'wasi'].flatMap(
    (name) => [name, `node:${name}`],
  ),
);
/** Packages that load no file of the project by themselves. All others may read a file with settings, or a plugin. */
const HARMLESS_PACKAGES = new Set([
  ...['semver', 'chalk', 'picocolors', 'kleur', 'colorette', 'ansi-colors', 'minimist', 'mri', 'commander'],
  ...[
    'fast-glob',
    'glob',
    'globby',
    'tinyglobby',
    'minimatch',
    'picomatch',
    'micromatch',
    'fs-extra',
    'rimraf',
  ],
  ...[
    'js-yaml',
    'yaml',
    'smol-toml',
    '@iarna/toml',
    'ini',
    'json5',
    'jsonc-parser',
    'zod',
    'lodash',
    'dayjs',
  ],
  ...['date-fns', 'undici', 'node-fetch', 'axios', 'got', 'prompts', 'ora', 'p-map', 'p-limit', 'mime'],
  ...['@octokit/rest', '@octokit/core', '@octokit/graphql', '@actions/core', '@actions/github'],
]);

/** What one file says about others. Many workflows start the same scripts, so each file is read once. */
interface Read {
  loads: readonly string[];
  sure: boolean;
}

export function loader(files: Sources): (scripts: Iterable<string>) => Loaded {
  const known = new Map<string, Read>();
  return (scripts) => {
    const paths = new Set(scripts);
    let sure = true;
    for (const file of paths) {
      if (paths.size > MOST_FILES) return { paths, sure: false };
      const it = known.get(file) ?? read(file, files);
      known.set(file, it);
      for (const one of it.loads) paths.add(one);
      sure &&= it.sure;
    }
    return { paths, sure };
  };
}

function read(file: string, files: Sources): Read {
  const text = files.text(file);
  if (/\.json$/i.test(file)) return { loads: [], sure: true };
  if (text === null || !(JAVASCRIPT.test(file) || /^#!.*\bnode\b/.test(text)))
    return { loads: [], sure: false };
  const loads: string[] = [];
  let sure =
    !STARTS_MORE.test(text) &&
    (text.match(CALLS)?.length ?? 0) === (text.match(PLAIN_CALLS)?.length ?? 0) &&
    files.has(file);
  for (const [, , name = ''] of text.matchAll(LOADS)) {
    const found = /^\.{1,2}(?:\/|$)/.test(name) ? resolve(path.posix.dirname(file), name, files) : null;
    if (found) loads.push(...found);
    sure &&= found ? found.length > 0 : isHarmlessPackage(name, files);
  }
  return { loads: [...new Set(loads)], sure };
}

function isHarmlessPackage(name: string, files: Sources): boolean {
  if (isBuiltin(name)) return !STARTING_PARTS.has(name.split('/')[0]!);
  const whole = name
    .split('/')
    .slice(0, name.startsWith('@') ? 2 : 1)
    .join('/');
  return HARMLESS_PACKAGES.has(whole) && !files.isOwnPackage(whole);
}

/**
 * The way Node.js and the tools for TypeScript find a file. There, `./x.js` can stand for `x.ts`. Which one it is
 * depends on the tool, so all that exist count.
 */
function resolve(folder: string, name: string, files: Sources): string[] {
  const written = path.posix.join(folder, name).replace(/\/$/, '');
  if (written.startsWith('..')) return [];
  const other = /\.[cm]?jsx?$/.test(written)
    ? [written.replace(/js(x?)$/, 'ts$1'), written.replace(/jsx?$/, 'tsx')]
    : [];
  const exact = [written, ...new Set(other)].filter((option) => files.has(option));
  if (exact.length > 0) return exact;
  const ended = ENDINGS.map((ending) => written + ending).filter((option) => files.has(option));
  return ended.length > 0
    ? ended
    : ENDINGS.map((ending) => `${written}/index${ending}`).filter((option) => files.has(option));
}
