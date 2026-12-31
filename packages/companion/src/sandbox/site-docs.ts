import { posix } from 'node:path';
import type { Changeset } from '@invitedhands/protocol';
import { asText } from '../workspace/files.ts';
import type { Tree } from '../workspace/tree.ts';
import { fromTop, htmlFiles, leavesProject, markdownFiles, type Place } from './doc-files.ts';
import { docSettings } from './doc-header.ts';
import { isForeign, modulesIn } from './doc-objects.ts';
import { DOC_TOOLS, MARKDOWN, type PageTool } from './doc-tools.ts';

/**
 * Some documentation tools run code that stands in ordinary pages while they build a site. In a project with such a
 * tool, a change to the documentation is a change to code as soon as it adds text that the tool would run. Where the
 * two cannot be told apart for certain, the text counts as code.
 *
 * This file knows the tools for which everything outside code samples can be code: MDX and Vue. For the others see
 * `doc-tools.ts`. No list of tools is complete, so reviewers are asked to look as well.
 */

const MDX_SETTINGS = /^(?:docusaurus|rspress|vocs)\.config\.[cm]?[jt]s$|^mint\.json$/;
const MDX_PACKAGE =
  /^(?:@docusaurus\/|@mdx-js\/|@next\/mdx$|@rspress\/|rspress$|vocs$|nextra|fumadocs|gatsby-plugin-mdx$|remark-mdx$|next-mdx-remote)/;
const VUE_SETTINGS = /(?:^|\/)\.(?:vitepress|vuepress)\//;
const VUE_PACKAGE = /^(?:vitepress$|vuepress$|@vuepress\/)/;

interface SiteTool {
  name: string;
  /** Builds pages with Vue, which reads a few things differently from MDX. */
  vue: boolean;
}

function siteTool(path: string, text: () => string): SiteTool | null {
  const file = posix.basename(path);
  if (VUE_SETTINGS.test(path)) return { name: path, vue: true };
  if (MDX_SETTINGS.test(file)) return { name: path, vue: false };
  if (file !== 'package.json') return null;
  let found: SiteTool | null = null;
  for (const [, name] of text().matchAll(/"([^"\\]{1,214})"\s*:/g)) {
    if (VUE_PACKAGE.test(name!)) return { name: name!, vue: true };
    if (MDX_PACKAGE.test(name!)) found ??= { name: name!, vue: false };
  }
  return found;
}

/** Settings are small. Whatever is larger is not read, and then it is no settings file either. */
const SETTINGS_LIMIT = 1024 * 1024;

/** The tools that a project uses. Of those that read a page like MDX or Vue, one is enough, and Vue is stricter. */
async function pageTools(tree: Tree): Promise<PageTool[]> {
  const tools = new Map<string, PageTool>();
  let site: SiteTool | null = null;
  for (const [path, { size }] of (await tree.walk()).files) {
    const content = size > SETTINGS_LIMIT ? null : await settingsText(tree, path);
    const next = siteTool(path, () => content ?? '');
    if (next && (!site || (next.vue && !site.vue))) site = next;
    for (const tool of DOC_TOOLS) {
      const reader = tool.settings.test(path) ? tool.reader(content ?? '') : null;
      if (!reader) continue;
      const own = reader.read;
      const read = reader.pages === MARKDOWN ? (text: string) => [...own(text), ...scriptsIn(text)] : own;
      tools.set(`${tool.name} ${path}`, { name: path, ...reader, read });
    }
  }
  const { name = '', vue = false } = site ?? {};
  const read = (text: string): string[] => [
    ...runnableLines(text, vue),
    ...(vue ? scriptsInHeader(text) : []),
  ];
  const files = (text: string): string[] => siteFiles(text, vue);
  const pages = { name, pages: MARKDOWN, read, files, site: true };
  return [...(site ? [pages] : []), ...tools.values()];
}

const isSettings = (path: string): boolean =>
  posix.basename(path) === 'package.json' || DOC_TOOLS.some(({ settings }) => settings.test(path));
const settingsText = async (tree: Tree, path: string): Promise<string | null> =>
  isSettings(path) ? asText(await tree.read(path)) : null;

/** Tags without expressions or scripts, comments and addresses. Everything else that begins with `<` can hold code. */
const PLAIN_TAG =
  /<\/?(?!(?:script|style|pre|textarea)\b)[a-z][\w.-]*(?:\s+(?!v-|on[a-z])[a-z][\w-]*(?:=(?:"[^"`{}<>]*"|'[^'`{}<>]*'))?)*\s*\/?>|<!--(?!\s*@)[^`{}<>]*-->|<(?:https?:\/\/|mailto:)[^\s<>`{}]*>/gi;
const PLAIN_LINK = /\]\([^()\s`"'<>]*\)/g;
const LIVE_SAMPLE = /\blive\b|-vue\b|mdx-code-block/;

/** Whether a mark that follows this text would belong to a tag, a link, a note or an address. */
function isOpen(before: string): boolean {
  const unclosed = (mark: string): boolean => {
    const at = before.lastIndexOf(mark);
    return at >= 0 && !before.includes(']', at + mark.length);
  };
  const word = before.slice(Math.max(before.lastIndexOf(' '), before.lastIndexOf('\t')) + 1);
  return (
    before.includes('<') ||
    before.includes('](') ||
    unclosed('][') ||
    unclosed('[^') ||
    /:\/\/|www\./i.test(word)
  );
}

/** The line without its inline code. Null when it is not certain where that code begins and ends. */
function withoutInlineCode(line: string): string | null {
  const runs = [...line.matchAll(/`+/g)];
  if (runs.length === 0) return line;
  if (line.includes('\\`')) return null;
  let rest = '';
  let from = 0;
  for (let index = 0; index < runs.length; index++) {
    const open = runs[index]!;
    let close = index + 1;
    while (close < runs.length && runs[close]![0].length !== open[0].length) close++;
    if (close === runs.length) return null;
    const before = line.slice(from, open.index).replace(PLAIN_TAG, ' ').replace(PLAIN_LINK, ' ');
    if (isOpen(before)) return null;
    from = runs[close]!.index + open[0].length;
    // In a table, a bar ends the cell and the code with it.
    if (/(?<!\\)\|/.test(line.slice(open.index, from))) return null;
    rest += `${before} `;
    index = close;
  }
  return rest + line.slice(from);
}

interface Fence {
  mark: string;
  quotes: number;
  column: number;
  live: boolean;
}

const FENCE = /^((?:[ \t]*>)*)((?:[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*[ \t]*)(`{3,}|~{3,})(.*)$/;

/** What is left of a line inside this many quotation marks, or null when it has fewer. */
function insideQuotes(line: string, quotes: number): string | null {
  let rest = line;
  for (let count = 0; count < quotes; count++) {
    const mark = /^[ \t]*> ?/.exec(rest);
    if (!mark) return null;
    rest = rest.slice(mark[0].length);
  }
  return rest;
}

/** Reads one file from top to bottom and collects every line that a documentation tool could run. */
class PageReader {
  readonly found: string[] = [];
  /** Everything outside of samples. */
  readonly plain: string[] = [];
  readonly #vue: boolean;
  #fence: Fence | null = null;
  /** Set when it is no longer certain where samples begin and end. From then on none of them is trusted. */
  #unsure = false;
  #paragraph: string[] = [];
  /** Inside a block of raw HTML, in which marks for code mean nothing. */
  #html = false;
  #open = { braces: 0, tag: false, module: false };

  constructor(vue: boolean) {
    this.#vue = vue;
  }

  read(text: string): string[] {
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    // Settings at the top of a page are data, unless they say that they are written in a programming language.
    if (/^---[ \t]*[^\s-]/.test(lines[0]!)) this.found.push(lines[0]!);
    const end = /^---[ \t]*$/.test(lines[0]!)
      ? lines.findIndex((line, at) => at > 0 && line.startsWith('---'))
      : 0;
    // Most tools end the settings at the first line that begins like this. What follows on that line is the page.
    const rest = end > 0 ? lines[end]!.slice(3) : '';
    if (rest.trim() !== '') this.#line(rest);
    for (const line of lines.slice(end > 0 ? end + 1 : 0)) this.#line(line);
    this.#endParagraph();
    return this.found;
  }

  #line(line: string): void {
    if (this.#fence && this.#inFence(line, this.#fence)) return;
    if (this.#isOpen()) this.#continue(line);
    else if (line.trim() === '') {
      this.#endParagraph();
      this.#html = false;
    } else if (/^[ \t]*(?:import|export)\b/.test(line)) {
      this.#endParagraph();
      this.#open.module = true;
      this.#continue(line);
    } else this.#text(line);
  }

  #text(line: string): void {
    if (/^\s*\$\$/.test(line)) this.#unsure = true;
    if (/^[ \t>*+\-\d.)]*(?:`{3}|~{3})/.test(line) && !this.#html) {
      this.#endParagraph();
      // The text before the sample can have opened something that goes on here.
      if (this.#isOpen()) {
        this.#continue(line);
        return;
      }
      if (this.#startFence(line)) return;
    }
    if (this.#vue && /^[ \t]*<(?!!--)/.test(line)) {
      this.#endParagraph();
      this.#html = true;
    }
    this.#paragraph.push(line);
    if (this.#html) this.#endParagraph();
  }

  #startFence(line: string): boolean {
    const [, quoted = '', indent = '', mark = '', info = ''] = FENCE.exec(line) ?? [];
    if (mark === '' || (mark.startsWith('`') && info.includes('`'))) {
      this.#unsure ||= mark === '';
      return false;
    }
    const quotes = quoted.split('>').length - 1;
    const column = quotes > 0 && indent.startsWith(' ') ? indent.length - 1 : indent.length;
    // Vue pages follow the older rule that four spaces make a sample by themselves.
    if (this.#vue && column >= 4) this.#unsure = true;
    if (this.#unsure) return false;
    const live = LIVE_SAMPLE.test(info);
    if (live) this.found.push(line);
    this.#fence = { mark, quotes, column, live };
    return true;
  }

  /** False when the sample ended without its closing mark, because the list or quotation around it ended. */
  #inFence(line: string, fence: Fence): boolean {
    const { mark, quotes, column } = fence;
    const rest = insideQuotes(line, quotes);
    const indent = rest === null ? 0 : rest.length - rest.trimStart().length;
    if (rest === null || (rest.trim() !== '' && indent < column)) {
      this.#fence = null;
      this.#unsure = true;
      return false;
    }
    const closing = rest.trim();
    if (closing.length >= mark.length && closing === mark[0]!.repeat(closing.length)) {
      if (indent >= column + 4) this.#unsure = true;
      this.#fence = null;
    } else {
      // Docusaurus unpacks such a block wherever it stands, also inside another sample.
      fence.live ||= line.includes('mdx-code-block');
      if (fence.live) this.found.push(line);
    }
    return true;
  }

  #isOpen(): boolean {
    const { braces, tag, module } = this.#open;
    return braces > 0 || tag || module;
  }

  /** A line inside an expression, a tag or a module block. All of it is code. */
  #continue(line: string): void {
    const open = this.#open;
    if (line.trim() === '') {
      open.module = false;
      return;
    }
    this.found.push(line);
    this.plain.push(line);
    this.#count(line);
    if (line.includes('>')) open.tag = false;
  }

  #count(text: string): void {
    for (const [brace] of text.matchAll(/[{}]/g))
      this.#open.braces = Math.max(0, this.#open.braces + (brace === '{' ? 1 : -1));
  }

  #endParagraph(): void {
    const lines = this.#paragraph;
    this.#paragraph = [];
    // Two of them can enclose a formula, and marks for code mean nothing inside one.
    const formula = lines.join('\n').split('$').length > 2;
    const read = this.#html || this.#unsure || formula ? [] : lines.map(withoutInlineCode);
    // One mark without a partner can move the borders of all inline code after it.
    const certain = read.length > 0 && read.every((line) => line !== null);
    for (const [index, line] of lines.entries()) {
      if (this.#isOpen()) this.#continue(line);
      else this.#judge(line, certain ? read[index]! : line);
    }
  }

  #judge(line: string, outside: string): void {
    this.plain.push(outside);
    const escapes = this.#vue ? /\\[\\<>]/g : /\\[\\<>{}]/g;
    const text = outside
      .replace(/^(\s*#.*)\s\{#[\w-]+\}\s*$/, '$1')
      .replace(PLAIN_TAG, ' ')
      .replace(escapes, ' ');
    const tag = /<[a-z/!?<>@_$]/i.test(text);
    if (
      tag ||
      /[{}]|mdx-code-block/.test(text) ||
      (this.#vue && /&(?:#0*123|#x0*7b|lbrace|lcub)\b/i.test(text))
    )
      this.found.push(line);
    this.#count(text);
    this.#open.tag = tag && text.lastIndexOf('>') < text.lastIndexOf('<');
  }
}

export const runnableLines = (text: string, vue = false): string[] => new PageReader(vue).read(text);

/**
 * What a page brings along for the browsers of its readers, for tools that take HTML in Markdown as it is. Of the
 * attributes, only the names of events begin like this and are this long.
 */
const SCRIPT = /<script\b|(?:^|[\s"'/])on(?:[a-z]{4,}|end|cut)\s*=/i;

export function scriptsIn(text: string): string[] {
  const reader = new PageReader(false);
  reader.read(text);
  return reader.plain.filter((line) => SCRIPT.test(line));
}

/** VitePress and VuePress: tags for the top of the finished page, and texts of a start page, which can hold HTML. */
export function scriptsInHeader(text: string): string[] {
  return docSettings(text)
    .filter(([name, value]) => {
      const tag = name === '' ? /\bhead\b|\\/.test(value) : name === 'head' && value !== 'meta';
      return tag || name === 'head.http-equiv' || /<[a-z/!?]/i.test(value.replace(PLAIN_TAG, ' '));
    })
    .map(([name, value]) => `${name}: ${value}`);
}

/** VitePress and VuePress put these files in before they read anything else, so a sample is no protection. */
const INCLUDED = /<!--\s*@include:([\s\S]*?)-->/g;

export function siteFiles(text: string, vue: boolean): string[] {
  const reader = new PageReader(vue);
  reader.read(text);
  // Up to the last end of a comment. Without one, each beginning would be read to the end of the page.
  const comments = text.slice(0, text.lastIndexOf('-->') + 3);
  const included = [...comments.matchAll(INCLUDED)].map(([, name]) =>
    name!
      .trim()
      .replace(/\{[^{}]*\}$/, '')
      .replace(/^@(?=\/)/, ''),
  );
  return [
    ...markdownFiles(text),
    ...htmlFiles(reader.plain.join('\n')).filter(fromTop),
    ...(vue ? included : []),
  ];
}

export interface SiteCode {
  path: string;
  /** What is wrong with it, as the rest of a sentence that begins with the path. */
  problem: string;
}

/**
 * What a change adds to the documentation that the project's own tool would run while it builds the site, and files
 * from outside the project that the site would show.
 */
export async function findSiteCode(before: Tree, after: Tree, changeset: Changeset): Promise<SiteCode[]> {
  const changed = changeset.files.filter(({ path, op }) => op !== 'delete' && ANY_PAGE.test(path));
  if (changed.length === 0) return [];
  const all = [...(await pageTools(before)), ...(await pageTools(after))];
  const tools = new Map(all.map((tool) => [`${tool.name} ${tool.pages}`, tool]));
  const place = await everythingIn(after);
  const found: SiteCode[] = [];
  for (const { path, op } of changed) {
    const old = op === 'add' ? '' : (asText(await before.read(path)) ?? '');
    const now = asText(await after.read(path)) ?? '';
    for (const tool of tools.values()) {
      const problem = tool.pages.test(path)
        ? newProblem(tool, old, now, { ...place, page: path, site: tool.site ?? false })
        : null;
      if (problem === null) continue;
      found.push({ path, problem });
      break;
    }
  }
  return found;
}

interface Surroundings extends Place {
  /** Names under which Python finds something of the project. */
  modules: ReadonlySet<string>;
}

function newProblem(tool: PageTool, old: string, now: string, place: Surroundings): string | null {
  const quoted = (text: string): string => JSON.stringify(text.slice(0, 80).toWellFormed());
  const code = firstNew(tool.read(old), tool.read(now));
  if (code !== undefined)
    return `adds text outside a code sample that the documentation tool (${tool.name}) can run: ${quoted(code)}`;
  const outside = (text: string): string[] =>
    (tool.files?.(text) ?? []).filter((name) => leavesProject(name, place));
  const file = firstNew(outside(old), outside(now));
  if (file !== undefined)
    return `takes in a file that is not in the project, and the documentation tool (${tool.name}) could publish it: ${quoted(file)}`;
  const foreign = (text: string): string[] =>
    (tool.objects?.(text) ?? []).filter((item) => isForeign(item, place.modules)).map(({ name }) => name);
  const object = firstNew(foreign(old), foreign(now));
  if (object === undefined) return null;
  return `shows something of Python that is not of the project, and the documentation tool (${tool.name}) could publish its value: ${quoted(object)}`;
}

/** Paths of all files of a project and of their folders, and its modules. */
async function everythingIn(tree: Tree): Promise<Pick<Surroundings, 'has' | 'modules'>> {
  const { files } = await tree.walk();
  const paths = new Set(['.']);
  for (const file of files.keys())
    for (let path = file; path !== '.' && !paths.has(path); path = posix.dirname(path)) paths.add(path);
  return { has: (path) => paths.has(path), modules: modulesIn(files.keys()) };
}

const ANY_PAGE = /\.(?:md|markdown|rst|txt)$/i;

/** The first line that appears more often than before. */
function firstNew(before: string[], after: string[]): string | undefined {
  const known = new Map<string, number>();
  for (const line of before) known.set(line.trim(), (known.get(line.trim()) ?? 0) + 1);
  for (const line of after.map((item) => item.trim())) {
    const left = known.get(line) ?? 0;
    if (left <= 0) return line;
    known.set(line, left - 1);
  }
  return undefined;
}
