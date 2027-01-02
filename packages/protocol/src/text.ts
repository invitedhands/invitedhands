/** Handling of text written by strangers: what a reader can see, and how to show it without surprises. */
import { PROTECTED_BARE_NAMES, PROTECTED_ENDINGS } from './protected.ts';

/** "a, b and c". */
export const andList = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/**
 * Characters that show nothing or move what is shown: controls, line separators, and everything Unicode calls
 * "default ignorable" (zero-width, bidirectional, fillers, tags, variation selectors).
 */
const HIDDEN = /[\p{Cc}\u2028\u2029\p{Default_Ignorable_Code_Point}]/u;
const HIDDEN_RUNS = new RegExp(`${HIDDEN.source}+`, 'gu');

/** Nearly all lines of code. Checking for them first saves the slower steps. */
const PLAIN = /^[\t\x20-\x7e]*\r?$/;

/** Emoji need some of those characters to look right. Only the exact standard combinations are let through. */
const EMOJI =
  /\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?\ufe0f?(?:\u200d\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?\ufe0f?)*|[0-9#*]\ufe0f\u20e3/gu;

/** True when one line holds a character that a reader cannot see. Tabs, and a final carriage return, are fine. */
export function hidesText(line: string): boolean {
  if (PLAIN.test(line)) return false;
  return HIDDEN.test(line.replace(/\r$/, '').replaceAll('\t', ' ').replace(EMOJI, ''));
}

const JOINING =
  '[\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}]';
/** These scripts are spelled with joiners between letters. In code they stay refused: names could differ unseen. */
const JOINERS = new RegExp(`(?<=${JOINING})[\\u200c\\u200d](?=${JOINING})`, 'gu');

/** For text that people read, such as an issue or a page of documentation. It may have several lines. */
export const hidesProse = (text: string): boolean => text.replace(JOINERS, '').split('\n').some(hidesText);

/** Removes everything a reader cannot see and puts the rest on one line. */
export function oneLine(text: string): string {
  return text.replace(HIDDEN_RUNS, ' ').replace(/\s+/g, ' ').trim();
}

/** Shortens text without cutting a character in half. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text
    .slice(0, max - 1)
    .toWellFormed()
    .replace(/\ufffd$/, '')
    .trimEnd()}…`;
}

const ENDINGS = [
  '[cm]?[jt]sx?|vue|svelte|py|rb|php|java|kts?|go|rs|c|h|cc|cpp|hpp|cs|swift|scala|exs?|erl|hs|lua|pl|sh|ps1|sql',
  'html?|css|scss|json|ya?ml|toml|ini|cfg|lock|xml|md|rst|txt|tf|nix|proto',
  'gemspec|sbt|cabal|rake|podspec|nimble|rockspec|lockb|lockfile|code-workspace',
  ...PROTECTED_ENDINGS,
].join('|');
const LETTER = '[\\p{L}\\p{N}_.@+~$%-]';
/** Whatever stands around it, such as a dash, a star or a line number. Only a letter or a digit after it makes another word. */
const FILE_NAME = new RegExp(
  `(?<!${LETTER}|/)(?:${LETTER}|/)*[\\p{L}\\p{N}_-]\\.(?:${ENDINGS})(?![\\p{L}\\p{N}])`,
  'giu',
);
const WITH_FOLDER = new RegExp(`(?<!${LETTER})${LETTER}+(?:/${LETTER}+)+`, 'gu');
/** Names of files without an ending that tells. Case counts: "license" is a word, `LICENSE` is a file. */
export const BARE_FILE_NAMES: readonly string[] = [
  ...[
    'Makefile',
    'GNUmakefile',
    'Dockerfile',
    'Containerfile',
    'Jenkinsfile',
    'Gemfile',
    'Rakefile',
    'Procfile',
  ],
  ...['Vagrantfile', 'LICENSE', 'LICENCE', 'COPYING', 'CODEOWNERS'],
  ...PROTECTED_BARE_NAMES,
];
/** Those, and names whose ending is too common or too short to stand in the list above. */
const KNOWN_NAMES = [
  ...BARE_FILE_NAMES.map((name) => name.replaceAll('.', '\\.')),
  '(?:Makefile|Dockerfile|Containerfile|Jenkinsfile|Pipfile)\\.[\\w-]+',
  'mvnw\\.cmd|gradlew\\.bat|build\\.zig\\.zon|go\\.(?:mod|sum)',
  '\\.(?:env(?:\\.[\\w-]+)?|gitignore|gitattributes|gitmodules|dockerignore|npmrc|nvmrc|yarnrc|editorconfig|htaccess)',
].join('|');
const KNOWN_FILE = new RegExp(
  `(?<!${LETTER}|/)_{0,3}((?:${LETTER}+/)*(?:${KNOWN_NAMES}))(?![\\p{L}\\p{N}]|[.-][\\p{L}\\p{N}])`,
  'gu',
);
/** Marks on letters and characters that show nothing would cut a name into pieces that look like no file. */
const bare = (text: string): string =>
  text.normalize('NFKD').replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '');
/** Reviewers write these all the time, and mean no file. */
const PRODUCTS = /^(?:Node|Next|Nuxt|Vue|Express)\.js$/;

/** `app/[id]/(shop)/page.tsx` is one name, although brackets end every other one. */
const withoutBrackets = (text: string): string =>
  text
    .replace(/\[{1,2}([\w.-]{1,100})\]{1,2}(?=[/.][\w[(])/g, '~$1~')
    .replace(/\(([\w.-]{1,100})\)(?=\/[\w~[(])/g, '+$1+');

/** Other signs can be a part of a name, too. Below, such a name would fall into pieces that look like others. */
const withoutOdd = (text: string, own: readonly string[]): string =>
  own
    .filter((path) => !new RegExp(`^(?:${LETTER}|/)+$`, 'u').test(path))
    .flatMap((path) => [path, path.slice(path.lastIndexOf('/') + 1)])
    .map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
    .reduce((rest, name) => rest.replace(new RegExp(`(?<![\\w/.-])${name}`, 'g'), ' '), text);

/**
 * Whether a text names a file that is not one of these. Words about a change can describe a flaw in code that is merged
 * already, and the files that they name are all that a program can go by. "and/or" looks like one as well, so ask only
 * where a wrong yes costs little.
 */
export function namesOtherFile(text: string, paths: readonly string[]): boolean {
  const own = paths.map((path) => withoutBrackets(bare(path)));
  const plain = withoutOdd(withoutBrackets(bare(text).replaceAll('\\', '/')), own);
  const files = [
    ...(plain.match(FILE_NAME) ?? []),
    ...Array.from(plain.matchAll(KNOWN_FILE), (found) => found[1]!),
  ];
  const folders = plain.replace(FILE_NAME, ' ').match(WITH_FOLDER) ?? [];
  const isOwn = (name: string): boolean => own.some((path) => path === name || path.endsWith(`/${name}`));
  return [...files, ...folders]
    .map((name) => name.replace(/^\.?\//, '').replace(/(?<!\.)\.+$/, ''))
    .filter((name) => !PRODUCTS.test(name))
    .some((name) => !isOwn(name) && !isOwn(name.replace(/^[_~]+/, '')));
}

/** Shows a line of code exactly, with anything invisible written out. */
export function revealLine(line: string): string {
  let shown = '';
  for (const char of line) {
    if (char === '\t') shown += '→   ';
    else if (HIDDEN.test(char)) shown += `\\u{${char.codePointAt(0)!.toString(16)}}`;
    else shown += char;
  }
  return shown;
}

/** One spelling for all names that some file system treats as the same file. */
export function foldName(name: string): string {
  return name.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
}

/**
 * Puts untrusted text in a code span, the one place where GitHub follows no mention, reference, link, formula or
 * formatting. Escaping does not work: GitHub decodes entities before it looks for references. It also shows the
 * maintainer at a glance which words are ours and which came from a volunteer.
 */
export function inertText(text: string, max: number): string {
  // A volunteer could quote some digest next to the words "verification code" and make the real one look doubled.
  const plain = shorten(oneLine(text.replaceAll('`', "'").replace(/[0-9a-f]{64,}/gi, '…')), max);
  // A second barrier, in case the text is ever copied out of the span.
  return `\`${plain.replace(/[@#]/g, '$&\u200b') || '-'}\``;
}

/** Makes text safe where no code span is possible: in a pull request title and in a commit message. */
export function inertTitle(title: string, max: number): string {
  const plain = oneLine(title)
    // Brackets carry "[skip ci]"; the others start mentions and references. First, because what is left can be a link.
    .replace(/[@#[\]]/g, '')
    // "Fixes https://github.com/…/issues/12" closes that issue, also in another project.
    .replace(/(?:https?:\/\/|www\.|github\.com\/)\S+/gi, 'link')
    .replace(/\bGH-(?=\d)/gi, 'GH ')
    // GitHub decodes "&commat;" before it looks for mentions. Last, because removing signs can complete such a name.
    .replace(/&(?=[a-z][a-z0-9]*;)/gi, '& ');
  return shorten(oneLine(plain), max) || 'Untitled';
}
