import { posix } from 'node:path';

/**
 * Pages can take in other files while a site is built: a directive shows the text of a file, and images and downloads
 * are copied to the website. With a path that leaves the project, the page would publish a file of the computer that
 * builds the site, such as a password. The readers here return the name of every file that a page takes in, and
 * `leavesProject` says which of them the project does not have.
 */

export const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** What can stand before a block of code in Markdown: marks of lists, quotations, definitions and footnotes. */
const BEFORE_BLOCK = String.raw`^(?:[\s>*+\-\d.)]|:(?=\s)|\[\^[^\]]+\]:)*`;
export const BLOCK = new RegExp(`${BEFORE_BLOCK}(\`{3,}|~{3,}|:{3,})(.*)$`);

const DIRECTIVE = /(?<!\S)\.\.\s+(?:\|[^|]+\|\s+)?([^\s:](?:[^\s]*[^\s:])?)\s?::(?=\s|$)/g;
/** Nobody writes more of them into one line. */
export const MOST_DIRECTIVES = 20;

export interface Directive {
  name: string;
  /** What follows it in its line. That can be another directive, because the text of a note begins there. */
  argument: string;
  /** What stands between it and the one before it, or the beginning of the line. */
  before: string;
  column: number;
}

/** The directives of reStructuredText in one line, and at most one more than anybody writes. */
export function directivesIn(line: string): Directive[] {
  const found: Directive[] = [];
  let end = 0;
  for (const match of line.matchAll(DIRECTIVE)) {
    const { 0: whole, 1: name = '', index } = match;
    const before = line.slice(end, index);
    end = index + whole.length;
    found.push({ name, argument: line.slice(end), before, column: index });
    if (found.length > MOST_DIRECTIVES) break;
  }
  return found;
}

export const width = (line: string): number => line.length - line.trimStart().length;
export const withoutTabs = (line: string): string => line.replaceAll('\t', '        ');

/** Directives whose argument is a file, and options that name one. */
const TAKES_FILE = /^(?:include|literalinclude|image|figure|thumbnail|mermaid)$/i;
const TAKES_TEXT = /^(?:literal)?include$/i;
const FILE_OPTION = /^(?:file|diff|img-(?:top|bottom|background))$/i;

/** The text behind an address becomes part of the page, and it can be one that only the building computer reaches. */
const behindAddress = (name: string): string => (/^[a-z][\w+.-]*:\/\//i.test(name) ? `url:${name}` : name);

/** Collects the files that one directive names. Names can go on over several lines. */
class Head {
  readonly #names: { takes: boolean; text: string }[];
  readonly #takesText: boolean;

  constructor(directive: string, argument: string) {
    this.#takesText = TAKES_TEXT.test(directive);
    this.#names = [{ takes: TAKES_FILE.test(directive), text: argument.trim() }];
  }

  get isEmpty(): boolean {
    return this.#names.every(({ text }) => text === '');
  }

  option(name: string, value: string): void {
    const text = /^url$/i.test(name) ? `url:${value.trim()}` : value.trim();
    this.#names.push({ takes: FILE_OPTION.test(name) || text.startsWith('url:'), text });
  }

  goOn(line: string): void {
    this.#names.at(-1)!.text += line.trim();
  }

  files(): string[] {
    const names = this.#names.filter(({ takes, text }) => takes && text !== '').map(({ text }) => text);
    return this.#takesText ? names.map(behindAddress) : names;
  }
}

const LIST_MARKS = /^\s*(?:(?:[-*+•‣⁃]|\(?(?:\w{1,9}|#)[.)])\s+)*$/;
const CLIMBS = /(?:^|[\s|/\\])\.\.[/\\]/;

export function sphinxFiles(text: string): string[] {
  const found = downloads(text);
  const lines = linesOf(text).map(withoutTabs);
  let inTable = false;
  for (const [at, line] of lines.entries()) {
    const directives = directivesIn(line);
    if (line.trim() === '') inTable = false;
    if (directives.length === 0) {
      // Names in the cells of a table can go on in the next line, among those of other cells.
      if (inTable && CLIMBS.test(line)) found.push(`/${line.trim()}`);
      continue;
    }
    const { column } = directives[0]!;
    let atStart = true;
    // Two directives in one line can both seem to be the one that the next lines belong to.
    const names = new Set<string>();
    for (const { name, argument, before } of directives) {
      atStart &&= LIST_MARKS.test(before);
      if (atStart) {
        for (const file of rstHead(lines, at, column, new Head(name, argument)).files()) names.add(file);
        continue;
      }
      inTable = true;
      const [cell = ''] = argument.trim().split(/\s*\||\s{2,}/);
      if (TAKES_FILE.test(name)) names.add(cell === '' ? `/${line.trim()}` : cell);
    }
    found.push(...names);
  }
  return found;
}

/** Reads the lines of a directive until its content begins or something with less space before it follows. */
function rstHead(lines: readonly string[], at: number, indent: number, head: Head): Head {
  for (let next = at + 1; next < lines.length; next++) {
    const line = lines[next]!;
    if (line.trim() === '') {
      if (head.isEmpty) continue;
      break;
    }
    if (width(line) <= indent) break;
    const [, option, value = ''] = /^\s*:([\w-]+):(?=\s|$)(.*)$/.exec(line) ?? [];
    if (option === undefined) head.goOn(line);
    else head.option(option, value);
  }
  return head;
}

/** Files that HTML in a page shows. The builder copies them to the website, whatever they contain. */
export function htmlFiles(text: string): string[] {
  const named = [
    /(?<![\w:@.-])(src|srcset|poster|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi,
    /<(image|use)\b[^<>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi,
  ];
  return named
    .flatMap((attribute) => [...text.matchAll(attribute)])
    .flatMap(([, kind = '', ...values]) => {
      const value = values.find((item) => item !== undefined) ?? '';
      // Several images for several sizes, each with a number after its name.
      return /^srcset$/i.test(kind)
        ? value.split(',').map((part) => part.trim().split(/\s/)[0]!)
        : [value.trim()];
    });
}
/** An address on the finished website looks the same as a file at the top of the project or of the computer. */
export const fromTop = (name: string): boolean => /^\/(?!.*(?:\.\.|[&%\\]))/s.test(name);

/** Markdown as MyST, Quarto, MDX and Vue read it: directives, links, images and downloads. */
export function markdownFiles(text: string): string[] {
  const found = [...downloads(text), ...htmlFiles(text).filter((name) => !fromTop(name))];
  const links = [
    /\]\(\s*(?:<([^<>\n]*)>|((?:[^\s()]|\([^\s()]*\))+))/g,
    /\]:\s*(?:<([^<>\n]*)>|(\S+))/g,
    /<(path:[^<>\s]*)>/gi,
    /\{\{<\s*video\s+["']?([^\s"']+)/g,
  ];
  for (const link of links) for (const [, a, b] of text.matchAll(link)) found.push(a ?? b ?? '');
  for (const [, name] of text.matchAll(/\{\{<\s*(?:include|embed)\s+["']?([^\s"']+)/g))
    found.push(behindAddress(name!));
  const lines = linesOf(text);
  for (const [at, line] of lines.entries()) {
    const directive = mystDirective(BLOCK.exec(line)?.[2]);
    if (directive) found.push(...mystHead(lines, at, new Head(directive.name, directive.argument)).files());
  }
  return found;
}

/** What stands behind the opening of a block in MyST, such as `{image} photo.png`. Null for a block that only shows code. */
export function mystDirective(info = ''): { name: string; argument: string } | null {
  const [, name, argument = ''] = /^\s*\{\s*([^}\s]+)\s*\}(.*)$/.exec(info) ?? [];
  return name === undefined ? null : { name, argument };
}

/** Options stand between two lines of `---`, or each of them begins with a colon. */
function mystHead(lines: readonly string[], at: number, head: Head): Head {
  const plain = (line = ''): string => line.replace(/^[\s>]+/, '');
  const inYaml = plain(lines[at + 1]).startsWith('---');
  for (let next = at + (inYaml ? 2 : 1); next < lines.length; next++) {
    const line = plain(lines[next]);
    if (BLOCK.test(line) || (inYaml ? line.startsWith('---') : !line.startsWith(':'))) break;
    const setting = inYaml ? line : line.slice(1);
    const [, option, value = ''] = /^["']?([\w-]+)["']?\s*:(?=\s|$)(.*)$/.exec(setting) ?? [];
    if (option !== undefined) head.option(option, value);
    // A name in quotes can be written in ways that only the tool itself can read.
    else if (/^["'].*\\/.test(setting)) head.option('file', setting);
    else head.goOn(setting);
  }
  return head;
}

function downloads(text: string): string[] {
  const roles = text.matchAll(/(?::download:|\{download\})`([^`]*)`|`([^`]*)`:download:/gi);
  return [...roles].map(([, before, after]) => {
    const title = before ?? after ?? '';
    return /<([^<>]*)>\s*$/.exec(title)?.[1] ?? title;
  });
}

/** MkDocs with one of the plugins that take in files: Snippets, markdown-include and include-markdown. */
export function mkdocsFiles(text: string): string[] {
  const inline =
    /-8<-+[ \t]+(?:"([^"\n]+)"|'([^'\n]+)')|\{!([^!\n]+)!\}|\{%-?\s*include[\w-]*\s+(?:"([^"]+)"|'([^']+)')/g;
  const names = [...text.matchAll(inline)].map((match) => match.slice(1).find((name) => name) ?? '');
  let inBlock = false;
  for (const line of linesOf(text).map((item) => item.trim())) {
    if (/^-+8<-+$/.test(line)) inBlock = !inBlock;
    else if (inBlock) names.push(line);
  }
  // A name can end with the lines or the section to show.
  const withoutPart = (end: string): string => end.replace(/:.*/, '');
  return names.map((name) => behindAddress(name.trim().replace(/(?<![\w:-])[\w:-]+$/, withoutPart)));
}

export interface Place {
  /** Path of the page in the project. */
  page: string;
  /** Whether the project has a file or a folder at this path. */
  has: (path: string) => boolean;
  /** Set for a website made with MDX or Vue. There a name can also be the address of another page. */
  site?: boolean;
}

/**
 * Whether a page that takes in this file would show something that is not in the project. A name that only goes down is
 * never outside. One that goes up or starts at the top has to name something that the project has, because a page can be
 * taken into another one, and then the same name begins at a different folder.
 */
export function leavesProject(name: string, place: Place): boolean {
  const plain = name.trim().replace(/^(["'])([^"'\\]*)\1$/, '$2');
  if (/^(?:https?:|mailto:|ftp:|tel:|data:|#)/i.test(plain)) return false;
  // Codes for signs, in Markdown and between the quotes of a setting, can stand for anything.
  if (/^(?:url|file|[a-z]):|&(?:#\w+|\w+);|^["'].*\\/i.test(plain)) return true;
  // Before a sign, Markdown drops a backslash. Windows reads it as a slash.
  const readings = [plain.replace(/\\(?=[!-/:-@[-`{-~])/g, ''), plain.replaceAll('\\', '/')];
  return readings.some((path) => isOutside(decoded(path).replace(/^path:/i, ''), place));
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path.replace(/%2e/gi, '.').replace(/%2f/gi, '/');
  }
}

function isOutside(path: string, { page, has, site }: Place): boolean {
  const file = path.replace(/[?#][^/]*$/, '');
  const fromTop = file.startsWith('/');
  if (!fromTop && !file.split('/').some((part) => part.trim() === '..')) return false;
  const own = posix.join(posix.dirname(page), file);
  if (site && !fromTop) return own === '..' || own.startsWith('../');
  // Where the top is depends on the settings: the folder of the documentation, or the whole project.
  const above = page.split('/').map((_, index, parts) => parts.slice(0, index).join('/') || '.');
  const tops = site ? above.flatMap((top) => [top, `${top}/public`, `${top}/static`]) : above;
  const names = site && !path.includes('?') ? pagesAt(file) : [file];
  const places = fromTop ? tops.flatMap((top) => names.map((name) => posix.join(top, name))) : [own];
  return !places.some((name) => variants(name.replace(/(?<=.)\/$/, '')).some(has));
}

/** An address like /guide/start stands for the page guide/start.md. */
function pagesAt(address: string): string[] {
  const start = address.replace(/\.html$/, '');
  return /\.\w+$/.test(start) ? [address] : [address, `${start}.md`, `${start}.mdx`];
}

/** Sphinx takes the best of several formats when the name of an image ends with a star. */
const variants = (name: string): string[] =>
  name.endsWith('.*')
    ? ['svg', 'png', 'gif', 'jpg', 'jpeg', 'webp', 'pdf'].map((type) => name.slice(0, -1) + type)
    : [name];
