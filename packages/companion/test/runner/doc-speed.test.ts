import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leavesProject } from '../../src/sandbox/doc-files.ts';
import { isForeign } from '../../src/sandbox/doc-objects.ts';
import { DOC_TOOLS } from '../../src/sandbox/doc-tools.ts';
import { siteFiles } from '../../src/sandbox/site-docs.ts';

/** Whoever writes a page chooses what the readers of documentation have to work through. */

const SPHINX = { settings: 'docs/conf.py', page: 'docs/a.rst', text: '' };
const MYST = {
  settings: 'docs/conf.py',
  page: 'docs/a.md',
  text: 'substitution, myst_fence_as_directive = ["a"]',
};
const MKDOCS = { settings: 'mkdocs.yml', page: 'docs/a.md' };
const MACROS = { ...MKDOCS, text: 'plugins:\n  - macros\n' };
const EXEC = { ...MKDOCS, text: 'plugins:\n  - markdown-exec\n' };
const SNIPPETS = { ...MKDOCS, text: 'plugins:\n  - include-markdown\n' };
const JULIA = { settings: 'docs/make.jl', text: 'using Documenter\n', page: 'docs/src/a.md' };

type Project = typeof SPHINX;

/** Everything that is done with a page, by every tool that reads it. */
function readAll({ settings, text, page }: Project, content: string): void {
  for (const tool of DOC_TOOLS.filter((item) => item.settings.test(settings))) {
    const reader = tool.reader(text);
    if (!reader?.pages.test(page)) continue;
    reader.read(content);
    for (const name of reader.files?.(content) ?? []) leavesProject(name, { page, has: () => false });
    for (const item of reader.objects?.(content) ?? []) isForeign(item, new Set());
  }
}

function checkSpeed(units: readonly string[], what: string, work: (page: string) => void, start = ''): void {
  for (const unit of units) {
    const page = start + unit.repeat(Math.floor(300_000 / unit.length));
    // Processor time, because a clock also counts what other programs do on this computer.
    const started = process.cpuUsage();
    work(page);
    const { user, system } = process.cpuUsage(started);
    const took = (user + system) / 1000;
    assert.ok(took < 2000, `${JSON.stringify(start + unit)} in ${what}: ${Math.round(took)} ms`);
  }
}

const UNITS = [
  '.. ',
  '.. |',
  '.. a:',
  '..  ',
  '{',
  '{ ',
  '`{a',
  '`{a} ',
  '{{',
  '{% ',
  '```{',
  '``` ',
  '> ',
  '- ',
  '[^',
  '[^a]:',
  ']:',
  '](',
  '](<',
  '](a(',
  ':download:`',
  '`',
  '<path:',
  '.. a::',
  '{{<',
  '{%',
  '-8<-',
  '{!',
  '```{a}\n',
  '.. a::\n',
  '.. a::\n b\n',
  '| .. image::\n',
  '```{a}\n:b: c\n',
  '```{a}\n---\n',
  '.. image::\n\n',
  '../',
  ':::',
  '}}{{',
  ' ',
];

test('no page of the allowed size takes long to read for any of these tools', () => {
  for (const tool of [SPHINX, MYST, MACROS, EXEC, SNIPPETS, JULIA])
    checkSpeed(UNITS, tool.settings, (page) => readAll(tool, page));
});

test('neither do pages with many directives, headers or pictures in HTML', () => {
  const directives = ['.. a:: ', '.. note:: ', '.. autosummary::\n a.b\n', '.. autodata:: a.b\n'];
  checkSpeed(directives, 'Sphinx', (page) => readAll(SPHINX, page));
  const html = ['src=', 'src="', '<use ', '<use href', 'srcset=a,'];
  const blocks = ['---\n', '---\na: 1\n', '---\na: ../\n', '```{autosummary}\na.b\n', '```a\n'];
  checkSpeed([...html, ...blocks], 'MyST', (page) => readAll(MYST, page));
  const yaml = ['"\\', '"', 'a: ', '- ', '&a ', '{a: ', '[', "'", 'a.', 'myst: {', ' - a:\n', 'a:\n'];
  for (const start of ['---\n', '---\nmyst:\n'])
    checkSpeed(yaml, 'MyST', (page) => readAll(MYST, page), start);
  const comments = ['<!--', '<!--@include:', '<!--@include: a{', '<!--@include: a-->', '<img src="/a">'];
  checkSpeed([...comments, ...html], 'VitePress', (page) => siteFiles(page, true));
});
