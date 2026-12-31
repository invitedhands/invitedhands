import { readYaml } from '@invitedhands/protocol';
import { linesOf } from './doc-files.ts';

/** Settings that a page gives itself, between two lines of `---`. Some of them change what the rest of it can do. */

interface PageHeader {
  /** The page decides how it is read. Then any line of it can be code. */
  rewrites: boolean;
  /** Settings that name a program, or something else that runs while the site is built. */
  runs: string[];
  /** Names of files that the finished page contains, and that go up or start at the top. */
  files: string[];
}

/** Whatever is longer, or comes after so many others, is only looked at line by line. */
const MOST = { characters: 20_000, blocks: 20 } as const;

/**
 * MyST for Sphinx: extensions, other marks and values that are put into the text. The ones named here only change how
 * the page looks. Older versions take `substitutions` without `myst` before it.
 */
const REWRITES =
  /^(?:myst\.(?!(?:html_meta|title_to_header|heading_anchors|number_code_blocks|footnote_\w+|suppress_warnings|enable_checkboxes|all_links_external|links_external_new_tab|words_per_minute)(?:\.|$))|substitutions(?:\.|$))/;
/** The same in a header that could not be read. Between double quotes, a code can stand for any letter. */
const MAY_REWRITE = /(?:^|[\s{,?"'])(?:myst|substitutions)["']?\s*:|"(?=[^"\n]*\\)[^"\n]*"\s*:/m;
/** Quarto and MyST-NB: filters are programs, and the others choose which program runs the cells. */
const RUNS = /(?:^|\.)(?:filters|shortcodes|engine|server|knitr|jupyter|mystnb|pdf-engine[\w-]*)(?:\.|$)/;
/** Words, and addresses on the finished website. */
const NO_FILE =
  /(?:^|\.)(?:title|subtitle|description|abstract|keywords|categories|aliases|slug|permalink|href|(?:[\w-]*-)?url)(?:\.|$)/;
const LEADS_AWAY = /^(?:[/\\]|file:|[a-z]:[/\\])|(?:^|[/\\])\.\.(?:[/\\]|$)|^["'].*\\/i;

interface Block {
  text: string;
  /** At the top of the page. Only Quarto reads the others. */
  isHeader: boolean;
}

/**
 * Whether three dashes open or close a block depends on everything before them, so they do both here. A header without
 * an end goes on to the end of the page.
 */
function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = linesOf(text.replace(/^\uFEFF/, ''));
  let from = lines[0]!.startsWith('---') ? 1 : -1;
  for (let at = 1; at <= lines.length; at++) {
    const line = lines[at];
    if (line !== undefined && !/^(?:---|\.\.\.)/.test(line)) continue;
    if (from === 1 || (from > 0 && line !== undefined))
      blocks.push({ text: lines.slice(from, at).join('\n'), isHeader: from === 1 });
    from = line?.startsWith('---') && (lines[at + 1] ?? '').trim() !== '' ? at + 1 : -1;
  }
  return blocks;
}

export type Setting = readonly [name: string, value: string];

/** Every value with its whole name, such as `format.html.css`. */
function* settingsIn(value: unknown, name = ''): Generator<Setting> {
  if (Array.isArray(value)) for (const item of value) yield* settingsIn(item, name);
  else if (typeof value === 'object' && value !== null)
    for (const [key, item] of Object.entries(value))
      yield* settingsIn(item, name === '' ? key : `${name}.${key}`);
  else yield [name, String(value ?? '')];
}

/** For a block that is no YAML for us. It can be ordinary text, or something that only the tools can read. */
function settingsByLine({ text, isHeader }: Block): Setting[] {
  return linesOf(text).flatMap((line): Setting[] => {
    const [whole, name = ''] = /^\s*(?:- +)*(?:["']?([\w-]+)["']?\s*:(?=\s|$))?/.exec(line)!;
    // In a header, a value can go on in the next line. In a text, that is a sentence.
    if (whole.trim() === '' && !isHeader) return [];
    const rest = line.slice(whole.length).replace(/^(?:\s*[&!]\S*(?=\s))+/, '');
    const value = rest.trim().replace(/^(["'])([^"'\\]*)\1$/, '$2');
    if (/^(?:\[.*\]|\{.*\})$/.test(value)) return value.split(/[\s,{}[\]"']+/).map((part) => [name, part]);
    // The text after a mark of a list can begin with an address on a website.
    return /^\/[^"']*\s/.test(value) && !value.includes('..') ? [] : [[name, value]];
  });
}

/** All settings at the top of a page. One that we cannot read has its whole lines as values, without names. */
export function docSettings(text: string): Setting[] {
  const [header] = blocksOf(text);
  if (!header?.isHeader) return [];
  const read = header.text.length <= MOST.characters ? readYaml(header.text) : null;
  return read?.ok ? [...settingsIn(read.value)] : linesOf(header.text).map((line) => ['', line]);
}

export function readHeader(text: string): PageHeader {
  const header: PageHeader = { rewrites: false, runs: [], files: [] };
  for (const [index, block] of blocksOf(text).entries()) {
    const short = index < MOST.blocks && block.text.length <= MOST.characters;
    const read = short ? readYaml(block.text) : null;
    if (block.isHeader && !read?.ok) header.rewrites = MAY_REWRITE.test(block.text);
    for (const [name, value] of read?.ok ? settingsIn(read.value) : settingsByLine(block)) {
      if (block.isHeader && REWRITES.test(name)) header.rewrites = true;
      else if (RUNS.test(name)) header.runs.push(`${name}: ${value}`);
      else if (LEADS_AWAY.test(value) && !NO_FILE.test(name)) header.files.push(value);
    }
  }
  return header;
}
