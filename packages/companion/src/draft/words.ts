/** How a command line is cut into words, and which of them name the program that really runs. */

/** Out of lines with several words in each. */
export const setOf = (...lines: string[]): ReadonlySet<string> =>
  new Set(lines.flatMap((line) => line.split(' ')));

/** Words of the shell in front of a command. */
const SHELL_WORDS = setOf('if then else elif do while until ! { } fi done');

/** For programs that start another one: the options that take the next word. */
type Starters = Readonly<Record<string, RegExp>>;
const NONE = /^$/;
const TIMEOUT = /^(?:-[ks]|--kill-after|--signal)$/;
/** What they start runs as it would without them. */
const QUIET: Starters = {
  ...{ command: NONE, builtin: NONE, nohup: NONE, setsid: NONE, chronic: NONE, unbuffer: NONE },
  ...{ timeout: TIMEOUT, gtimeout: TIMEOUT },
  time: /^(?:-[fo]|--format|--output)$/,
  exec: /^-a$/,
  env: /^(?:-[uC]|--unset|--chdir)$/,
  nice: /^(?:-n|--adjustment)$/,
  ionice: /^(?:-[cnpPu]|--class|--classdata)$/,
  stdbuf: /^(?:-[ioe]|--input|--output|--error)$/,
  xargs: /^(?:-[adEILnPs]|--arg-file|--delimiter|--max-args|--max-lines|--max-procs)$/,
};
/** These give it other rights, another screen or other settings, and somebody may want to know. */
const WRAPPERS: Starters = {
  ...{ 'cross-env': NONE, 'dbus-run-session': /^--(?:config-file|dbus-daemon)$/, doas: /^-[uC]$/ },
  sudo: /^(?:-[aCDghpRrTtUu]|--user|--group|--host|--prompt|--chdir)$/,
  'xvfb-run': /^(?:-[efnpsw]|--error-file|--auth-file|--server-num|--xauth-protocol|--server-args|--wait)$/,
  dotenv: /^-[cefpv]$/,
  retry: /^(?:-[dmst]|--times|--delay|--tries|--max|--sleep)$/,
};

/** What comes after such a program, its options and its values: `timeout -k 5 60 npm test`, `env -i A=b npm test`. */
function startedBy(words: readonly string[], takesNext: RegExp): string[] {
  let at = 1;
  for (; at < words.length; at++) {
    const word = words[at]!;
    if (word === '--') return words.slice(at + 1);
    if (takesNext.test(word)) at++;
    // No program has a number or a time as its name.
    else if (!/^-|^[A-Za-z_]\w*=|^\d+(?:\.\d+)?[smhd]?$/.test(word)) break;
  }
  return words.slice(at);
}

/** `npx eslint .` and `python -m pytest` run `eslint .` and `pytest`. */
const RUNNERS = [
  ['npx'],
  ['npm', 'exec'],
  ['npm', 'x'],
  ['pnpm', 'exec'],
  ['yarn', 'exec'],
  ['bun', 'x'],
  ['uv', 'run'],
  ['poetry', 'run'],
  ['pipenv', 'run'],
  ['pdm', 'run'],
  ['hatch', 'run'],
  ['rye', 'run'],
  ['bundle', 'exec'],
  ['corepack'],
  ['python', '-m'],
  ['python3', '-m'],
];
const RUNNER_TAKES_NEXT =
  /^(?:-p|--package|--with|--with-requirements|--python|--group|--extra|--env-file|--project|--directory)$/;

/** The simple commands in a line, each as its words. Null when a quote is not closed. */
export function simpleCommands(line: string): string[][] | null {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  const endWord = (): void => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (quote !== '') {
      if (char === quote) quote = '';
      else if (char === '\\' && quote === '"') word += line[++at] ?? '';
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (char === '\\') word = (word ?? '') + (line[++at] ?? '');
    else if (char === '#' && word === null) break;
    else if (/\s/.test(char)) endWord();
    else if (/[;|&()`\n]/.test(char)) endCommand();
    else word = (word ?? '') + char;
  }
  if (quote !== '') return null;
  endCommand();
  return commands.map(withoutPrefixes).filter((item) => item.length > 0);
}

export function withoutPrefixes(words: string[]): string[] {
  let rest = words;
  for (;;) {
    const [first] = rest;
    if (first === undefined) return [];
    const name = programOf(first);
    if (SHELL_WORDS.has(first) || /^[A-Za-z_]\w*=/.test(first)) rest = rest.slice(1);
    // `command -v docker` only looks whether there is one.
    else if (name === 'command' && /^-[vV]/.test(rest[1] ?? '')) return rest;
    else if (Object.hasOwn(QUIET, name)) rest = startedBy(rest, QUIET[name]!);
    else {
      const runner = RUNNERS.find((names) =>
        names.every((part, index) => programOf(rest[index] ?? '') === part),
      );
      // `corepack enable` is a command of its own, `corepack pnpm test` runs pnpm.
      if (!runner || (name === 'corepack' && !/^(?:pnpm|yarn)\b/.test(rest[1] ?? ''))) return rest;
      rest = startedBy(rest.slice(runner.length - 1), RUNNER_TAKES_NEXT);
    }
  }
}

/** What `sudo -u ci npm test` and `xvfb-run -a npm test` start, and the programs in front of it. */
export function withoutWrappers(words: string[]): { words: string[]; wrappers: string[] } {
  const wrappers: string[] = [];
  let rest = words;
  for (;;) {
    const name = programOf(rest[0] ?? '');
    const next = Object.hasOwn(WRAPPERS, name) ? withoutPrefixes(startedBy(rest, WRAPPERS[name]!)) : [];
    if (next.length === 0) return { words: rest, wrappers };
    wrappers.push(name);
    rest = next;
  }
}

const TAKES_NEXT =
  /^(?:-[oWI]|--(?:old-file|new-file|what-if|assume-new|include-dir|loglevel|registry|cache|userconfig|reporter))$/;
const TAKES_NUMBER = /^(?:-[jl]|--jobs|--load-average|--max-load)$/;
/** The names among what a package manager, `make` or a similar program is given: `make -j 4 check A=b` has one. */
export const namesIn = (args: readonly string[]): string[] =>
  args.filter((arg, at) => {
    const before = args[at - 1] ?? '';
    return !/^-|=/.test(arg) && !TAKES_NEXT.test(before) && !(TAKES_NUMBER.test(before) && /^\d+$/.test(arg));
  });

/** Programs that run something by a name, and those that read a script. */
const STARTED = setOf(
  'npm npx pnpm yarn bun node make gmake just composer turbo nx lerna sh bash zsh dash python python3 uv poetry',
  'corepack npm-run-all run-s run-p',
);

/** The same command from each later word on that could start something: `c8 yarn run-s x`, `yarn run-s x`, `run-s x`. */
export const startedBehind = (words: readonly string[]): string[][] =>
  [...words.keys()]
    .filter((at) => at > 0 && STARTED.has(programOf(words[at]!)))
    .slice(0, MOST_STARTED)
    .map((at) => words.slice(at));
/** A line made to take long could have thousands. */
const MOST_STARTED = 5;

/** Commands inside `$(...)` and backticks run as well, also within double quotes. */
export const inner = (line: string): string[] =>
  [...line.matchAll(/\$\(([^()]{1,500})\)|`([^`]{1,500})`/g)].map((match) => match[1] ?? match[2]!);

/** How a command of CI that starts in another folder is written, because a policy knows only the top one. */
export const inFolder = (folder: string, run: string): string =>
  folder === '' ? run : `cd ${folder} && ${run}`;

/** The other way round: `cd web && npm test` runs `npm test` in `web`. */
export function folderIn(whole: string): { folder: string; run: string } {
  const [, folder = '', run = whole] = /^cd ([\w./-]+) && (.+)$/.exec(whole) ?? [];
  return { folder, run };
}

/** `node_modules/.bin/eslint` is `eslint`. */
export const programOf = (word: string): string => word.slice(word.lastIndexOf('/') + 1);

/** What a shell is told to run: text after `-c`, or a script. */
export function givenToShell(args: readonly string[]): { text?: string; script?: string } {
  const flag = args.findIndex((arg) => /^-\w*c$/.test(arg));
  if (flag >= 0) return { text: args[flag + 1] ?? '' };
  // `-o` takes the next word: bash -eo pipefail scripts/test.sh
  const script = args.find((arg, at) => !/^[-+]/.test(arg) && !/^[-+]\w*o$/.test(args[at - 1] ?? ''));
  return script === undefined ? {} : { script };
}

/** The first of those that say the same. */
export function distinct<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
}
