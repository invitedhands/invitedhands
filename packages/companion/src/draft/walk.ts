import path from 'node:path';
import { globProblem } from '@invitedhands/protocol';
import type { ProjectFiles } from './files.ts';
import { ANYWHERE, moved, type OpenedPart, opensIn, PLACE } from './parts.ts';
import type { ProjectCommands } from './project.ts';
import { inner, startedBehind, withoutWrappers } from './words.ts';

/**
 * Follows a command into the scripts and targets of a project, line by line, and knows in which folder each line runs.
 * Whoever wants to know something about a command asks here, so that all of them see the same.
 */

const MAX_DEPTH = 6;
const MAX_LINES = 1000;
const MAX_CHARS = 5000;

/** Where a line stands, and where it runs. */
export interface Place {
  /** The file that it stands in. Null for the command itself. */
  from: string | null;
  folder: string;
  /** The innermost script or target around it. */
  within: string | null;
  /** False when it may not run at all, or when it runs without being named. */
  is_named: boolean;
}
export const START: Place = { from: null, folder: '', within: null, is_named: true };

/** Why a line was not followed. `loop`: it leads to itself, or too far. `end`: enough lines were read. */
type Unread = 'late' | 'loop' | 'end' | 'long' | 'quote';

export interface Ran {
  words: readonly string[];
  /** The same words, each with the file of the project that it names. */
  named: readonly Named[];
  /** The folder in which it runs. */
  folder: string;
  /** What it runs in the project was found, and each line of that is told as well. */
  opened: boolean;
  /** The script that a shell reads, and the files that a Makefile includes. */
  files: readonly string[];
  /** The programs in front of it, such as `sudo`. */
  wrappers: readonly string[];
}

export interface RanLine extends Place {
  text: string;
  commands: readonly Ran[];
  /** The same words again from a later one on, which may start something: `npm test` in `c8 npm test`. */
  guesses: readonly Ran[];
  /** Null when all of it could be taken apart. */
  unread: Unread | null;
}

/** Each line is told once, however many ways lead to it. */
export class Walk {
  readonly #project: ProjectCommands;
  readonly #seen = new Set<string>();
  /** The lines that lead to the present one. */
  readonly #above = new Set<string>();

  constructor(project: ProjectCommands) {
    this.#project = project;
  }

  /** One shell reads all these lines, so a `cd` counts for those after it. */
  *shell(lines: readonly string[], place: Place): Generator<RanLine, void> {
    let { folder } = place;
    for (const line of lines) folder = yield* this.line(line, { ...place, folder });
  }

  /** Returns the folder that the line ends in. */
  *line(text: string, place: Place): Generator<RanLine, string> {
    const { from, folder, is_named } = place;
    if (/^\s*(?:#|$)/.test(text)) return folder;
    const key = `${is_named} ${folder}\n${text}`;
    const { opened, end, ...line } = lookAt(text, from, folder, this.#project);
    const isLoop = this.#above.has(key);
    if (this.#seen.has(key) && !isLoop) return end;
    const skipped = this.#project.files.late()
      ? 'late'
      : isLoop || this.#above.size > MAX_DEPTH
        ? 'loop'
        : this.#seen.size >= MAX_LINES
          ? 'end'
          : null;
    if (skipped) {
      yield { ...place, text, commands: [], guesses: [], unread: skipped };
      return end;
    }
    this.#seen.add(key);
    this.#above.add(key);
    yield { ...place, text, ...line };
    for (const part of inner(text)) yield* this.line(part, place);
    for (const { file, name, lines, start, shell, is_guess, by_itself } of opened) {
      const inside: Place = {
        from: file ?? from,
        folder: start,
        within: name ?? place.within,
        is_named: is_named && !is_guess && !by_itself,
      };
      if (shell) yield* this.shell(lines, inside);
      else for (const one of lines) yield* this.line(one, inside);
    }
    this.#above.delete(key);
    return end;
  }
}

interface Look extends Pick<RanLine, 'commands' | 'guesses' | 'unread'> {
  opened: readonly Inside[];
  end: string;
}
/** `shell`: one shell reads all its lines. */
type Inside = OpenedPart & { shell: boolean };

/** Many commands lead to the same lines, so everything about a line is found out once. */
const lookAt = (text: string, from: string | null, start: string, project: ProjectCommands): Look =>
  project.once(`line ${from} ${start}\n${text}`, () => {
    const all = text.length > MAX_CHARS ? null : project.simpleCommands(text);
    const [commands, guesses, opened]: [Ran[], Ran[], Inside[]] = [[], [], []];
    let end = start;
    for (const written of all ?? []) {
      const { words, wrappers } = withoutWrappers(written);
      const look = (some: string[]): Ran => {
        const { inside, ...found } = opensAt(some, end, from, project);
        opened.push(...(some === words ? inside : inside.map((it): Inside => ({ ...it, is_guess: true }))));
        return { words: some, folder: end, wrappers, ...found };
      };
      commands.push(look(words));
      if (words[0] === 'cd') end = moved(end, words[1] ?? '');
      // Nobody knows every program that starts another one.
      else guesses.push(...startedBehind(words).map(look));
    }
    const unread = all ? null : text.length > MAX_CHARS ? 'long' : 'quote';
    return { commands, guesses, opened, end, unread };
  });

/** What these words run in the project when they stand in this file and run in this folder. */
export function opensAt(
  words: readonly string[],
  folder: string,
  from: string | null,
  project: ProjectCommands,
): Pick<Ran, 'named' | 'opened' | 'files'> & { inside: readonly Inside[] } {
  const here = folder === ANYWHERE ? '' : folder;
  const places = [here, '', from ? path.posix.dirname(from) : ''];
  const named = words.map((word, index) => fileNamed(word, index === 0, places, project.files));
  const script = project.opensShell(named.map(({ word }) => word));
  const inside = script
    ? [{ ...script, shell: true, start: folder }]
    : opensIn(words, folder, project).map((it) => ({ ...it, shell: false }));
  const files = script ? [script.file ?? []].flat() : inside.flatMap(({ included }) => included ?? []);
  return { named, inside, files, opened: inside.length > 0 };
}

export interface Named {
  /** The word with the full name of the file, if there is one. */
  word: string;
  /** As it is written in the project. */
  name: string;
  file: string | null;
}

function fileNamed(word: string, first: boolean, places: string[], files: ProjectFiles): Named {
  const option = /^-[\w-]*=/.exec(word)?.[0] ?? '';
  const name = word.slice(option.length).replace(PLACE, '');
  const file = existing(name, first, places, files);
  return { word: file ? `${option}./${file}` : word, name, file };
}

export const quoted = (word: string): string =>
  /^[\w./=:@-]+$/.test(word) ? word : `'${word.replaceAll("'", '')}'`;

const ENDINGS = ['', '.js', '.mjs', '.cjs', '.ts', '/index.js', '/index.ts'];

/** `node tools/check` finds `tools/check.js`, and `python -m tools.check` finds `tools/check.py`. */
function existing(name: string, first: boolean, places: string[], files: ProjectFiles): string | null {
  if (!/^[\w@+./-]{1,200}$/.test(name) || !/\w/.test(name)) return null;
  const module = first && /^\w+(?:\.\w+)*$/.test(name) ? name.replaceAll('.', '/') : null;
  const options = [
    ...(name.includes('/') ? ENDINGS.map((ending) => name + ending) : [name]),
    ...(module ? [`${module}/__main__.py`] : []),
    // `make` alone is a program, whatever else is called make.py.
    ...(module?.includes('/') ? [`${module}.py`] : []),
  ];
  for (const place of new Set(places))
    for (const option of options) {
      const file = path.posix.join(place, option);
      if (files.has(file) && globProblem(file) === null) return file;
    }
  return null;
}
