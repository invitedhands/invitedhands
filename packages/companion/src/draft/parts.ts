import path from 'node:path';
import type { Opened, ProjectCommands } from './project.ts';
import { programOf } from './words.ts';

/**
 * A project can have parts with their own package.json or Makefile. Finds out in which of them a name is looked up:
 * `npm --prefix web run check` and `make -C web check` both mean the one in `web`.
 */

/** A folder that differs from run to run, such as `${{ matrix.package }}`. Every part can be meant. */
export const ANYWHERE = '*';
/** Stands for what a workflow fills in. */
export const EXPRESSION = '$EXPRESSION';

/** "$ROOT/tools" and "$(dirname "$0")/tools" */
export const PLACE = /^\$(?:\w+|\{\w+\}|\([^()]*\))\//;

/** The protocol names no file that lies deeper. A script can say `cd` thousands of times. */
const DEEPEST = 20;

/** The folder after `cd`. One that only the shell knows is most often the top one. */
export function moved(folder: string, to: string): string {
  const rest = to.replace(PLACE, '');
  if (rest.includes('$')) return rest.startsWith('$') && !rest.startsWith(EXPRESSION) ? '' : ANYWHERE;
  const start = rest !== to || folder === ANYWHERE ? '' : folder;
  const next = path.posix.join(start, rest);
  if (/^\.\.?(?:\/|$)/.test(next)) return '';
  return next.split('/').length > DEEPEST ? ANYWHERE : next.replace(/\/$/, '');
}

const LISTS = [
  'package.json',
  'GNUmakefile',
  'makefile',
  'Makefile',
  'justfile',
  'Justfile',
  '.justfile',
  'composer.json',
];
const MAX_PARTS = 200;

/** Options that name another place. Most of them take a value. */
interface Options {
  folder?: string[];
  /** The name of a part, or its folder. */
  part?: string[];
  /** Stands alone, and means all of them. */
  every?: string[];
  /** Stands alone as well, and means the top folder. */
  top?: string[];
  /** Another file in place of the Makefile. */
  file?: string[];
}
const OPTIONS: Readonly<Record<string, Options>> = {
  npm: { folder: ['--prefix', '-C'], part: ['--workspace', '-w'], every: ['--workspaces', '-ws'] },
  pnpm: {
    folder: ['--dir', '-C'],
    part: ['--filter', '-F'],
    every: ['--recursive', '-r'],
    top: ['--workspace-root', '-w'],
  },
  yarn: { folder: ['--cwd'], part: ['workspace'], every: ['workspaces', 'foreach'] },
  bun: { folder: ['--cwd'], part: ['--filter', '-F'] },
  make: { folder: ['--directory', '-C'], file: ['--file', '--makefile', '-f'] },
  gmake: { folder: ['--directory', '-C'], file: ['--file', '--makefile', '-f'] },
  just: { folder: ['--working-directory', '-d'], file: ['--justfile', '-f'] },
  composer: { folder: ['--working-dir', '-d'] },
};
/** They run the script of a name in all parts that have it. */
const ACROSS = new Set(['turbo', 'nx', 'lerna']);
/** They run several scripts of the same package.json: `run-s lint test:*` */
const SEVERAL = new Set(['npm-run-all', 'npm-run-all2', 'run-s', 'run-p', 'concurrently']);

/** What a name in a command runs, and the folder in which it does. */
export interface OpenedPart extends Opened {
  start: string;
  /** Nobody knows for sure that it runs. One file too many does no harm where files are looked for. */
  is_guess?: true;
}

export function opensIn(words: readonly string[], folder: string, project: ProjectCommands): OpenedPart[] {
  // `npx turbo@2 run lint`
  const name = programOf(words[0] ?? '').replace(/@[\w.^~-]+$/, '');
  if (SEVERAL.has(name)) return several(words, folder, project);
  if (name === 'node') return started(words, folder, project);
  // `pnpm turbo run lint` starts turbo.
  if (Object.hasOwn(OPTIONS, name) && (ACROSS.has(words[1] ?? '') || RELEASERS.has(words[1] ?? '')))
    return opensIn(words.slice(1), folder, project);
  if (RELEASERS.has(name)) return released(name, words, folder, project);
  if (ACROSS.has(name)) return across(words, project);
  if (!Object.hasOwn(OPTIONS, name)) return [];
  const { rest, folders, list, is_sure } = placesIn(words, OPTIONS[name]!, folder, project);
  const found = folders.flatMap((part) => opened(rest, part, list, project));
  if (found.length > 0) return is_sure ? found : found.map(guess);
  // The workflow may have made or fetched that folder, so its name says nothing here.
  return partsOf(project).flatMap((part) => opened(rest, part, null, project).map(guess));
}
const guess = (part: OpenedPart): OpenedPart => ({ ...part, is_guess: true });

/**
 * The one part of the project in which a package manager or a similar program looks for names, and its words without the
 * options that name another place. Null when it could be several, or one that is not here.
 */
export function placeOf(
  words: readonly string[],
  folder: string,
  project: ProjectCommands,
): { rest: string[]; folder: string; part: ProjectCommands } | null {
  const options = OPTIONS[programOf(words[0] ?? '')] ?? {};
  const { rest, folders, list, is_sure } = placesIn(words, options, folder, project);
  const [only = '', ...others] = folders;
  return is_sure && others.length === 0 ? { rest, folder: only, part: project.part(only, list) } : null;
}

/** These make a version or publish, most often of every package, and call the package manager for it. */
const RELEASERS = new Set(['changeset', 'lerna', 'semantic-release', 'release-it', 'np']);

function released(
  name: string,
  words: readonly string[],
  folder: string,
  project: ProjectCommands,
): OpenedPart[] {
  const action = name === 'changeset' || name === 'lerna' ? words[1] : 'publish';
  if (action !== 'publish' && action !== 'version') return [];
  return [...new Set([folder, ...partsOf(project)])].flatMap((part) =>
    opened(['npm', action], part, null, project),
  );
}

function opened(
  words: readonly string[],
  folder: string,
  list: string | null,
  project: ProjectCommands,
): OpenedPart[] {
  return project
    .part(folder, list)
    .opens(words)
    .map((found) => ({ ...found, start: folder }));
}

/** `node --run lint` */
function started(words: readonly string[], folder: string, project: ProjectCommands): OpenedPart[] {
  const at = words.findIndex((word) => word === '--run' || word.startsWith('--run='));
  const script = at < 0 ? undefined : (words[at]!.split('=')[1] ?? words[at + 1]);
  return script === undefined ? [] : opensIn(['npm', 'run', script], folder, project);
}

/** Names can have a `*`, and `concurrently` takes whole commands as well. */
function several(words: readonly string[], folder: string, project: ProjectCommands): OpenedPart[] {
  const wanted = words.slice(1).filter((word) => !word.startsWith('-'));
  const scripts = [...(project.part(nearest(folder, 'npm', project)).scripts?.keys() ?? [])];
  return wanted.flatMap((word) => {
    if (/\s/.test(word)) return [{ file: null, name: null, lines: [word], start: folder }];
    const parts = word.replace(/^npm:/, '').split(/\*{1,2}/);
    const names =
      parts.length === 1
        ? parts
        : scripts.filter((name) => name.startsWith(parts[0]!) && name.endsWith(parts.at(-1)!));
    return names.flatMap((name) => opensIn(['npm', 'run', name], folder, project));
  });
}

/** `turbo run lint test`, `nx run-many --targets=lint,test` and `nx run web:lint` */
function across(words: readonly string[], project: ProjectCommands): OpenedPart[] {
  const names = words.slice(1).flatMap((word) => word.replace(/^-[\w-]*=/, '').split(/[,:]/));
  return [...new Set(names)].flatMap((name) =>
    partsOf(project).flatMap((part) => opened(['npm', 'run', name], part, null, project).map(guess)),
  );
}

/** Takes the options that name a place out of a command. */
function placesIn(words: readonly string[], options: Options, folder: string, project: ProjectCommands) {
  const rest: string[] = [];
  let start = folder;
  let parts: readonly string[] | null = folder === ANYWHERE ? partsOf(project) : null;
  let list: string | null = null;
  let is_sure = folder !== ANYWHERE;
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    // What follows belongs to the script.
    if (word === '--') {
      rest.push(...words.slice(at));
      break;
    }
    if (options.every?.includes(word)) {
      parts = partsOf(project);
      is_sure = false;
      continue;
    }
    if (options.top?.includes(word)) {
      parts = [''];
      continue;
    }
    const option = valueIn(word, words[at + 1], options);
    if (!option) {
      rest.push(word);
      continue;
    }
    if (option.next) at++;
    if (option.kind === 'file') list = option.value;
    else if (option.kind === 'part') {
      const found = named(option.value, folder, project);
      parts = [...(parts ?? []), ...(found.length > 0 ? found : partsOf(project))];
      is_sure &&= found.length > 0;
    } else if (option.value.includes('$')) {
      parts = partsOf(project);
      is_sure = false;
    } else start = moved(start, option.value);
  }
  if (start === ANYWHERE) is_sure = false;
  return { rest, list, folders: parts ?? [nearest(start, words[0]!, project)], is_sure };
}

/** `-C web`, `-Cweb`, `--prefix web` and `--prefix=web` */
function valueIn(word: string, next: string | undefined, options: Options) {
  for (const kind of ['folder', 'part', 'file'] as const)
    for (const name of options[kind] ?? []) {
      if (word === name) return { kind, value: next ?? '', next: true };
      const glued = name.startsWith('--') ? `${name}=` : name;
      if (/^-/.test(name) && word.startsWith(glued))
        return { kind, value: word.slice(glued.length), next: false };
    }
  return null;
}

/** All folders with a package.json, a Makefile or another list of names. */
const partsOf = (project: ProjectCommands): readonly string[] =>
  project.once('parts', () => {
    const lists = project.tree.files.filter((file) => LISTS.includes(path.posix.basename(file)));
    return [...new Set(lists.map(folderOf))].slice(0, MAX_PARTS);
  });

const folderOf = (file: string): string => (file.includes('/') ? path.posix.dirname(file) : '');

/** By folder, by name, or by the name without its scope. Nothing for a pattern such as `./packages/*`. */
function named(value: string, folder: string, project: ProjectCommands): readonly string[] {
  const start = folder === ANYWHERE ? '' : folder;
  return partsOf(project).filter((part) => {
    if (part === path.posix.normalize(path.posix.join(start, value)).replace(/\/$/, '')) return true;
    const name = project.part(part).name;
    return name !== null && (name === value || name.endsWith(`/${value}`));
  });
}

/** Package managers and `just` also look in the folders above. */
function nearest(folder: string, program: string, project: ProjectCommands): string {
  if (folder === ANYWHERE || /make$/.test(program)) return folder;
  const names = programOf(program) === 'just' ? ['justfile', 'Justfile', '.justfile'] : ['package.json'];
  for (let now = folder; ; now = folderOf(now)) {
    if (names.some((name) => project.files.has(path.posix.join(now, name)))) return now;
    if (now === '') return folder;
  }
}
