import {
  BLOCK,
  type Directive,
  directivesIn,
  linesOf,
  MOST_DIRECTIVES,
  markdownFiles,
  mkdocsFiles,
  sphinxFiles,
  width,
  withoutTabs,
} from './doc-files.ts';
import { readHeader } from './doc-header.ts';
import { markdownObjects, type ShownObject, sphinxObjects } from './doc-objects.ts';

/**
 * Documentation tools that run code only where a page asks for it with a mark of their own: a directive, a sample with
 * a special name, or an expression in a template. The reader of each tool returns every line that it could run.
 */

export interface PageTool {
  /** For messages: the settings file or the package by which the tool was recognised. */
  name: string;
  pages: RegExp;
  read: (text: string) => string[];
  /** The names of all files that a page takes in. Missing when the tool never does that. */
  files?: (text: string) => string[];
  /** Objects of Python that a page shows. Missing when the tool never does that. */
  objects?: (text: string) => ShownObject[];
  /** Set for a website made with MDX or Vue. */
  site?: boolean;
}

interface DocTool {
  name: string;
  /** Path of the settings by which the tool is recognised. */
  settings: RegExp;
  /** Null when these settings belong to something else. */
  reader: (settings: string) => Omit<PageTool, 'name'> | null;
}

export const MARKDOWN = /\.(?:md|markdown)$/i;

/**
 * Directives that only shape text, or show objects that the project already has. Extensions can add any other name, and
 * what an unknown one does cannot be known here, so it counts as code.
 */
const HARMLESS = new Set(
  `admonition attention caution danger error hint important note tip warning seealso todo versionadded versionchanged
  versionremoved deprecated rubric centered hlist toctree tableofcontents contents sectnum section-numbering topic
  sidebar epigraph highlights pull-quote compound container class rst-class line-block parsed-literal code code-block
  sourcecode highlight literalinclude include image figure thumbnail table csv-table list-table math glossary index
  productionlist replace unicode date meta tabularcolumns only default-role role title header footer target-notes
  option program envvar confval describe object module currentmodule function method classmethod staticmethod attribute
  property data exception decorator decoratormethod type macro member var struct union enum enumerator concept namespace
  autoclass autofunction automethod autoattribute autoproperty autodata autodecorator autoexception automodule
  autosummary tab-set tab-set-code tab-item tabs tab group-tab code-tab grid grid-item grid-item-card card card-carousel
  dropdown button-link button-ref margin figure-md mermaid`.split(/\s+/),
);
/** Those of a programming language, such as `py:function`. */
const DOMAIN = /^(?:py|c|cpp|js|rst|std):[a-z-]+$/;
/** A new role takes over what this one does. Others can publish a file, or put HTML into the page as it is. */
const HARMLESS_ROLE =
  /^[^()]*(?:\(\s*(?:code|emphasis|strong|literal|math|sub(?:script)?|sup(?:erscript)?|t|title(?:-reference)?|abbr|command|file|guilabel|kbd|samp)\s*\)\s*)?$/i;
const isHarmless = (name: string, argument: string): boolean => {
  const plain = name.toLowerCase();
  if (/^(?:default-)?role$/.test(plain) && (!HARMLESS_ROLE.test(argument) || /download/i.test(argument)))
    return false;
  return HARMLESS.has(plain) || DOMAIN.test(plain);
};

/** reStructuredText: a directive reaches until the first line that is not indented more than its two dots. */
function sphinxLines(text: string): string[] {
  const found: string[] = [];
  let block: number | null = null;
  for (const line of linesOf(text).map(withoutTabs)) {
    if (block !== null && line.trim() !== '' && width(line) <= block) block = null;
    if (block !== null) {
      if (line.trim() !== '') found.push(line);
      continue;
    }
    const directives = directivesIn(line);
    if (
      directives.length <= MOST_DIRECTIVES &&
      directives.every(({ name, argument }) => isHarmless(name, argument))
    )
      continue;
    found.push(line);
    // Inside a list, a table or another directive its end is hard to tell, so everything after it counts.
    const [{ before, column }] = directives as [Directive];
    block = directives.length === 1 && before.trim() === '' ? column : -1;
  }
  return found;
}

/**
 * Samples that begin with a line for which `runs` is true, until a line with nothing but the mark that they began with.
 * Samples inside samples are not told apart, because every tool does that in its own way.
 */
function samples(text: string, runs: (info: string) => boolean): string[] {
  const found: string[] = [];
  let mark: string | null = null;
  for (const line of linesOf(text)) {
    if (mark !== null) {
      found.push(line);
      const end = line.replace(/^[\s>]+/, '').trimEnd();
      if (end.length >= mark.length && end === mark[0]!.repeat(end.length)) mark = null;
      continue;
    }
    const [, open, info = ''] = BLOCK.exec(line) ?? [];
    if (open === undefined || !runs(info)) continue;
    found.push(line);
    mark = open;
  }
  return found;
}

/** Markdown for Sphinx, Jupyter Book and Quarto: ```` ```{name} ```` runs a directive or a cell. */
function runsInMyst(info: string, named: ReadonlySet<string>): boolean {
  if (/^\s*eval_rst\b/.test(info)) return true;
  const [, plain = ''] = /^\s*(\S+)/.exec(info) ?? [];
  if (named.has(plain)) return !isHarmless(plain, '');
  const [whole = '', name] = /^\s*\{\s*([^}\s]*)/.exec(info) ?? [];
  // Braces can also hold only attributes, as in {.python}, {#name} or {width=80%}.
  return name !== undefined && !/^[.#]|^[^=]+=/.test(name) && !isHarmless(name, info.slice(whole.length));
}
/** An expression inside a sentence: {eval}`x` or `{python} x`. In Quarto, {{< env X >}} shows a setting of the computer. */
const INLINE = /\{\s*(?:eval|exec|jupyter-execute)[\w:-]*\s*\}`|`\{\s*\w+\s*\}[ \t]+[^`\s]|\{\{<\s*env\b/i;

/** Samples that a project lets run without braces, as in `myst_fence_as_directive = ["plot"]`. */
function namedSamples(settings: string): ReadonlySet<string> {
  const [, list = ''] = /fence_as_directive\s*=([^\])}]*)/.exec(settings) ?? [];
  return new Set([...list.matchAll(/["']([^"'\s]+)["']/g)].map(([, name]) => name!));
}

function mystReader(settings: string, templates: boolean): ReturnType<DocTool['reader']> {
  const named = namedSamples(settings);
  const read = (text: string): string[] => {
    const { rewrites, runs } = readHeader(text);
    // With other marks for expressions, any line can hold one.
    if (rewrites || settings.includes('sub_delimiters')) return linesOf(text);
    return [
      ...runs,
      ...samples(text, (info) => runsInMyst(info, named)),
      ...linesOf(text).filter((line) => INLINE.test(line)),
      ...(templates ? expressions(text) : []),
    ];
  };
  const files = (text: string): string[] => {
    const names = markdownFiles(text);
    const known = new Set(names);
    return [...names, ...readHeader(text).files.filter((name) => !known.has(name))];
  };
  return { pages: MARKDOWN, read, files, objects: markdownObjects };
}

/** Templates: from `{{` or `{%` to the end of the expression, also inside samples. */
function expressions(text: string): string[] {
  const found: string[] = [];
  let open = false;
  for (const line of linesOf(text)) {
    const marks = [...line.matchAll(/\{\{|\{%|\}\}|%\}/g)];
    if (open || marks.some(([mark]) => mark.startsWith('{'))) found.push(line);
    const last = marks.at(-1)?.[0];
    if (last !== undefined) open = last.startsWith('{');
  }
  return found;
}

const DOCUMENTER = /^\s*(?:@(?!raw\b|docs\b)|jldoctest\b)/;
/** A list of names. Anything more is an expression that Documenter evaluates to find the name. */
const PLAIN_NAME = /^[\w.!]*$/;

const documenterLines = (text: string): string[] => [
  ...samples(text, (info) => DOCUMENTER.test(info)),
  ...samples(text, (info) => /^\s*@docs\b/.test(info)).filter(
    (line) => !/[`~]{3}/.test(line) && !PLAIN_NAME.test(line.trim()),
  ),
];

const INCLUDES = /snippets|include/;
const TEMPLATES = /\b(?:macros|markdownextradata|table-reader|jinja\w*|mkdocs-jinja\w*)\b/;

/** What can run depends on the plugins. Settings that are continued in another file could name any of them. */
function mkdocsReader(settings: string): ReturnType<DocTool['reader']> {
  const unknown = /^[ \t]*INHERIT\s*:/m.test(settings);
  const templates = unknown || TEMPLATES.test(settings);
  const exec = unknown || /exec/.test(settings);
  const includes = unknown || INCLUDES.test(settings);
  const files = includes ? { files: mkdocsFiles } : {};
  // A project can choose other marks for its expressions, and then any line can hold one.
  if (/\bj2_\w+/.test(settings)) return { pages: MARKDOWN, read: linesOf, ...files };
  return {
    pages: MARKDOWN,
    ...files,
    read: (text) => [
      ...(templates ? expressions(text) : []),
      ...(exec ? samples(text, (info) => /\bexec\b/i.test(info)) : []),
    ],
  };
}

export const DOC_TOOLS: readonly DocTool[] = [
  {
    name: 'Sphinx',
    settings: /(?:^|\/)conf\.py$/,
    reader: () => ({
      pages: /\.(?:rst|txt)$/i,
      read: sphinxLines,
      files: sphinxFiles,
      objects: sphinxObjects,
    }),
  },
  {
    name: 'Sphinx with Markdown',
    settings: /(?:^|\/)conf\.py$/,
    reader: (settings) => mystReader(settings, settings.includes('substitution')),
  },
  {
    name: 'Jupyter Book',
    settings: /(?:^|\/)_toc\.ya?ml$/,
    // Templates are switched on there from the start.
    reader: (settings) => mystReader(settings, true),
  },
  {
    name: 'MyST or Quarto',
    settings: /(?:^|\/)(?:myst|_quarto)\.ya?ml$/,
    reader: (settings) => mystReader(settings, false),
  },
  {
    name: 'MkDocs',
    settings: /(?:^|\/)mkdocs[^/]*\.ya?ml$/,
    reader: mkdocsReader,
  },
  {
    name: 'Documenter.jl',
    settings: /(?:^|\/)make\.jl$/,
    reader: (settings) =>
      settings.includes('Documenter') ? { pages: MARKDOWN, read: documenterLines } : null,
  },
];
