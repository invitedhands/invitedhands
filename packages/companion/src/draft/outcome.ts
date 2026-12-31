import { moved } from './parts.ts';
import type { ProjectCommands } from './project.ts';
import { opensAt } from './walk.ts';
import { givenToShell, programOf, setOf, withoutPrefixes, withoutWrappers } from './words.ts';

/**
 * Whether a command can say that something is wrong. One that ends well whatever it finds is no test and no check.
 * Whatever is not understood here counts as able to say so, because a false alarm costs a maintainer time.
 */

const MAX_DEPTH = 6;
const MAX_CHARS = 50_000;
const MAX_NESTED = 40;

/** What is known about one part of a text for the shell. */
interface Part {
  /** It can end with a failure. */
  fails: boolean;
  /** It can end the whole text with a failure, whatever comes after it. */
  leaves: boolean;
  /** Nothing after it runs. */
  over?: true;
  /** Why it never fails, as the end of a sentence. */
  why: string;
  /** It only helps another command, which is the one to talk about. */
  is_aside?: boolean | undefined;
}
const CAN_FAIL: Part = { fails: true, leaves: false, why: '' };
const neverBecause = (why: string): Part => ({ fails: false, leaves: false, why });

/** `stops`: a failure ends the whole text, as after `set -e`. `pipes`: each part of a pipe counts. */
interface Mode {
  stops: boolean;
  pipes: boolean;
  /** Where the next command runs. */
  folder: string;
}
const modeOf = (options: string, folder: string): Mode => ({
  folder,
  stops: /(?:^|[\s"'])-[a-z]*e[a-z]*(?=$|[\s"'])|\berrexit\b/i.test(options),
  pipes: /\bpipefail\b/.test(options),
});

/** Why this command never fails, as the end of a sentence. Null when it can. */
export function neverFails(command: string, project: ProjectCommands): string | null {
  const { fails, why } = outcomeOf(command, modeOf('', ''), project, 0);
  return fails ? null : why;
}

/** Names the innermost place, because that is where a maintainer can change something. */
export const inside = (name: string, problem: string): string =>
  problem.includes('" does not fit: ') ? problem : `"${name}" does not fit: ${problem}`;

/** The same scripts are reached in many ways, so each text is looked at once. */
const outcomeOf = (text: string, mode: Mode, project: ProjectCommands, depth: number): Part =>
  depth > MAX_DEPTH || project.files.late()
    ? CAN_FAIL
    : project.once(`outcome ${mode.stops} ${mode.pipes} ${mode.folder}\n${text}`, () => {
        const tokens = tokensOf(text);
        if (tokens === null) return CAN_FAIL;
        try {
          return new ShellText(tokens, { ...mode }, (words, now) =>
            ofProgram(words, now, project, depth),
          ).read();
        } catch (error) {
          if (error instanceof NotUnderstood) return CAN_FAIL;
          throw error;
        }
      });

class NotUnderstood extends Error {}

// ---------------------------------------------------------------- how the parts of a text work together

/** `sign`: it means something to the shell, such as `&&`. A word has lost its quotes. */
interface Token {
  sign: boolean;
  text: string;
}

const BLOCKS: Readonly<Record<string, string>> = {
  if: 'fi',
  for: 'done',
  while: 'done',
  until: 'done',
  select: 'done',
  case: 'esac',
};
const BLOCK_ENDS = new Set(Object.values(BLOCKS));
const BLOCK_PARTS = new Set(['then', 'elif', 'else', 'do', '!', '{']);

const IGNORED =
  'a failure is ignored because of what comes after "||". Leave that part out, or let it end with "exit 1"';
const ONLY_LAST =
  'only its last part counts, and that one never fails. Write "&&" instead of ";" between the parts';
const BACKGROUND = 'with "&" at the end nobody waits for the result. Leave the "&" out';

/** Reads a text from left to right and says how it can end. */
class ShellText {
  readonly #tokens: readonly Token[];
  readonly #mode: Mode;
  readonly #program: (words: string[], mode: Mode) => Part;
  #at = 0;
  #nested = 0;

  constructor(tokens: readonly Token[], mode: Mode, program: (words: string[], mode: Mode) => Part) {
    this.#tokens = tokens;
    this.#mode = mode;
    this.#program = program;
  }

  read(): Part {
    const part = this.#list(this.#mode, null);
    if (this.#at < this.#tokens.length) throw new NotUnderstood();
    return part.leaves ? CAN_FAIL : part;
  }

  /** Whether the next token is this sign, or this word where a command could start. */
  #next(text: string, sign = true): boolean {
    const token = this.#tokens[this.#at];
    return token?.text === text && token.sign === sign;
  }

  #take(text: string, sign = true): boolean {
    if (!this.#next(text, sign)) return false;
    this.#at++;
    return true;
  }

  #skipLines(): void {
    while (this.#take('\n'));
  }

  /** Parts with `;`, `&` or a new line between them. Without `set -e`, only the last one counts. */
  #list(mode: Mode, end: ')' | '}' | null): Part {
    if (++this.#nested > MAX_NESTED) throw new NotUnderstood();
    let last: Part | null = null;
    let count = 0;
    let leaves = false;
    for (;;) {
      while (this.#take(';') || this.#take('\n'));
      if (this.#at >= this.#tokens.length || (end !== null && this.#next(end, end === ')'))) break;
      const stops = mode.stops;
      let part = this.#chain(mode);
      if (this.#take('&')) part = neverBecause(BACKGROUND);
      else if (!this.#next(';') && !this.#next('\n') && this.#at < this.#tokens.length) {
        if (end === null || !this.#next(end, end === ')')) throw new NotUnderstood();
      }
      if (last?.over) continue;
      leaves ||= part.leaves || (stops && part.fails);
      last = part;
      count++;
    }
    this.#nested--;
    if (last === null) throw new NotUnderstood();
    if (last.fails || leaves) return { fails: last.fails, leaves, why: '' };
    return { ...last, why: count > 1 && last.why !== BACKGROUND ? ONLY_LAST : last.why };
  }

  /** Parts with `&&` and `||` between them, which count from left to right. */
  #chain(mode: Mode): Part {
    let all = this.#pipe(mode);
    for (;;) {
      const and = this.#take('&&');
      if (!and && !this.#take('||')) return all;
      this.#skipLines();
      const next = this.#pipe(mode);
      if (and) all = bothOf(all, next);
      else
        all = {
          fails: all.fails && next.fails,
          leaves: all.leaves || (all.fails && next.leaves),
          why: all.fails ? IGNORED : all.why,
        };
    }
  }

  #pipe(mode: Mode): Part {
    const turned = this.#take('!', false);
    const parts: Part[] = [];
    let last: string | undefined;
    do {
      this.#skipLines();
      last = this.#tokens[this.#at]?.text;
      parts.push(this.#command(mode));
    } while (this.#take('|') || this.#take('|&'));
    if (turned) return CAN_FAIL;
    if (parts.length === 1) return parts[0]!;
    // Each part of a pipe is a shell of its own, so none of them can end the text.
    const fails = (mode.pipes ? parts : parts.slice(-1)).some((part) => part.fails || part.leaves);
    return fails
      ? CAN_FAIL
      : neverBecause(`"| ${last}" hides whether the command before it failed. Leave it out`);
  }

  #command(mode: Mode): Part {
    if (this.#take('(')) {
      const { fails, leaves, why } = this.#list({ ...mode }, ')');
      if (!this.#take(')')) throw new NotUnderstood();
      this.#words();
      return { fails: fails || leaves, leaves: false, why };
    }
    if (this.#take('{', false)) {
      const { fails, leaves, why } = this.#list(mode, '}');
      if (!this.#take('}', false)) throw new NotUnderstood();
      this.#words();
      return { fails, leaves, why };
    }
    const first = this.#tokens[this.#at];
    if (first && !first.sign && Object.hasOwn(BLOCKS, first.text)) return this.#block();
    const words = this.#words();
    // A function starts like this: name () { ... }
    if (words.length === 0 || this.#next('(') || BLOCK_ENDS.has(words[0]!) || BLOCK_PARTS.has(words[0]!))
      throw new NotUnderstood();
    return this.#program(words, mode);
  }

  #words(): string[] {
    const words: string[] = [];
    for (; this.#at < this.#tokens.length && !this.#tokens[this.#at]!.sign; this.#at++)
      words.push(this.#tokens[this.#at]!.text);
    return words;
  }

  /** `if`, `for` and the like up to their end. What happens in them is not followed. */
  #block(): Part {
    const ends: string[] = [];
    let leaves = false;
    let starts = true;
    do {
      const { sign, text } = this.#tokens[this.#at] ?? {};
      if (text === undefined) throw new NotUnderstood();
      if (!sign && starts && text === ends.at(-1)) ends.pop();
      else if (!sign && starts && Object.hasOwn(BLOCKS, text)) ends.push(BLOCKS[text]!);
      leaves ||= !sign && starts && text === 'exit' && this.#tokens[this.#at + 1]?.text !== '0';
      starts = sign === true || (starts && BLOCK_PARTS.has(text));
      this.#at++;
    } while (ends.length > 0);
    this.#words();
    return { fails: true, leaves, why: '' };
  }
}

/** Of `cd web && npm test`, people want to hear about the tests. */
const bothOf = (first: Part, second: Part): Part => ({
  fails: first.fails || second.fails,
  leaves: first.leaves || second.leaves,
  ...(first.is_aside ? { why: second.why, is_aside: second.is_aside } : { why: first.why }),
});

/** Null for text that ends within a quote, and for text that is given to a command line by line (`<<`). */
function tokensOf(text: string): Token[] | null {
  if (text.length > MAX_CHARS) return null;
  const tokens: Token[] = [];
  let word: string | null = null;
  const endWord = (): void => {
    if (word !== null) tokens.push({ sign: false, text: word });
    word = null;
  };
  for (let at = 0; at < text.length; ) {
    const rest = text.slice(at, at + 3);
    if (/^[ \t\r]/.test(rest)) {
      endWord();
      at++;
    } else if (rest.startsWith('#') && word === null) {
      const end = text.indexOf('\n', at);
      at = end < 0 ? text.length : end;
    } else if (rest.startsWith('\\\n')) at += 2;
    else if (rest.startsWith('<<') && rest !== '<<<') return null;
    else {
      // `2>&1`, `&>file` and `>|file` say where the output goes, and `<(` starts a command of its own.
      const sign = /^(?:[<>]&|&>|>\|)/.test(rest)
        ? undefined
        : /^(?:\n|;;|;|&&|\|\||\|&|&|\||\(|\))/.exec(rest)?.[0];
      if (sign) {
        endWord();
        tokens.push({ sign: true, text: sign });
        at += sign.length;
      } else {
        const end = /^(?:[<>]&|&>|>\|)/.test(rest) ? at + 2 : unitEnd(text, at, 0);
        if (end === null) return null;
        word = (word ?? '') + unquoted(text.slice(at, end));
        at = end;
      }
    }
  }
  endWord();
  return tokens;
}

const unquoted = (unit: string): string =>
  unit.startsWith("'")
    ? unit.slice(1, -1)
    : unit.startsWith('"')
      ? unit.slice(1, -1).replace(/\\(.)/gs, '$1')
      : unit.length === 2 && unit.startsWith('\\')
        ? unit.slice(1)
        : unit;

/** Where the quote, the `$(...)` or the single character that starts here ends. Null when it does not. */
function unitEnd(text: string, at: number, depth: number): number | null {
  const char = text[at]!;
  if (char === '\\') return Math.min(at + 2, text.length);
  if (char === "'" || char === '`') {
    const end = text.indexOf(char, at + 1);
    return end < 0 ? null : end + 1;
  }
  const opened = /^(?:[$<>]\(|\$\{)/.test(text.slice(at, at + 2));
  if (char !== '"' && !opened) return at + 1;
  if (depth > MAX_NESTED) return null;
  const close = char === '"' ? '"' : text[at + 1] === '(' ? ')' : '}';
  let brackets = 0;
  for (let next: number | null = at + (opened ? 2 : 1); next !== null && next < text.length; ) {
    const here: string = text[next]!;
    if (here === close && brackets === 0) return next + 1;
    if (close === ')') brackets += here === '(' ? 1 : here === ')' ? -1 : 0;
    // A single quote is an ordinary character within double quotes.
    next = here === "'" && close === '"' ? next + 1 : unitEnd(text, next, depth + 1);
  }
  return null;
}

// ---------------------------------------------------------------- what single programs do

/** They have a task of their own, and none of them says anything about a mistake in the project. */
const SAYS_NOTHING = setOf(
  'true : echo printf sleep wait set export unset local pwd date clear cd rm mkdir touch cp mv ln ls chmod kill',
  'tee cat head tail sort uniq wc tr cut sed column less more nl fold fmt paste rev tac awk',
);
/** Unless they are told to. */
const SAYS_SOMETHING: Readonly<Record<string, RegExp>> = {
  sort: /^(?:-c|-C|--check.*)$/,
  sed: /q\s*[1-9]/,
  awk: /\bexit\b/,
  // With a number, the result of that program.
  wait: /./,
};
/** Asked for their version, these only prove that they are installed. */
const TOOLCHAINS = setOf(
  'go node npm pnpm yarn bun deno python python3 pip pip3 cargo rustc java javac mvn gradle ruby php dotnet make gcc',
);
const VERSION = /^(?:version|--version|-version|-V|-v)$/;

/** Options that make a program end well whatever it finds. */
const HIDES = /^(?:--exit-zero|--soft-fail|--no-fail|--(?:issues-)?exit-code=0)$/;
const HIDES_FOR: Readonly<Record<string, RegExp>> = {
  make: /^(?:-[a-z]*i[a-z]*|--ignore-errors)$/,
  gmake: /^(?:-[a-z]*i[a-z]*|--ignore-errors)$/,
  mvn: /^(?:-fn|--fail-never|-Dmaven\.test\.failure\.ignore(?:=true)?)$/,
  mvnw: /^(?:-fn|--fail-never|-Dmaven\.test\.failure\.ignore(?:=true)?)$/,
};
const LISTS_ONLY = setOf('gofmt goimports gofumpt');

function hidingOption(name: string, args: readonly string[]): string | null {
  const own = Object.hasOwn(HIDES_FOR, name) ? HIDES_FOR[name] : undefined;
  const single = args.find((arg) => HIDES.test(arg) || own?.test(arg));
  if (single) return single;
  const zero = args.findIndex((arg, at) => /^--(?:issues-)?exit-code$/.test(arg) && args[at + 1] === '0');
  return zero < 0 ? null : `${args[zero]} 0`;
}

function ofProgram(all: string[], mode: Mode, project: ProjectCommands, depth: number): Part {
  const { words } = withoutWrappers(withoutPrefixes(all));
  const [word, ...args] = words;
  // `x=$(command)` ends like the command, and `x=1` always ends well.
  if (word === undefined)
    return all.some((text) => /\$\(|`/.test(text)) ? CAN_FAIL : neverBecause('it only sets a variable');
  const name = programOf(word);
  if (name === 'exit' || name === 'return')
    return args[0] === '0'
      ? { ...neverBecause('"exit 0" says that all is well, whatever was found'), over: true }
      : { fails: true, leaves: true, why: '' };
  if (name === 'set') {
    const { stops, pipes } = modeOf(args.join(' '), mode.folder);
    mode.stops ||= stops;
    mode.pipes ||= pipes;
  }
  if (name === 'cd') mode.folder = moved(mode.folder, args[0] ?? '');
  const told = Object.hasOwn(SAYS_SOMETHING, name) ? SAYS_SOMETHING[name] : undefined;
  if (SAYS_NOTHING.has(name) && !args.some((arg) => told?.test(arg)))
    return { ...neverBecause(`"${name}" says nothing about mistakes in the project`), is_aside: true };
  if (TOOLCHAINS.has(name) && args.length === 1 && VERSION.test(args[0]!))
    return neverBecause(`"${name} ${args[0]}" only shows a version`);
  if (LISTS_ONLY.has(name) && args.includes('-l') && !args.includes('-d'))
    return neverBecause(`"${name} -l" shows a list and never fails. Write: test -z "$(${name} -l .)"`);
  if (name === 'find' && args.some((arg) => /^-exec(?:dir)?$/.test(arg)) && args.includes(';'))
    return neverBecause('"find" ignores what the command after -exec says. End it with "+" instead of "\\;"');
  const option = hidingOption(name, args);
  if (option) return neverBecause(`"${option}" lets it end well whatever it finds. Leave that out`);
  return ofProject(words, mode.folder, project, depth) ?? CAN_FAIL;
}

/** A script or a target of the project ends like what it runs. Null for a program that comes from elsewhere. */
function ofProject(
  words: readonly string[],
  folder: string,
  project: ProjectCommands,
  depth: number,
): Part | null {
  const found = opensAt(words, folder, null, project).inside.filter(({ by_itself }) => !by_itself);
  const [first] = found;
  if (!first) return null;
  if (first.shell) {
    const { text, script } = givenToShell(words.slice(1));
    // `bash -eo pipefail -c "..."` and `bash -e script.sh`. Started by its own name, a script has no options for the shell.
    const options = first.file !== null && !script ? [] : words.slice(1, words.indexOf((text ?? script)!));
    const start = first.lines[0]?.startsWith('#!') ? first.lines[0] : '';
    const mode = modeOf([start, ...options].join(' '), folder);
    const { fails, why } = outcomeOf(first.lines.join('\n'), mode, project, depth + 1);
    if (fails) return CAN_FAIL;
    if (first.file === null) return neverBecause(why);
    const hint =
      why === ONLY_LAST
        ? 'only its last line counts, and that one never fails. Put "set -e" at its top'
        : why;
    return neverBecause(inside(first.file, hint));
  }
  const isScript = first.file?.endsWith('package.json') === true;
  const options = isScript ? '' : shellOptions(project, first.file);
  const parts = found.flatMap(({ lines, start }) =>
    lines.map((line) => ({ line, ...outcomeOf(line, modeOf(options, start), project, depth + 1) })),
  );
  if (parts.some(({ fails }) => fails)) return CAN_FAIL;
  const { why, line } = parts.at(-1)!;
  const marked = line.endsWith(' || true') && why === IGNORED && !isScript;
  const called = found.find(({ name }) => name !== null && words.includes(name)) ?? first;
  return neverBecause(
    inside(
      called.name ?? called.file ?? words[0]!,
      marked
        ? 'a failure is ignored because of "-" in front of the line, or because of "|| true". Leave it out'
        : why,
    ),
  );
}

/** A Makefile can choose how its lines are run, and a justfile as well. */
const shellOptions = (project: ProjectCommands, file: string | null): string =>
  (file === null ? [] : (project.files.lines(file) ?? []))
    .filter((line) => /^(?:\.?SHELL(?:FLAGS)?\s*[:?+]?=|set shell\b)/.test(line))
    .join(' ');
