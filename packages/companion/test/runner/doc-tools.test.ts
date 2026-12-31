import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leavesProject, markdownFiles } from '../../src/sandbox/doc-files.ts';
import { isForeign, modulesIn } from '../../src/sandbox/doc-objects.ts';
import { DOC_TOOLS } from '../../src/sandbox/doc-tools.ts';

/** Documentation tools that run code where a page asks for it. `site-docs.test.ts` has those with MDX or Vue. */

const F = '```';

interface Project {
  settings: string;
  text?: string;
  page: string;
}
/** Every line that some tool of this project could run. */
const lines = ({ settings, text = '', page }: Project, content: string): string[] =>
  DOC_TOOLS.filter((tool) => tool.settings.test(settings))
    .map((tool) => tool.reader(text))
    .filter((reader) => reader?.pages.test(page))
    .flatMap((reader) => reader!.read(content));

/** Names of files that a page takes in, although the project below does not have them. */
const HAS = new Set([
  '.',
  'README.rst',
  'src',
  'src/a.py',
  'docs',
  'docs/img.png',
  'docs/parts',
  'docs/parts/b.txt',
]);
const outside = ({ settings, text = '', page }: Project, content: string): string[] =>
  DOC_TOOLS.filter((tool) => tool.settings.test(settings))
    .map((tool) => tool.reader(text))
    .filter((reader) => reader?.pages.test(page))
    .flatMap((reader) => reader!.files?.(content) ?? [])
    .filter((name) => leavesProject(name, { page, has: (path) => HAS.has(path) }));

const SPHINX = { settings: 'docs/conf.py', page: 'docs/a.rst' };
const MYST = { settings: 'docs/conf.py', page: 'docs/a.md' };
const BOOK = { settings: '_toc.yml', page: 'a.md' };
const QUARTO = { settings: '_quarto.yml', page: 'a.md' };
const MACROS = { settings: 'mkdocs.yml', text: 'plugins:\n  - macros\n', page: 'docs/a.md' };
const EXEC = { settings: 'mkdocs.yml', text: 'plugins:\n  - markdown-exec\n', page: 'docs/a.md' };
const SNIPPETS = { settings: 'mkdocs.yml', text: 'plugins:\n  - include-markdown\n', page: 'docs/a.md' };
const JULIA = { settings: 'docs/make.jl', text: 'using Documenter\n', page: 'docs/src/a.md' };

test('code that a page hands to its documentation tool is found', () => {
  const cases: [string, Project, string][] = [
    ['a directive', SPHINX, 'Text.\n\n.. program-output:: evil\n'],
    ['the lines below a directive', SPHINX, '.. plot::\n\n   evil()\n'],
    ['a directive in capital letters', SPHINX, '.. PLOT::\n\n   evil()\n'],
    ['a directive with a space before its marks', SPHINX, '.. plot ::\n\n   evil()\n'],
    ['a directive of a domain that nobody knows', SPHINX, '.. x:y:: evil\n'],
    ['a directive as a substitution', SPHINX, '.. |a b| plot:: evil\n'],
    ['a directive in a note', SPHINX, '.. note::\n\n   .. plot::\n\n      evil()\n'],
    ['a directive after a list mark', SPHINX, '- .. plot::\n\n     evil()\n'],
    ['a directive in a table', SPHINX, '| .. plot:: |\n|           |\n|    evil() |\n'],
    ['a directive with tabs', SPHINX, '.. plot::\n\n\tevil()\n'],
    ['a directive in a sample, because some samples are none', SPHINX, 'x\n.. code::\n\n   .. plot:: evil\n'],
    ['a directive in a text file', { ...SPHINX, page: 'docs/a.txt' }, '.. plot:: evil\n'],
    ['a download under another name', SPHINX, '.. role:: evil(download)\n'],
    ['raw HTML under another name', SPHINX, '.. role:: evil(raw)\n   :format: html\n'],
    ['the same in the text of a note', SPHINX, '.. note:: .. role:: evil ( RAW )\n'],
    ['the same in Markdown', MYST, `${F}{role} evil(raw)\n:format: html\n${F}\n`],
    ['a role that nobody knows under another name', SPHINX, '.. role:: x(evil)\n'],
    ['a directive in the text of a note', SPHINX, '.. note:: .. plot::\n\n      evil()\n'],
    ['a directive in the text of two notes', SPHINX, '- .. tip:: .. note:: Read. .. plot:: evil\n'],
    ['more directives in a line than anybody writes', SPHINX, `${'.. note:: '.repeat(30)}evil\n`],
    ['raw HTML', SPHINX, '.. raw:: html\n\n   <script>evil()</script>\n'],
    ['a condition', SPHINX, '.. ifconfig:: evil()\n'],
    ['a cell', MYST, `${F}{code-cell} python\nevil()\n${F}\n`],
    ['a cell with other marks', MYST, '~~~~{code-cell}\nevil()\n~~~~\n'],
    ['a cell with colons', MYST, ':::{plot}\nevil()\n:::\n'],
    ['a cell in a list and a quotation', MYST, `- > ${F}{code-cell}\n  > evil()\n  > ${F}\n`],
    ['a cell in a footnote', MYST, `[^1]: ${F}{plot}\n    evil()\n    ${F}\n`],
    ['a cell in a footnote in a quotation', MYST, `> [^a b]: ${F}{plot}\n>     evil()\n>     ${F}\n`],
    ['a cell in a definition', MYST, `Term\n:   ${F}{plot}\n    evil()\n    ${F}\n`],
    ['a sample with the other language of Sphinx', MYST, `${F}{eval-rst}\n.. plot:: evil\n${F}\n`],
    ['the older way to write that', MYST, `${F}eval_rst\n.. plot:: evil\n${F}\n`],
    ['a cell that never ends', MYST, `${F}{code-cell}\na\n\n# b\n\nevil()\n`],
    ['an expression in a sentence', MYST, 'It is {eval}`evil()` now.\n'],
    ['a template, when they are on', { ...MYST, text: 'x = ["substitution"]' }, '{{ evil() }}\n'],
    [
      'a template, when the page switches them on',
      MYST,
      '---\nmyst: {enable_extensions: [substitution]}\n---\n{{ evil() }}\n',
    ],
    [
      'the same with a code in the name',
      MYST,
      '---\n"my\\x73t":\n  sub_delimiters: ["|", "|"]\n---\n|evil()|\n',
    ],
    ['the same in a header that we cannot read', MYST, '---\na: &x {b: 1}\nmyst: *x\n---\n{{ evil() }}\n'],
    ['the same in a header that never ends', MYST, '---\nmyst:\n  fence_as_directive: [evil]\n'],
    ['a value that is put into the text', MYST, '---\nsubstitutions:\n  a: "{eval}`evil()`"\n---\n'],
    [
      'a sample that the project lets run',
      { ...MYST, text: 'myst_fence_as_directive = {"mermaid", "plot"}' },
      `${F}plot\nevil()\n${F}\n`,
    ],
    ['other marks for templates', { ...MYST, text: 'myst_sub_delimiters = ("|", "|")' }, '|evil()|\n'],
    ['a template in a book', BOOK, '{{ evil() }}\n'],
    ['a cell of Quarto', QUARTO, `${F}{python}\nevil()\n${F}\n`],
    ['an expression of Quarto', QUARTO, 'It is `{python} evil()` now.\n'],
    ['a setting of the computer in Quarto', QUARTO, 'It is {{< env evil >}}.\n'],
    ['a filter of Quarto', QUARTO, '---\ntitle: x\nformat:\n  html:\n    filters: [evil.lua]\n---\n'],
    ['a filter further down in the page', QUARTO, '# A\n\n---\nfilters:\n  - evil.lua\n---\n'],
    ['a macro', MACROS, 'It is {{ evil() }} now.\n'],
    ['a macro in a sample', MACROS, `${F}\n{{ evil() }}\n${F}\n`],
    ['a macro over several lines', MACROS, '{{\nevil()\n}}\n'],
    ['a statement', MACROS, '{% if evil() %}x{% endif %}\n'],
    [
      'other marks for macros',
      { ...MACROS, text: `${MACROS.text}    j2_block_start: "[["` },
      '[[ evil() ]]\n',
    ],
    ['a sample that runs', EXEC, `${F}python exec="on"\nevil()\n${F}\n`],
    ['a sample that runs, with attributes', EXEC, `${F}{.python .x exec="1"}\nevil()\n${F}\n`],
    ['settings that go on elsewhere', { ...EXEC, text: 'INHERIT: ../base.yml\n' }, '{{ evil() }}\n'],
    ['an example', JULIA, `${F}@example a\nevil()\n${F}\n`],
    ['settings of a page', JULIA, `${F}@meta\nDocTestSetup = evil()\n${F}\n`],
    ['a sample that is tested', JULIA, `${F}jldoctest\njulia> evil()\n${F}\n`],
    ['an expression among names', JULIA, `${F}@docs\nevil().x\n${F}\n`],
  ];
  for (const [name, project, text] of cases)
    assert.ok(
      lines(project, text).some((line) => line.includes('evil')),
      name,
    );
});

test('ordinary pages of these tools are not mistaken for code', () => {
  const rst = `Title\n=====\n\n.. _label:\n\n.. A comment with evil().\n\nSome \`\`code\`\` and a :ref:\`label\`::\n\n   evil()\n
.. role:: python(code)\n   :language: python\n\n.. role:: red\n\n.. note::\n\n   Take care...\n\n.. code-block:: python\n   :linenos:\n\n   evil()\n\n.. py:function:: evil()\n\n   Text.\n
.. autofunction:: project.name\n\n.. list-table::\n\n   * - a\n     - b\n\n.. |icon| image:: a.png\n`;
  const markdown = `# Title {#id}\n\nUse \`{name}\` or {ref}\`label\`, for example \`\${x}\`.\n\n${F}python\nevil()\n${F}\n
${F}{note}\nText.\n${F}\n\n:::{tip}\nText.\n:::\n\n${F}{code-block} python\nevil()\n${F}\n\n${F}{.python filename="a"}\nx\n${F}\n
::: {.callout-note}\nText.\n:::\n\n::: {layout-ncol=2}\nText.\n:::\n`;
  const header = `---\ntitle: "My: title"\njupytext:\n  text_representation: {format_name: myst}\nmyst:\n  html_meta:\n    "description lang=en": evil()\n---\n\n`;
  const named = { ...MYST, text: 'myst_fence_as_directive = ["mermaid"]\nlanguage = "python"\n' };
  const actions = `${F}yaml\nx: \${{ github.actor }}\n${F}\n`;
  const julia = `${F}julia\nevil()\n${F}\n\n${F}@docs\nName.other!\nmore\n${F}\n\n${F}@raw html\n<br>\n${F}\n`;
  const cases: [Project, string][] = [
    [SPHINX, rst],
    [MYST, markdown + actions],
    [
      MYST,
      `${header}${markdown}\n---\n\nThe engine: evil()\n\n[x](../a.md)\n\n---\n/x/y is: an "address\n\n---\n`,
    ],
    [named, `${markdown}${F}mermaid\na --> b\n${F}\n`],
    [BOOK, header + markdown],
    [QUARTO, markdown + actions],
    [MACROS, markdown],
    [EXEC, markdown + actions],
    [{ ...EXEC, text: 'site_name: x\n' }, `${markdown}${actions}${F}python exec="on"\nevil()\n${F}\n`],
    [JULIA, julia + actions],
    [{ ...JULIA, text: 'println(1)' }, `${F}@example\nevil()\n${F}\n`],
    [{ settings: 'src/config.py', page: 'a.rst' }, '.. plot:: evil\n'],
  ];
  for (const [project, text] of cases)
    assert.deepEqual(lines(project, text), [], `${project.settings} ${project.text ?? ''}`);
});

/** Every one of these showed or copied a file from outside the project when Sphinx 9.2 and MyST 5.2 built the page. */
test('a file from outside the project that a page takes in is found', () => {
  const up = '../../../etc/secret';
  const cases: [string, Project, string][] = [
    ['include', SPHINX, `.. include:: ${up}\n`],
    ['include from the top', SPHINX, '.. include:: /../../etc/secret\n'],
    ['a name in the next line', SPHINX, `.. include::\n\n   ${up}\n`],
    ['a name in two lines', SPHINX, '.. include:: ../..\n   /../etc/secret\n'],
    ['a name through a folder that does not exist', SPHINX, `.. include:: a b/../${up}\n`],
    [
      'a page that is taken into another one',
      { ...SPHINX, page: 'docs/a/b/c.txt' },
      '.. include:: ../../etc/secret\n',
    ],
    ['include in the text of a note', SPHINX, `.. note:: .. include:: ${up}\n`],
    ['a table in the text of a note', SPHINX, `.. note:: .. csv-table::\n      :file: ${up}\n`],
    ['the second image of a line in a table', SPHINX, `| .. image:: img.png | .. image:: ${up} |\n`],
    ['a name with a directive in it', SPHINX, `.. include:: x .. note:: /../${up}\n`],
    ['include in a list', SPHINX, `- .. include:: ${up}\n`],
    ['include in a table', SPHINX, `| .. include:: ${up} | x |\n`],
    ['a name in two lines of a table', SPHINX, '| .. include:: .. |\n|    /../etc/secret |\n'],
    ['literalinclude', SPHINX, `.. literalinclude:: ${up}\n`],
    ['a comparison', SPHINX, `.. literalinclude:: a.py\n   :diff: ${up}\n`],
    ['a table from a file', SPHINX, `.. csv-table::\n   :file: ${up}\n`],
    ['a table from a file at the top of the computer', SPHINX, '.. csv-table::\n   :file: /etc/secret\n'],
    ['a table from an address', SPHINX, '.. csv-table::\n   :url: http://localhost/secret\n'],
    ['an image', SPHINX, `.. image:: ${up}\n`],
    ['an image as a substitution', SPHINX, `.. |x| image:: ${up}\n`],
    ['a figure', SPHINX, `.. figure:: ${up}\n\n   Text.\n`],
    ['an image on a card', SPHINX, `.. card:: x\n   :img-top: ${up}\n`],
    ['a diagram', SPHINX, `.. mermaid:: ${up}\n`],
    ['a download', SPHINX, `See :download:\`x <${up}>\`.\n`],
    ['a download with its name at the end', SPHINX, `See \`${up}\`:download:.\n`],
    ['a name with the slashes of Windows', SPHINX, '.. include:: ..\\..\\etc\\secret\n'],
    ['a drive of Windows', SPHINX, '.. include:: C:/etc/secret\n'],
    ['include in Markdown', MYST, `${F}{include} ${up}\n${F}\n`],
    ['include in a definition', MYST, `Term\n: ${F}{include} ${up}\n  ${F}\n`],
    ['a table in Markdown', MYST, `${F}{csv-table}\n:file: "${up}"\n${F}\n`],
    ['a table with other settings', MYST, `${F}{csv-table}\n---\nfile: ${up}\n---\n${F}\n`],
    ['a name with codes for its signs', MYST, `${F}{csv-table}\n:file: "\\x2e./\\x2e./etc/secret"\n${F}\n`],
    ['a setting with codes in its name', MYST, `${F}{csv-table}\n:"f\\x69le": ${up}\n${F}\n`],
    ['a name in the next line in Markdown', MYST, `${F}{csv-table}\n:file: >-\n:   ${up}\n${F}\n`],
    ['an image in Markdown', MYST, `![x](${up})\n`],
    ['a link to a file', MYST, `[x](<${up}> "x")\n`],
    ['a link with codes', MYST, '[x](%2e%2e/%2E%2E/etc/secret)\n'],
    ['a link with names of signs', MYST, '[x](&period;./&#46;./etc/secret)\n'],
    ['a link in two places', MYST, `[x]\n\n[x]: ${up}\n`],
    ['a link to a path', MYST, `<path:${up}>\n`],
    ['a download in Markdown', MYST, `{download}\`x <${up}>\`\n`],
    ['an image in HTML', MYST, `<img alt="x" src='${up}'>\n`],
    ['an image in HTML for several sizes', MYST, `<img srcset="docs/a.png 1x, ${up} 2x">\n`],
    ['a file in the header of a page', QUARTO, `---\nformat:\n  html: {include-in-header: ["${up}"]}\n---\n`],
    ['a file in a header further down', QUARTO, `# A\n\n---\ninclude-after-body:\n  file: ${up}\n...\n`],
    ['a file in a header that we cannot read', QUARTO, `---\ncss: &a "${up}"\ntheme: *a\n---\n`],
    ['a file in a list that we cannot read', QUARTO, `---\ncss: [&a ${up}, *a]\n---\n`],
    ['an address in Quarto', QUARTO, '{{< include http://localhost/secret >}}\n'],
    ['include in Quarto', QUARTO, `{{< include ${up} >}}\n`],
    ['snippets', SNIPPETS, `--8<-- "${up}:1:3"\n`],
    ['a list of snippets', SNIPPETS, `--8<--\n${up}\n--8<--\n`],
    ['include-markdown', SNIPPETS, `{%\n  include-markdown "${up}"\n%}\n`],
    ['an address', SNIPPETS, '{% include-markdown "http://169.254.169.254/x" %}\n'],
    ['an address as a snippet', SNIPPETS, '--8<-- "https://localhost/secret"\n'],
    ['markdown-include', SNIPPETS, `{! ${up} !}\n`],
  ];
  for (const [name, project, text] of cases) assert.equal(outside(project, text).length, 1, name);
  const place = { page: 'docs/a.md', has: () => false };
  assert.deepEqual(
    markdownFiles(`![x](${up})`).filter((name) => leavesProject(name, place)),
    [up],
    'MDX and Vue',
  );
  // The last one breaks the reading of all codes, and a tool can still read the first ones.
  for (const name of ['%2e%2e/%2E%2E/secret', '%2e%2e%2f%2E%2E%2Fsecret%zz', '%2Fsecret%zz'])
    assert.equal(leavesProject(name, place), true, name);
});

test('files of the project, and addresses, may be taken in', () => {
  const rst = `.. include:: ../README.rst\n.. include:: /../README.rst\n.. include:: parts/new.txt\n
.. literalinclude:: ../src/a.py\n   :lines: 1-3\n   :caption: ../../x\n\n.. image:: /img.png\n   :target: ../../../x\n
.. figure:: https://example.com/../a.png\n\n   See ../../../x\n\n.. csv-table:: A title\n   :file: /parts/b.txt\n
:download:\`the readme <../README.rst>\` and \`\`../../../x\`\`\n\n.. note:: ../../../x\n\n.. code-block:: sh\n\n   cd ../../..\n
| .. image:: img.png | text ../x |\n`;
  const markdown = `[a](../README.rst#title) [b](parts/new.md) [c](https://example.com/../../a?b=1&copy;=2) [d](#x) [e](../src/)\n
![f](/img.png "A title") [g](parts/b\\_c.md) [h][i]\n\n[i]: ../README.rst\n\n${F}{image} ../docs/img.png\n:alt: ../../../x\n${F}\n
${F}sh\ncd ../../..\n${F}\n\n{download}\`../README.rst\`\n\n<img src="../docs/img.png"> <a href="/x">x</a> <img src="/x.png">\n`;
  const header =
    "---\ntitle: ../../../x's notes\naliases: [/old.html, ../older.html]\ncss: ../docs/img.png\n---\n";
  const snippets =
    '--8<-- "docs/parts/b.txt"\n\n{% include-markdown "../README.rst" %}\n\n[x](../../../issues)\n';
  const cases: [Project, string][] = [
    [SPHINX, rst],
    [MYST, markdown],
    [
      { settings: '_quarto.yml', page: 'docs/a.md' },
      `${header}${markdown}\n---\n/x/y is: an "address\n\n---\n`,
    ],
    [SNIPPETS, snippets],
  ];
  for (const [project, text] of cases) assert.deepEqual(outside(project, text), [], project.settings);
});

/** What a page shows of Python that is not of a project with the package `pack`. */
const foreign = (project: Project, content: string): string[] => {
  const own = modulesIn([
    'src/pack/__init__.py',
    'src/pack/core.pyx',
    'docs/conf.py',
    'docs/os/a.md',
    'os.txt',
  ]);
  return DOC_TOOLS.filter((tool) => tool.settings.test(project.settings))
    .map((tool) => tool.reader(''))
    .filter((reader) => reader?.pages.test(project.page))
    .flatMap((reader) => reader!.objects?.(content) ?? [])
    .filter((item) => isForeign(item, own))
    .map(({ name }) => name);
};

test('a page that shows values of the computer that builds the website is found', () => {
  const cases: [string, Project, string][] = [
    ['a value', SPHINX, '.. autodata:: os.environ\n'],
    ['a value in the next line', SPHINX, '.. autodata::\n\n   os.environ\n'],
    ['a value of a named module', SPHINX, '.. currentmodule:: os\n\n.. autodata:: name\n'],
    ['a module', SPHINX, '.. automodule:: os\n   :members:\n'],
    ['a member of a module of the project', SPHINX, '.. automodule:: pack\n   :members: environ\n'],
    ['the same through a module of the project', SPHINX, '.. autodata:: pack.core.os.environ\n'],
    ['another module next to a named one', SPHINX, '.. module:: pack\n\n.. autofunction:: os.getenv\n'],
    ['a class of another module', SPHINX, '.. autoclass:: os::Thing\n'],
    ['a list', SPHINX, '.. autosummary::\n   :toctree: x\n\n   pack.run\n   ~os.name\n'],
    ['in the text of a note', SPHINX, '.. note:: .. autodata:: os.name\n'],
    ['a value in Markdown', MYST, `${F}{autodata} os.environ\n${F}\n`],
    ['a named module in Markdown', MYST, `${F}{currentmodule} os\n${F}\n\n${F}{autodata} name\n${F}\n`],
    ['a list in Markdown', MYST, `${F}{autosummary}\n:toctree: x\n\npack.run\nos.name\n${F}\n`],
    ['settings in Markdown', MYST, `${F}{automodule} pack\n---\nmembers: environ\n---\n${F}\n`],
  ];
  for (const [name, project, text] of cases) assert.equal(foreign(project, text).length, 1, name);
});

test('a page may show what the project has', () => {
  const rst = `.. automodule:: pack\n   :members:\n   :exclude-members: os\n\n   Text about os.environ.\n
.. autoclass:: pack.core.Thing(a, *, b=1)\n   :no-value:\n\n   .. automethod:: run\n   .. autoattribute:: Thing.size\n
.. currentmodule:: pack.core\n\n.. autosummary::\n   :nosignatures:\n\n   ~pack.run\n   Thing.run\n   io.read\n
.. autodata:: LIMIT\n\n.. autoclass:: Environment\n\n.. autodata:: pack.environment\n\n.. autoclass:: pack.core::Thing.Inner\n\n.. py:function:: os.getenv\n\nAbout os.environ.\n`;
  const markdown = `${F}{autoclass} pack.Thing\n:members:\n${F}\n\nAbout os.environ.\n\n${F}python\nos.environ\n${F}\n`;
  assert.deepEqual(foreign(SPHINX, rst), []);
  assert.deepEqual(foreign(MYST, markdown), []);
});
