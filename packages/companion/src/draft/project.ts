import path from 'node:path';
import { globProblem, protectedBy } from '@invitedhands/protocol';
import { jsonFields, type ProjectFiles, type Tree } from './files.ts';
import { givenToShell, namesIn, programOf, setOf, simpleCommands } from './words.ts';

/** The scripts, targets and recipes of a project, so that a short name can be judged by what it runs. */

export const INTERPRETERS = setOf('sh bash zsh dash ksh pwsh powershell');
export const PACKAGE_RUNNERS = setOf('npm pnpm yarn bun');

/** What a short name or a script of the project stands for. `file` is null for text in the command itself. */
export interface Opened {
  file: string | null;
  /** The script in package.json, the target or the recipe. Null for a whole file, and for text in the command itself. */
  name: string | null;
  lines: readonly string[];
  /** A program starts it although nobody named it, such as `postinstall`. */
  by_itself?: true;
  /** Other files that some of the lines come from. */
  included?: readonly string[];
}

/** Commands of the package managers themselves. A script of the same name only runs after `run`. */
const THEIR_OWN = setOf(
  'ci i install add update up upgrade remove rm uninstall fetch exec dlx x audit why list ls outdated link unlink',
  'pack publish init create config cache workspace workspaces store env rebuild prune import version info node',
);
const PREPARE = ['prepublish', 'preprepare', 'prepare', 'postprepare'];
const AFTER_INSTALLING = [
  'pnpm:devPreinstall',
  'preinstall',
  'install',
  'postinstall',
  ...PREPARE,
  'dependencies',
];
const PACK = ['prepack', ...PREPARE, 'postpack'];
const VERSION = ['preversion', 'version', 'postversion'];
/** What their own commands start by themselves, in any of the four programs. `yarn publish` makes a version as well. */
const BY_ITSELF: ReadonlyMap<string, readonly string[]> = new Map([
  ['pack', PACK],
  ['publish', [...VERSION, 'prepublishOnly', ...PACK, 'publish', 'postpublish']],
  ['version', VERSION],
]);

/** The script in package.json that these words start. Null when the package manager does something itself. */
export function calledScript(runner: string, [first, second]: readonly string[]): string | null {
  if (first === 'run' || first === 'run-script') return second ?? null;
  if (first === undefined) return null;
  if (runner === 'npm') {
    const short = first === 't' || first === 'tst' ? 'test' : first;
    return ['test', 'start', 'stop', 'restart'].includes(short) ? short : null;
  }
  // `bun test` and `bun build` are tools of Bun.
  if (runner === 'bun' && (first === 'test' || first === 'build')) return null;
  return THEIR_OWN.has(first) ? null : first;
}

/** The scripts in package.json that these words start, also those that nobody names. */
function startedScripts(
  runner: string,
  plain: readonly string[],
  args: readonly string[],
): { names: readonly string[]; by_itself?: true } {
  const [first = 'install', second = ''] = plain;
  // `yarn npm publish` and `bun pm pack`
  const own = first === 'npm' || first === 'pm' ? second : first;
  const script = BY_ITSELF.has(own) ? null : calledScript(runner, plain);
  if (script !== null) return { names: [`pre${script}`, script, `post${script}`] };
  if (args.includes('--ignore-scripts')) return { names: [] };
  const names = /^(?:ci|i|install|add)$/.test(own) ? AFTER_INSTALLING : (BY_ITSELF.get(own) ?? []);
  return { names, by_itself: true };
}

/** A folder with an own package.json or Makefile. `makefile`: the one that a command names. */
interface PartOfProject {
  top: ProjectCommands;
  folder: string;
  makefile: string | null;
}

/** The scripts and targets of a project, so that a short name can be judged by what it runs. */
export class ProjectCommands {
  readonly files: ProjectFiles;
  readonly #known = new Map<string, unknown>();
  readonly #part: PartOfProject | null;

  constructor(files: ProjectFiles, part: PartOfProject | null = null) {
    this.files = files;
    this.#part = part;
  }

  /** The same for one folder of the project, or with another Makefile. */
  part(folder: string, makefile: string | null = null): ProjectCommands {
    if (folder === '' && makefile === null) return this;
    return this.once(
      `part ${folder}\n${makefile}`,
      () => new ProjectCommands(this.files, { top: this, folder, makefile }),
    );
  }

  /** The name from the top folder on. */
  #at = (name: string): string => path.posix.join(this.#part?.folder ?? '', name);

  /** Many commands lead to the same scripts, so everything about a line is found out once. */
  once<T>(name: string, read: () => T): T {
    if (!this.#known.has(name)) this.#known.set(name, read());
    return this.#known.get(name) as T;
  }

  simpleCommands(line: string): string[][] | null {
    return this.once(`simple\n${line}`, () => simpleCommands(line));
  }

  get tree(): Tree {
    return this.#part?.top.tree ?? this.once('tree', () => this.files.walk());
  }

  /** Null when there is no package.json that can be read. */
  get scripts(): ReadonlyMap<string, string> | null {
    return this.once('scripts', () => readScripts(this.files.text(this.#at('package.json'))));
  }

  /** The name in package.json. */
  get name(): string | null {
    return this.once('name', () => {
      const name = jsonFields(this.files.text(this.#at('package.json')))?.name;
      return typeof name === 'string' ? name : null;
    });
  }

  get makefile(): string | null {
    const names = this.#part?.makefile ? [this.#part.makefile] : ['GNUmakefile', 'makefile', 'Makefile'];
    return this.once('makefile', () => this.#first(names));
  }

  /** Null when there is no Makefile. */
  get targets(): ReadonlyMap<string, string[]> | null {
    return this.once('targets', () => {
      if (this.makefile === null) return null;
      const files = [this.makefile, ...this.included];
      return readTargets(
        files.flatMap((file) => this.files.lines(file) ?? []),
        MAKE,
      );
    });
  }

  /** The files that the Makefile includes, and those that they include. Make looks for them where it runs. */
  get included(): readonly string[] {
    return this.once('included', () => {
      const found = new Set(this.makefile === null ? [] : [this.makefile]);
      for (const file of found)
        for (const name of includedIn(this.files.lines(file) ?? []))
          for (const option of [this.#at(name), name])
            if (found.size <= MAX_INCLUDED)
              for (const path of this.#matching(option)) if (this.files.has(path)) found.add(path);
      return [...found].slice(1);
    });
  }

  #matching(name: string): readonly string[] {
    if (!name.includes('*')) return [name];
    if (globProblem(name) !== null) return [];
    return this.tree.files.filter((file) => protectedBy([name], file) !== null).slice(0, MAX_INCLUDED);
  }

  #first(names: string[]): string | null {
    return names.map(this.#at).find((name) => this.files.lines(name)) ?? null;
  }

  /** Only what a shell reads: a script of the project, or text after `sh -c`. */
  opensShell([word = '', ...args]: readonly string[]): Opened | null {
    if (!INTERPRETERS.has(programOf(word))) return this.#shellScript(word);
    const { text, script } = givenToShell(args);
    if (text !== undefined) return { file: null, name: null, lines: [text] };
    return script === undefined ? null : this.#shellScript(script, true);
  }

  /** The scripts, targets and recipes that these words name. Options that name another place are gone already. */
  opens([word = '', ...args]: readonly string[]): Opened[] {
    const name = programOf(word);
    const plain = namesIn(args);
    if (PACKAGE_RUNNERS.has(name)) {
      const { names, ...more } = startedScripts(name, plain, args);
      return listedIn(this.scripts, names).map((it) => ({ ...it, ...more, file: this.#at('package.json') }));
    }
    if (name === 'make' || name === 'gmake')
      return this.#recipes(this.makefile, this.targets, plain).map((it) => ({
        ...it,
        included: this.included,
      }));
    if (name === 'just') {
      const file = this.once('justfile', () => this.#first(['justfile', 'Justfile', '.justfile']));
      const recipes = this.once('recipes', () => file && readTargets(this.files.lines(file)!, JUST));
      return this.#recipes(file, recipes || null, plain);
    }
    const called = plain[0] === 'run' || plain[0] === 'run-script' ? plain[1] : plain[0];
    if (name !== 'composer' || called === undefined) return [];
    const scripts = this.once('composer', () => readComposer(this.files.text(this.#at('composer.json'))));
    return listedIn(scripts, [called]).map((it) => ({ ...it, file: this.#at('composer.json') }));
  }

  /** Without a name, the first one runs. */
  #recipes(file: string | null, all: ReadonlyMap<string, string[]> | null, names: string[]): Opened[] {
    const wanted =
      names.length > 0 ? names : [...(all?.keys() ?? [])].filter((name) => !name.includes('%')).slice(0, 1);
    return listedIn(all, wanted).map((it) => ({ ...it, file }));
  }

  /** A shell script of the project, by the name used in a command. `shell`: a shell is told to read it. */
  #shellScript(name: string, shell = false): Opened | null {
    const file = path.posix.normalize(name);
    // A name without a folder is a program of the system.
    if (!shell && !name.includes('/') && !SHELL_ENDING.test(name)) return null;
    const lines = this.files.has(file) ? this.files.lines(file) : null;
    if (!lines) return null;
    const first = lines[0]!.startsWith('#!') ? /\b(?:ba|z|da|k)?sh\b/.test(lines[0]!) : null;
    // The first line of a file says what reads it. Without one, the ending does.
    const read = first ?? (SHELL_ENDING.test(file) || !/\.\w+$/.test(file));
    return shell || read ? { file, name: null, lines } : null;
  }
}

/** The target `test-%` that stands for `test-unit` in a Makefile. */
const patternFor = (name: string, all: ReadonlyMap<string, unknown>): string =>
  [...all.keys()].find((target) => {
    const [start = '', end] = target.split('%');
    return (
      end !== undefined && name.startsWith(start) && name.endsWith(end) && name.length > target.length - 1
    );
  }) ?? '';
/** Whether make knows how to make this, by its name or by a pattern. */
export const hasTarget = (targets: ReadonlyMap<string, unknown>, name: string): boolean =>
  targets.has(name) || targets.has(patternFor(name, targets));

/** Those of these names that the list has. */
const listedIn = (
  all: ReadonlyMap<string, string | readonly string[]> | null,
  names: readonly string[],
): Pick<Opened, 'name' | 'lines'>[] =>
  names.flatMap((name) => {
    const lines = [all?.get(name) ?? all?.get(patternFor(name, all)) ?? []].flat();
    return lines.length > 0 ? [{ name, lines }] : [];
  });

const SHELL_ENDING = /\.(?:sh|bash)$/;
const MAX_INCLUDED = 50;

/** `include mk/*.mk`. A folder that only make knows is most often the one in which it runs. */
const includedIn = (lines: readonly string[]): string[] =>
  lines
    .flatMap((line) => /^[-s]?include\s+([^#]{1,1000})/.exec(line)?.[1]?.trim().split(/\s+/) ?? [])
    .map((name) => name.replace(/^\$[({]\w{1,60}[)}]\//, ''));

/** Null when the file cannot be read. */
function scriptsIn(text: string | null): [name: string, value: unknown][] | null {
  const content = jsonFields(text);
  if (content === null) return null;
  const { scripts } = content;
  const usable = typeof scripts === 'object' && scripts !== null && !Array.isArray(scripts);
  return usable ? Object.entries(scripts).slice(0, 300) : [];
}

function readScripts(text: string | null): ReadonlyMap<string, string> | null {
  const all = scriptsIn(text);
  return all && new Map(all.filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
}

/** `@php x.php` runs PHP, `@lint` another script. A text without `@` is a command or a method. */
function readComposer(text: string | null): ReadonlyMap<string, string[]> {
  const command = (line: string): string =>
    line.replace(/^@(php|composer)\b/, '$1').replace(/^@([\w:-]+)$/, 'composer $1');
  return new Map(
    scriptsIn(text)?.map(([name, value]) => [
      name,
      [value]
        .flat()
        .filter((line) => typeof line === 'string')
        .map(command),
    ]),
  );
}

/** How a file with named recipes is written. */
interface Style {
  run: string;
  /** The names, and what they need first. */
  target: RegExp;
  inside: RegExp;
}
/** With a `=` after the colon, the line sets a variable. After a `;`, the first command follows on the same line. */
const MAKE: Style = {
  run: 'make',
  target: /^([A-Za-z0-9][\w./%-]{0,60}(?:\s+[\w./%-]{1,60}){0,40})\s*::?(?!=)([^=;]*)(?:;(.*))?$/,
  inside: /^\t/,
};
const JUST: Style = {
  run: 'just',
  target: /^@?([A-Za-z_][\w-]{0,60})(?: [^:]{0,200})?:(?!=)(.*)$/,
  inside: /^\s+\S/,
};

/** Fills in the variables that the Makefile sets itself. An unknown one keeps its name. */
function withVariables(lines: readonly string[]): (text: string) => string {
  const values = new Map<string, string>([['MAKE', 'make']]);
  for (const line of lines) {
    const set = /^([A-Za-z_]\w{0,60})\s*[:?]{0,2}=\s*(.{0,300})$/.exec(line);
    if (set && values.size < 300) values.set(set[1]!, set[2]!.trim());
  }
  const fill = (text: string): string =>
    text.replace(/\$[({]([A-Za-z_]\w{0,60})[)}]/g, (_, name: string) => values.get(name) ?? name);
  // Values can name other variables. A few rounds are enough, and a growing text is cut.
  return (text) => [1, 2, 3].reduce((now) => fill(now).slice(0, 5000), text).replaceAll('$$', '$');
}

/** With "-" in front, a failure of the line does not count. A shell says that with `|| true`. */
function asShell(line: string): string {
  const marks = /^[@+-]*/.exec(line)![0];
  const text = line.slice(marks.length).trim();
  return marks.includes('-') ? `${text} || true` : text;
}

/** What several lines with a `\\` at their end make together. */
const MAX_JOINED = 5000;

function readTargets(lines: readonly string[], style: Style): ReadonlyMap<string, string[]> {
  const fill = withVariables(lines);
  const targets = new Map<string, { needs: string[]; recipe: string[] }>();
  /** Several targets can share one recipe. */
  let recipes: string[][] = [];
  let open = '';
  const add = (line: string): void => {
    for (const recipe of recipes) {
      const before = recipe.at(-1)?.endsWith('\\') ? recipe.pop()!.slice(0, -1) : '';
      recipe.push(before + line.trim());
    }
  };
  for (const text of lines) {
    const line = open === '' ? text : `${open} ${text.trim()}`;
    const isInside = style.inside.test(line);
    open = !isInside && line.endsWith('\\') && line.length < MAX_JOINED ? line.slice(0, -1) : '';
    if (open !== '') continue;
    const found = isInside ? null : style.target.exec(line.split(/(?<!\\)#/, 1)[0]!.trimEnd());
    if (found) {
      const [, names = '', needs = '', first = ''] = found;
      const wanted = [...new Set(names.trim().split(/\s+/))];
      recipes = wanted.map((name) => {
        // Make puts together what several lines say about one target.
        const target = targets.get(name) ?? { needs: [], recipe: [] };
        target.needs.push(...needs.trim().split(/\s+/));
        targets.set(name, target);
        return target.recipe;
      });
      if (first.trim() !== '') add(first);
    } else if (isInside) add(line);
    else if (/^\S/.test(line)) recipes = [];
    if (targets.size >= 300) break;
  }
  // What a target needs can also be a file. Only other targets run something.
  const commands = ({ needs, recipe: own }: { needs: string[]; recipe: string[] }): string[] => [
    ...needs.filter((name) => targets.has(name)).map((name) => `${style.run} ${name}`),
    ...own.map((line) => fill(asShell(line))),
  ];
  return new Map([...targets].map(([name, target]) => [name, commands(target)]));
}
