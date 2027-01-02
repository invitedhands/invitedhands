import type { FileChange } from './changeset.ts';
import { isDocPath, isTestPath } from './paths.ts';
import { languageOf, namesIn, unmarkedIn, type Weakening } from './skipped-in.ts';

/** Finds tests that a change removes, skips or empties. */

const TEST_FN = '(?:it|test|describe|context|suite)';
const CHAIN = '\\s*(?:\\.\\s*[a-zA-Z]{1,20}\\s*){0,3}';

/**
 * Ways to make a suite green without fixing anything. `tests_only` marks words that are ordinary elsewhere. What
 * ordinary code also contains is a `guess`: people decide.
 */
const TEST_WEAKENING: readonly (Weakening & { tests_only?: true; only_js?: true })[] = [
  {
    // In Kotlin and Rust, `it.skip(1)` leaves out the first of a list.
    only_js: true,
    name: 'skipped or focused test',
    pattern: new RegExp(
      `\\b${TEST_FN}${CHAIN}\\.\\s*(?:skip|only|todo|fixme|fails|failing|skipIf|runIf|todoIf)\\b`,
      'g',
    ),
  },
  {
    only_js: true,
    name: 'skipped or focused test',
    // Many programs have a `context['user']` that is no test, so that one only counts when it is called.
    pattern:
      /\b(?:it|test|describe|suite)\s*\[\s*['"`]|\bcontext\s*\[\s*['"`][^\]\n]{0,100}\]\s*[(.]\s*['"`(]|(?<![.\w])[xf](?:it|describe|test|context)\s*\(/g,
    tests_only: true,
  },
  {
    only_js: true,
    name: 'skip option',
    pattern: /\b(?:skip|todo|only)['"]?\s*:\s*(?:true\b|['"`])/g,
    tests_only: true,
  },
  {
    name: 'skip marker',
    pattern:
      /\bpytest\.mark\.(?:skip|skipif|xfail)\b|@(?:unittest\.)?(?:skip|skipIf|skipUnless|expectedFailure)\b|\b__test__\s*=\s*False\b|\bcollect_ignore(?:_glob)?\b/g,
    tests_only: true,
  },
  {
    name: 'skip call',
    pattern:
      /\bpytest\.(?:skip|xfail|importorskip)\s*\(|\bSkipTest\b|\b(?:self\.skipTest|t\.skip|this\.skip)\s*\(/g,
  },
  {
    name: 'blanket suppression',
    pattern:
      /eslint-disable(?!-(?:next-)?line)|@ts-nocheck|#\s*type:\s*ignore\s*$|#\s*noqa\s*$|#\s*(?:flake8|ruff):\s*noqa\b|#\s*mypy:\s*ignore-errors\b|#\s*pylint:\s*disable=all/gm,
    in_comment: true,
  },
  {
    name: 'forced success exit',
    // `\s*0?\s*` would try every way to split a long run of spaces.
    pattern: /\bprocess\.exit\s*\(\s*(?:0\s*)?\)|\bos\._exit\s*\(\s*0\s*\)|\bsys\.exit\s*\(\s*(?:0\s*)?\)/g,
    tests_only: true,
  },
  {
    name: 'code behind a condition that is never true',
    pattern:
      /\b(?:if|while)\s*(?:\(\s*(?:0|!1|!true|false|null|undefined|nil)\s*\)|(?:0|False|None|false|nil)\s*(?:[:{\n]|then\b))|\bfalse\s*&&/g,
    tests_only: true,
    guess: true,
  },
  {
    name: 'early return',
    pattern: /\bif\s*(?:\(\s*(?:true|1|!0|!false)\s*\)\s*(?:\{\s*)?|\s*(?:True|true|1)\s*[:{]\s*)return\b/g,
    tests_only: true,
    guess: true,
  },
  {
    name: 'swallowed assertion',
    pattern:
      /\b(?:assert|expect)\b[^\n;]{0,300}\.catch\s{0,9}\(\s{0,9}(?:\(\s{0,9}\w{0,40}\s{0,9}\)|\w{1,40})\s{0,9}=>\s{0,9}(?:\{\s{0,99}\}|null|undefined)\s{0,9}\)/g,
    tests_only: true,
    guess: true,
  },
];

const JS_TEST = /\b(?:it|test|specify)\b[^\n('"`]{0,40}\(\s{0,20}(['"`])((?:(?!\1)[^\\\n]|\\.){1,200})\1/g;
const PYTHON_TEST = /\bdef (test\w{0,200})/g;

const matches = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** Ways to switch a test off, which also count when one only moves from one test to another. */
const SWITCHES_OFF: ReadonlySet<string> = new Set([
  'skipped or focused test',
  'skip option',
  'skip marker',
  'skip call',
  'forced success exit',
]);
const OWNERS = [
  /\b(?:it|test|specify|describe|context|suite)\b[^\n('"`]{0,40}\(\s{0,20}(['"`])(?<name>(?:(?!\1)[^\\\n]|\\.){1,200})\1/,
  // A subtest in Go: `t.Run("name", …)`.
  /\b[tbs]\.Run\s*\(\s*"(?<name>(?:[^"\\\n]|\\.){1,200})"/,
  /\b(?:def|fn|func|function|fun|void)\s+(?<name>\w{1,200})/,
  // A test in C# that waits: `public async Task Name()`.
  /\b(?:Value)?Task(?:<[\w.]{1,100}>)?\s+(?<name>\w{1,200})\s*\(/,
  // A table of cases stands between the word and the name: `it.each([…])('name', …)`.
  /\b(?:it|test|describe)(?:\s*\.\s*\w{1,20}){0,3}\s*\.\s*each\b[^\n]{0,300}?[)`]\s{0,20}\(\s{0,20}(['"`])(?<name>(?:(?!\1)[^\\\n]|\\.){1,200})\1/,
  // The same when the table ends on a line of its own.
  /^\s{0,40}[\]}`]\s{0,10}\)\s{0,10}\(\s{0,20}(['"`])(?<name>(?:(?!\1)[^\\\n]|\\.){1,200})\1/,
  // Ruby: `it "name" do`.
  /^\s*(?:RSpec\.)?[xf]?(?:it|test|specify|example|scenario|describe|context|feature)\s+(['"])(?<name>(?:(?!\1)[^\\\n]|\\.){1,200})\1[^\n]{0,200}?(?:\bdo\b|\{)/,
];
/** A line of this kind belongs to the test that follows it. */
const ABOVE_ITS_TEST = /^\s*(?:@|#\[|\[)/;

/** One place that switches a test off: what it says, and the test it belongs to, as far as these lines tell. */
interface Mark {
  text: string;
  owner: string | null;
  hunk: number;
}

/** One side of one block, with the name of a test that stands at or before, and at or after, each line. */
interface Side {
  code: string;
  clean: string;
  above: () => { before: (string | null)[]; after: (string | null)[] };
}

function sideOf(lines: readonly string[], path: string): Side {
  const code = codeOf(lines.join('\n'), path);
  let names: ReturnType<Side['above']> | undefined;
  return {
    code,
    clean: cleanCodeOf(lines.join('\n'), path),
    above: () => {
      if (names) return names;
      const own = code.split('\n').map((row) => {
        for (const owner of OWNERS) {
          const name = owner.exec(row)?.groups?.name;
          if (name) return name;
        }
        return null;
      });
      let last: string | null = null;
      const before = own.map((name) => (last = name ?? last));
      last = null;
      const after = own
        .toReversed()
        .map((name) => (last = name ?? last))
        .reverse();
      names = { before, after };
      return names;
    },
  };
}

function marksIn(sides: readonly Side[], rule: Weakening): Mark[] {
  return sides.flatMap((side, hunk) => {
    const searched = rule.in_string ? side.code : side.clean;
    let [line, start] = [0, 0];
    return [...searched.matchAll(rule.pattern)].map((match) => {
      // The matches come in order, so each line break is looked for once.
      for (let next = searched.indexOf('\n', start); next >= 0 && next < match.index; ) {
        line++;
        start = next + 1;
        next = searched.indexOf('\n', start);
      }
      const end = searched.indexOf('\n', start);
      const row = searched.slice(start, end < 0 ? undefined : end);
      const { before, after } = side.above();
      const owner = (ABOVE_ITS_TEST.test(row) ? after : before)[line] ?? null;
      return { text: match[0].replace(/\s+/g, ''), owner, hunk };
    });
  });
}

/**
 * Whether a marker stands somewhere new, although there are no more of them than before. It is the old one when it
 * belongs to the same test, or when it stays in its block and the lines did not tell which test it belonged to.
 */
function movedMark(removed: readonly Side[], added: readonly Side[], rule: Weakening): boolean {
  const open = marksIn(added, rule);
  if (open.length === 0) return false;
  const known = new Map<string, Mark[]>();
  const keyOf = ({ text, owner }: Mark): string => JSON.stringify([text, owner]);
  const before = marksIn(removed, rule);
  for (const old of before)
    if (old.owner !== null) known.set(keyOf(old), [...(known.get(keyOf(old)) ?? []), old]);
  const taken = new Set<Mark>();
  // The certain pairs first, so that a guess cannot take the partner of one of them.
  const rest = open.filter((now) => {
    const old = now.owner === null ? undefined : known.get(keyOf(now))?.pop();
    if (old) taken.add(old);
    return !old;
  });
  // Only one whose test is not known can be any other one in the same block.
  const unnamed = new Map<string, number>();
  const blockOf = ({ text, hunk }: Mark): string => JSON.stringify([text, hunk]);
  for (const old of before)
    if (!taken.has(old) && old.owner === null)
      unnamed.set(blockOf(old), (unnamed.get(blockOf(old)) ?? 0) + 1);
  return rest.some((now) => {
    const left = unnamed.get(blockOf(now)) ?? 0;
    unnamed.set(blockOf(now), left - 1);
    return left <= 0;
  });
}

/** Comments that begin a line. A test inside one no longer runs. What stands behind the end of one is code again. */
const COMMENTS = /^[ \t]*\/\*[\s\S]*?\*\/|^[ \t]*(?:\*\/|(?:\/\/|#|\*|\/\*)(?:[^\n]*?\*\/|.*$))/gm;
/** The same where `#` begins something else, such as `#[test]` in Rust. */
const SLASH_COMMENTS = /^[ \t]*\/\*[\s\S]*?\*\/|^[ \t]*(?:\*\/|(?:\/\/|\*|\/\*)(?:[^\n]*?\*\/|.*$))/gm;

const withoutComments = (text: string, comments = COMMENTS): string =>
  text.replace(comments, '').replace(/\/\*[^*\n]{0,200}\*\//g, '');

const codeOf = (text: string, path: string): string =>
  withoutComments(text, languageOf(path)?.hash_is_code ? SLASH_COMMENTS : COMMENTS);

/**
 * Strips inline comments and blanks the contents of string literals (keeping quote delimiters so patterns matching
 * quote syntax still work). Single-pass O(n) and preserves newlines.
 */
function stripInlineCommentsAndStrings(code: string, hashIsCode: boolean): string {
  const out: string[] = [];
  let line = 0;
  let unclosedDouble = -1;
  let unclosedSingle = -1;
  let unclosedTick = -1;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === '\n') {
      line++;
      out.push('\n');
    } else if (ch === '\\' && next !== undefined) {
      out.push(ch, next);
      if (next === '\n') line++;
      i++;
    } else if (ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      if (i < code.length) {
        line++;
        out.push('\n');
      }
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') {
          line++;
          out.push('\n');
        }
        i++;
      }
      i++;
    } else if (ch === '#' && !hashIsCode) {
      while (i < code.length && code[i] !== '\n') i++;
      if (i < code.length) {
        line++;
        out.push('\n');
      }
    } else if (!hashIsCode && (ch === '"' || ch === "'") && next === ch && code[i + 2] === ch) {
      const triple = ch + ch + ch;
      out.push(triple);
      i += 3;
      while (i < code.length) {
        if (code[i] === '\\' && i + 1 < code.length) {
          if (code[i + 1] === '\n') {
            line++;
            out.push('\n');
          }
          i += 2;
        } else if (code[i] === ch && code[i + 1] === ch && code[i + 2] === ch) {
          out.push(triple);
          i += 2;
          break;
        } else {
          if (code[i] === '\n') {
            line++;
            out.push('\n');
          }
          i++;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === '`') {
      const knownUnclosed =
        ch === '"' ? unclosedDouble === line : ch === "'" ? unclosedSingle === line : unclosedTick === 0;
      if (knownUnclosed) {
        out.push(ch);
        continue;
      }
      const end = ch === '`' ? endOfString(code, i + 1, ch) : endOfStringOnLine(code, i + 1, ch);
      if (end >= 0) {
        out.push(ch);
        if (ch === '`') {
          for (let j = i + 1; j < end - 1; j++) {
            if (code[j] === '\n') {
              line++;
              out.push('\n');
            }
          }
        }
        out.push(ch);
        i = end - 1;
      } else {
        if (ch === '"') unclosedDouble = line;
        else if (ch === "'") unclosedSingle = line;
        else unclosedTick = 0;
        out.push(ch);
      }
    } else {
      out.push(ch);
    }
  }
  return out.join('');
}

function endOfStringOnLine(line: string, from: number, quote: string): number {
  for (let at = from; at < line.length && line[at] !== '\n'; at++) {
    if (line[at] === '\\') at++;
    else if (line[at] === quote) return at + 1;
  }
  return -1;
}

const cleanCodeOf = (text: string, path: string): string =>
  stripInlineCommentsAndStrings(codeOf(text, path), languageOf(path)?.hash_is_code === true);

export function testNames(text: string, path: string): Set<string> {
  const language = languageOf(path);
  const code = codeOf(text, path);
  return new Set([
    ...[...code.matchAll(JS_TEST)].map((match) => match[2]!),
    ...[...code.matchAll(PYTHON_TEST)].map((match) => match[1]!),
    ...(language ? namesIn(code, language) : []),
  ]);
}

/**
 * Whether these lines begin a comment or a long string that they do not end. A change can also start in the middle of
 * a comment and stop in the middle of the next one, because that is how a comparison splits it. That changes nothing.
 */
function leavesOpen(lines: readonly string[], python: boolean): boolean {
  if (python) return matches(lines.join('\n'), /"""|'''/g) % 2 === 1;
  let inside = false;
  let began: boolean | null = null;
  for (const line of lines) {
    const marks = /\*\/|\/\*|\/\/|["'`]/g;
    const single = new Set<string>();
    for (let mark = marks.exec(line); mark; mark = marks.exec(line)) {
      const [part] = mark;
      if (inside) {
        if (part === '*/') inside = false;
      } else if (part === '//') break;
      else if (part === '/*') inside = true;
      else if (part !== '*/' && !single.has(part)) {
        // Text in quotes can look like the beginning of a comment, such as 'src/**' or `${folder}/*.js`.
        const end = endOfString(line, marks.lastIndex, part);
        if (end < 0) single.add(part);
        else marks.lastIndex = end;
      }
      if (began === null && (part === '/*' || part === '*/')) began = part === '*/' && /^\s*\*/.test(line);
    }
  }
  return inside && !began;
}

/** Where the text in these quotes ends on this line, or -1. */
function endOfString(line: string, from: number, quote: string): number {
  for (let at = from; at < line.length; at++) {
    if (line[at] === '\\') at++;
    else if (line[at] === quote) return at + 1;
  }
  return -1;
}

/** Nothing on the same level can follow a return, except comments, other cases and what closes the block. */
const AFTER_RETURN =
  /^([ \t]*)return\b(?![^\n]*[([{,=&|?:+]$)[^\n]*\n(?:[ \t]*(?:(?:\/\/|#|\/?\*)[^\n]*)?\n)*\1(?!case\b|default\b|end\b|[?:&|.+])[^\s})\]]/m;
/** Added as the only line, it can end a test before the assertions that follow it. */
const LONE_RETURN = /^\s*return\b[^\n]*$/;
const RETURNS = /^[ \t]*return\b/m;

const ASSERTS = /\b(?:assert\w*|expect|should|verify)\b/i;
const EMPTY_CATCH =
  /\}\s{0,99}catch\s{0,99}(?:\([^()\n]{0,200}\)\s{0,99})?\{\s{0,999}\}|\bexcept\b[^\n:]{0,200}:\s{0,99}(?:pass\b|\.\.\.)/g;

/** Whether a failure disappears in an empty catch: one with an assertion in front of it, or one put around old code. */
function swallows(code: string): boolean {
  let from = 0;
  for (const { 0: found, index } of code.matchAll(EMPTY_CATCH)) {
    const start = [...code.slice(from, index).matchAll(/\btry\b/g)].at(-1);
    if (!start || ASSERTS.test(code.slice(from + start.index, index))) return true;
    from = index + found.length;
  }
  return false;
}

interface Weakenings {
  /** Certain enough to refuse the change. */
  problems: string[];
  /** Also found in ordinary code, so people have to look. */
  guesses: string[];
}

/** The code that follows is still in the file, so the names of the tests do not show that it never runs. */
function switchedOff({ path, hunks }: FileChange): Weakenings {
  const python = path.endsWith('.py');
  const problems: string[] = [];
  const guesses: string[] = [];
  for (const { add, remove } of hunks) {
    const [after, before] = [add.join('\n'), remove.join('\n')];
    if (
      (LONE_RETURN.test(after) && !RETURNS.test(before)) ||
      (AFTER_RETURN.test(after) && !AFTER_RETURN.test(before))
    )
      guesses.push('early return');
    if (leavesOpen(add, python) && !leavesOpen(remove, python)) problems.push('comment around existing code');
    if (swallows(withoutComments(after)) && !swallows(withoutComments(before)))
      guesses.push('swallowed assertion');
  }
  return { problems, guesses };
}

/** The names of tests in all files of a change. A test may move to another file, as long as it still exists. */
export const namesAdded = (files: readonly { path: string; added: string }[]): Set<string> =>
  new Set(files.flatMap(({ path, added }) => [...testNames(added, path)]));

export function weakenings(file: FileChange, added: string, allAdded: ReadonlySet<string>): Weakenings {
  if (isDocPath(file.path)) return { problems: [], guesses: [] };
  const language = languageOf(file.path);
  const test = isTestPath(file.path) || language?.tests.test(file.path) === true;
  if (test && file.op === 'delete') return { problems: ['deletes a test file'], guesses: [] };
  const removed = file.hunks.flatMap((hunk) => hunk.remove).join('\n');
  const [cleanNow, cleanBefore] = [cleanCodeOf(added, file.path), cleanCodeOf(removed, file.path)];
  const [now, before] = [codeOf(added, file.path), codeOf(removed, file.path)];
  const textFor = (rule: Weakening): [string, string] =>
    rule.in_comment ? [added, removed] : rule.in_string ? [now, before] : [cleanNow, cleanBefore];
  const found = TEST_WEAKENING.filter((rule) => {
    const { tests_only, only_js, pattern } = rule;
    const [after, prev] = textFor(rule);
    return (
      (test || !tests_only) &&
      !(only_js && (language || file.path.endsWith('.py'))) &&
      matches(after, pattern) > matches(prev, pattern)
    );
  });
  if (language) {
    const own = [...(language.anywhere ?? []), ...(test ? language.in_tests : [])];
    found.push(
      ...own.filter((rule) => {
        const [after, prev] = textFor(rule);
        const more = matches(after, rule.pattern) - matches(prev, rule.pattern);
        return rule.lost ? more < 0 : more > 0;
      }),
    );
  }
  const problems = found.filter(({ guess }) => !guess).map(({ name }) => name);
  const guesses = found.filter(({ guess }) => guess).map(({ name }) => name);
  if (test) {
    const rules = [
      ...TEST_WEAKENING.filter(({ only_js }) => !(only_js && (language || file.path.endsWith('.py')))),
      ...(language ? [...(language.anywhere ?? []), ...language.in_tests] : []),
    ].filter((rule) => {
      if (!SWITCHES_OFF.has(rule.name) || rule.guess || rule.lost || rule.in_comment) return false;
      // Only where the change both takes away and adds one can it have moved.
      const [after, prev] = textFor(rule);
      return matches(after, rule.pattern) > 0 && matches(prev, rule.pattern) > 0;
    });
    if (rules.length > 0) {
      const removedSides = file.hunks.map(({ remove }) => sideOf(remove, file.path));
      const addedSides = file.hunks.map(({ add }) => sideOf(add, file.path));
      problems.push(
        ...rules.filter((rule) => movedMark(removedSides, addedSides, rule)).map(({ name }) => name),
      );
    }
    const off = switchedOff(file);
    problems.push(...off.problems);
    guesses.push(...off.guesses);
  }
  const gone = [...testNames(removed, file.path)].filter((name) => !allAdded.has(name));
  if (test) problems.push(...gone.map((name) => `removes or renames the test "${name.slice(0, 60)}"`));
  if (language && (test || language.anywhere))
    for (const { remove, add } of file.hunks) {
      const [before, after] = [remove, add].map((lines) => codeOf(lines.join('\n'), file.path));
      problems.push(...unmarkedIn({ remove: before!, add: after! }, language, allAdded));
    }
  return { problems: [...new Set(problems)], guesses: [...new Set(guesses)] };
}
