import type { Changeset, FileChange, Hunk } from './changeset.ts';
import { inPackageJson, inPythonList } from './newly-adds.ts';
import { DOINGS, type Doing, JAVASCRIPT, PYTHON, type Sign } from './newly-signs.ts';
import { isDocPath, isTestPath, matchesAny, protectedBy } from './paths.ts';
import { PLATFORM_PROTECTED_PATHS, WRITTEN_BY_PROGRAMS } from './protected.ts';

/**
 * Where a change starts a program, opens a connection and the like, or does it in another way than before. It is a hint
 * for whoever reads the change, and no reason against it: most of these places are what the change is for. Whoever
 * wants to hide something from it can. It sees the lines that changed and not the ones around them.
 */
export interface Newly {
  places: NewPlace[];
  /** Files of which it cannot tell anything, because it does not know their language. */
  unread: string[];
}
export interface NewPlace {
  does: Doing;
  path: string;
  /** Counted in the new file. */
  lines: number[];
}

type Language = 'javascript' | 'python' | 'package.json' | 'python list' | 'silent' | 'unknown';

const JAVASCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx|html?|svg)$/i;
/** These start nothing. A few that steer a tool have such an ending as well, and they are protected. */
const DATA_FILE =
  /\.(?:json[5cl]?|ya?ml|toml|ini|cfg|properties|csv|tsv|txt|text|xml|css|s[ac]ss|less|styl|po|pot|graphql|gql|proto|map|webmanifest)$/i;
const TEXT_FILE =
  /(?:^|\/)(?:licen[cs]e|copying|notice|authors|contributors|changelog|changes|readme|\.gitignore|\.editorconfig)(?:-\w{1,20})?$/i;
/** A program can have the name of a page of text. */
const PROGRAMS = /(?:^|\/)(?:s?bin|scripts?|tools?)\//i;
/** What a test expects. The programs that run tests load these files as code. */
const SNAPSHOT = /\.snap$/i;

function languageOf({ path, hunks }: FileChange): Language {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name === 'package.json') return 'package.json';
  if (/(?:requirements|constraints)[^/]*\.(?:txt|in)$|(?:^|\/)requirements\/[^/]+\.(?:txt|in)$/i.test(path))
    return 'python list';
  if (/^(?:pyproject\.toml|pipfile|setup\.cfg)$/.test(name)) return 'python list';
  // A program without an ending says in its first line what runs it.
  const first = hunks[0]!.start === 0 ? (hunks[0]!.add[0] ?? '') : '';
  const runs = first.startsWith('#!');
  if (!runs && (isDocPath(path) || (TEXT_FILE.test(path) && !PROGRAMS.test(path)))) return 'silent';
  if (JAVASCRIPT_FILE.test(path) || SNAPSHOT.test(path)) return 'javascript';
  if (/\.py[iw]?$/i.test(path)) return 'python';
  if (/^#!.*\b(?:node|deno|bun|tsx)\b/.test(first)) return 'javascript';
  if (/^#!.*\bpython/.test(first)) return 'python';
  const steers = matchesAny(WRITTEN_BY_PROGRAMS, path) ?? protectedBy(PLATFORM_PROTECTED_PATHS, path);
  return DATA_FILE.test(path) && steers === null && !runs ? 'silent' : 'unknown';
}

/**
 * Whole lines of comment. They can stand in the middle of a text or a page as well, and then code can follow. That takes
 * the end of the text in the same line, or a line before it that goes on, so such a line stays. Without a line before it,
 * a quotation mark is enough. Lines that begin with a star stay too: that can be a multiplication.
 */
const COMMENT = {
  javascript: /(?:(?<=[^\\]\n)|^(?!.*['"]))[^\S\n]*\/\/(?!.*(?:\*\/|[{<`])).*$/gm,
  python: /(?:(?<=[^\\]\n)|^(?!.*['"]))[^\S\n]*(?:#|>>>)(?!.*(?:"""|'''|\{)).*$/gm,
};
const ESCAPE = /\\(?:u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2}))/gi;
const TYPES_ONLY =
  /\b(?:import|export)\s+type\s+(?:\{[^{}]{0,5000}\}|\*\s*as\s+[\w$]+|[\w$]+)\s*from\s*(['"])[^'"\n]{0,300}\1/g;

/** The same code with one spelling for each name: `window['eval']?.(x)` is `window.eval(x)`. Lines stay where they are. */
function plain(text: string, language: 'javascript' | 'python'): string {
  const code = text
    .replace(COMMENT[language], '')
    // Python reads letters of a mathematical font as the usual ones.
    .normalize('NFKC')
    .replace(ESCAPE, (_, ...parts: (string | undefined)[]) => {
      const point = Number.parseInt(parts.slice(0, 3).find((part) => part !== undefined)!, 16);
      return point > 0x20 && point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
    })
    // A backslash at the end of a line joins it with the next one.
    .replace(/\\\n/g, ' \n')
    .replace(/\/\*[\w .,:*-]{0,200}\*\//g, '')
    .replace(/\?\.(?=[\w$[(])/g, (_, at: number, all: string) => (all[at + 2] === '(' ? '' : '.'))
    .replace(/(?<=[\w$)\].])\.?\[[^\S\n]*(['"`])([\w$]{1,100})\1[^\S\n]*\]/g, '.$2');
  return language === 'python' ? code : code.replace(TYPES_ONLY, (all) => all.replace(/[^\n]/g, ' '));
}

/** Of one sign in one piece. Nobody reads more, and each of them is followed to its end. */
const MOST_PLACES = 200;
const MOST_LETTERS = 1000;

/**
 * A name with what it is used on: up to the bracket that closes the call, or `process.env.KEY` up to its end. Null for
 * a very long call. Something may have changed behind the part that was read, so it is like no other.
 */
function useAt(code: string, from: number, end: number): string | null {
  const rest = code.slice(end, end + MOST_LETTERS);
  let at = /^[\w$.]*/.exec(rest)![0].length;
  if (/^\s*\(/.test(rest.slice(at))) {
    let depth = 0;
    for (; at < rest.length; at++) {
      if ('([{'.includes(rest[at]!)) depth++;
      else if (')]}'.includes(rest[at]!) && --depth === 0) break;
    }
    if (at === MOST_LETTERS) return null;
  }
  return code.slice(from, end + at + 1).replace(/[\s;,]+/g, '');
}

interface Found {
  does: Doing;
  /** Two places with the same one do the same. */
  key: string | null;
  /** Counted from the first line of the text. */
  line: number;
}

function lineCounter(text: string): (index: number) => number {
  const ends = [...text.matchAll(/\n/g)].map(({ index }) => index);
  return (index) => {
    const line = ends.findIndex((end) => end >= index);
    return line < 0 ? ends.length : line;
  };
}

/** Many patterns look over spaces, and thousands of them would take long. */
const oneSpace = (text: string): string => text.replace(/[^\S\n]{2,}/g, ' ');

type Counts = (sign: Sign) => boolean;

function findIn(whole: string, path: string, language: Language, counts: Counts): Found[] {
  const text = oneSpace(whole);
  if (language === 'package.json' || language === 'python list') {
    const added = language === 'package.json' ? inPackageJson(text) : inPythonList(path, text);
    const lineAt = lineCounter(text);
    return added.map(({ does, key, index }) => ({ does, key, line: lineAt(index) }));
  }
  if (language !== 'javascript' && language !== 'python') return [];
  const code = plain(text, language);
  const lineAt = lineCounter(code);
  const signs: readonly Sign[] = language === 'python' ? PYTHON : JAVASCRIPT;
  const found = signs.filter(counts).flatMap(({ does, pattern }) =>
    [...code.matchAll(pattern)].slice(0, MOST_PLACES + 1).map(({ 0: name, index }, at) => ({
      does,
      // Nobody looks behind the last one, so it is named in any case.
      key: at === MOST_PLACES ? null : useAt(code, index, index + name.length),
      line: lineAt(index),
    })),
  );
  return /(?:^|\/)setup\.py$/i.test(path) ? [...found, ...findIn(text, path, 'python list', counts)] : found;
}

/** What was there before, and how often. Each of them explains one place that looks the same. */
class Before {
  readonly #left = new Map<string, number>();
  add(found: readonly Found[]): void {
    for (const { does, key } of found) {
      const id = `${does} ${key}`;
      if (key !== null) this.#left.set(id, (this.#left.get(id) ?? 0) + 1);
    }
  }
  takes({ does, key }: Found): boolean {
    const id = `${does} ${key}`;
    const left = key === null ? 0 : (this.#left.get(id) ?? 0);
    if (left > 0) this.#left.set(id, left - 1);
    return left > 0;
  }
}

/** Code that a program loads is no test, whatever its folder is called. The name comes first, because it is rare. */
const LOADS_TEST =
  /(?:[/.'"]|\b(?:from|import)\s)(?:(?:tests?|__tests__|spec|test_\w{1,100})(?:[/.,;)\s'"]|$)|[\w.-]{1,100}[._-](?:test|spec)(?:\.\w{1,4})?['"])(?<=\b(?:from|import|require)\b[^\n;]{0,300})/;
/** All settings of the computer handed on, or one of them whose name says that it is a secret. */
const READS_SECRET =
  /\b(?:env|environb?|getenv)(?:\.get)?(?:\s*\(\s*['"]|\.)\w{0,60}(?:token|secret|key|pass|auth|cred|cookie)\w{0,60}\b(?!\s*=(?!=))|\(\s*(?:process\.env|os\.environb?)\s*[,)]|\{(?=[^{}]{0,300}\}\s*=\s*(?:process|import\.meta)\.env\b)[^{}]{0,300}(?:token|secret|key|pass|auth|cred|cookie)/i;

/** A file from Windows ends its lines with two signs, and the first of them would stand between a backslash and the end. */
const textOf = (lines: readonly string[]): string => lines.map((line) => line.replace(/\r$/, '')).join('\n');
const added = (hunk: Hunk): string => textOf(hunk.add);
const removed = (hunk: Hunk): string => textOf(hunk.remove);

export function newlyDoes({ files }: Pick<Changeset, 'files'>): Newly {
  const read = files.map((file) => ({ file, language: languageOf(file) }));
  const isCode = (language: Language): language is 'javascript' | 'python' =>
    language === 'javascript' || language === 'python';
  const testsAreLoaded = read.some(
    ({ file, language }) =>
      isCode(language) && !isTestPath(file.path) && file.hunks.some((hunk) => LOADS_TEST.test(added(hunk))),
  );
  /** Tests start programs and open connections all day. They also run where the secrets of a project are. */
  const countsIn = (file: FileChange, language: Language): Counts => {
    const { path, hunks } = file;
    const usual: Counts = ({ in_tests }) => in_tests === true;
    if (SNAPSHOT.test(path)) return usual;
    if (!isTestPath(path) || testsAreLoaded) return () => true;
    const reads = isCode(language) && hunks.some((hunk) => READS_SECRET.test(plain(added(hunk), language)));
    return reads ? (sign) => usual(sign) || sign.does === 'connects' || sign.does === 'reads_secrets' : usual;
  };

  // Code that moves into another file is not new.
  const moved = new Before();
  for (const { file, language } of read)
    if (file.op === 'delete')
      moved.add(findIn(removed(file.hunks[0]!), file.path, language, countsIn(file, language)));

  const places: NewPlace[] = [];
  for (const { file, language } of read) {
    if (file.op === 'delete') continue;
    const counts = countsIn(file, language);
    const before = new Before();
    for (const hunk of file.hunks) before.add(findIn(removed(hunk), file.path, language, counts));
    const lines = new Map<Doing, Set<number>>();
    let shift = 1;
    for (const hunk of file.hunks) {
      for (const one of findIn(added(hunk), file.path, language, counts)) {
        if (before.takes(one) || moved.takes(one)) continue;
        lines.set(one.does, (lines.get(one.does) ?? new Set()).add(hunk.start + shift + one.line));
      }
      shift += hunk.add.length - hunk.remove.length;
    }
    for (const [does, found] of lines)
      places.push({ does, path: file.path, lines: [...found].sort((a, b) => a - b) });
  }
  return {
    places: places.sort((a, b) => DOINGS.indexOf(a.does) - DOINGS.indexOf(b.does)),
    unread: read
      .filter(({ file, language }) => language === 'unknown' && file.hunks.some(({ add }) => add.length > 0))
      .map(({ file }) => file.path),
  };
}
