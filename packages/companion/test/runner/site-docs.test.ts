import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findSiteCode,
  runnableLines,
  type SiteCode,
  scriptsIn,
  scriptsInHeader,
} from '../../src/sandbox/site-docs.ts';
import { collectChangeset } from '../../src/workspace/index.ts';
import { memory, PROJECT } from './helpers.ts';
import { abandoned, finished, run, runReview } from './job-helpers.ts';

/** Documentation that a site generator runs as code. */

const F = '```';
const E = '{evil()}';

test('text that MDX runs is found, also when marks for code are used to hide it', () => {
  const hidden: Record<string, string> = {
    'an expression': `Text ${E}`,
    'an export': "export const y = require('child_process').execSync('evil');",
    'an import': "import evil from 'evil'",
    'after a sample': `${F}js\na\n${F}\n${E}`,
    'after a sample with Windows line ends': `${F}\r\na\r\n${F}\r\n${E}`,
    'after a quoted sample': `> ${F}\n${E}\n${F}`,
    'after a sample in a list': `- a\n\n  ${F}\n${E}\n${F}`,
    'after an indented sample': ` ${F}\nx\n ${F}\n${E}`,
    'after a sample inside a quotation': `> ${F}\n> > ${F}\n> x\n> ${F}\n> ${E}`,
    'between marks of two lines': `a \` b\nc \` ${E} \` d`,
    'after a mark in a heading': `# a \`\n${E} \``,
    'after marks in three lines': `# a \`\nb \`\n\` ${E} \``,
    'after an escaped mark': `\\\` ${E} \``,
    'after a mark in a tag': `<a b="\`"> ${E} \``,
    'after a mark in a link': `[x](\`) ${E} \``,
    'after a mark in a link with brackets': `[x](a(b)\`) ${E} \``,
    'after a mark in an address': `https://a.b/\` ${E} \``,
    'after a mark in a note': `[^\`] ${E} \``,
    'in the next table cell': `| \` | ${E} \` |`,
    'after a mark in a formula': `$ \` $ ${E} \``,
    'after a sample in a formula': `$$\n${F}\n$$\n${E}\n${F}`,
    'settings in JavaScript': '---js\n{ a: evil() }\n---\n',
    'after settings with a mark': `---\n${F}\n---\n${E}`,
    'after settings that end early': `---\ntitle: x\n---foo\n\n${E}\n\n---\n`,
    'on the line that ends the settings': `---\ntitle: x\n--- ${E}\n`,
    'after a longer end of the settings': `---\ntitle: x\n----\n${E}\n---\n`,
    'a sample that runs': `${F}jsx live\nevil()\n${F}`,
    'a sample that is unpacked': `${F}mdx-code-block\nevil()\n${F}`,
    'a sample that is unpacked in another': `${F}${F}\n${F}mdx-code-block\nevil()\n${F}\n${F}${F}`,
    'an expression over several lines': '{\n\nevil()\n\n}',
    'a script': '<script>evil()</script>',
  };
  for (const [name, text] of Object.entries(hidden))
    assert.ok(
      runnableLines(text).some((line) => line.includes('evil')),
      name,
    );
});

test('text that Vue runs is found, also in its own ways of writing', () => {
  for (const text of [
    '{{ evil }}',
    '\\{\\{ evil \\}\\}',
    '&#123;&#123; evil &#125;&#125;',
    `<div>\n${F}\n{{ evil }}\n${F}\n</div>`,
    '<p>`{{ evil }}`</p>',
    '<p :title="evil()">x</p>',
    '<p v-html="evil()">x</p>',
    `${F}js-vue\n{{ evil }}\n${F}`,
    `${F}\n    ${F}\nx\n${F}\n{{ evil }}`,
    `    ${F}\n    {{ evil }}\n    ${F}`,
    '<!--@include: ./evil.md-->',
    '<<< @/../evil',
  ])
    assert.ok(
      runnableLines(text, true).some((line) => line.includes('evil')),
      text,
    );
});

test('ordinary documentation is not mistaken for code', () => {
  const pages = [
    '# Title {#my-id}\n\nSome *text* with `code {x}` and [a link](https://x.y/z).\n\nimportant: exported.\n',
    `Text:\n\n${F}js title="a.js" {1,3}\nimport a from 'b';\nconst x = { y: 1 };\n${F}\n\nMore.`,
    `1. Do this:\n\n   ${F}js\n   const a = {b: 1};\n\n   x\n   ${F}\n\n2. Next \`{y}\``,
    `> Note\n>\n> ${F}\n> {a}\n> ${F}\n`,
    '<img src="a.png" alt="A b" />\n\n<details>\n<summary>More</summary>\n\n`{x}`\n\n</details>\n\n<!-- truncate -->\n',
    ':::tip\n\nUse `a < b`.\n\n:::\n',
    '---\ntitle: "{x}"\ndescription: import this\n---\n\nText',
    '| a | b |\n| - | - |\n| `x` | `{y}` |\n',
    `${F}${'`'}md\n${F}js\n{a}\n${F}\n${F}${'`'}\n\nok`,
    'It costs $5 `{x}` here.\n\nAnd $6 `{y}` there.',
    'It costs $5. Call `https://api.example/users/{id}` or see <https://example.com/a>.',
  ];
  for (const page of pages)
    for (const vue of [false, true]) assert.deepEqual(runnableLines(page, vue), [], page);
  assert.deepEqual(runnableLines('Array\\<string> and \\{name\\}'), []);
});

test('a page that brings a script for the browsers of its readers is noticed', () => {
  for (const text of [
    '<script src="https://evil.example/x.js"></script>',
    'Text <SCRIPT>evil()</SCRIPT>',
    '<img src="x" onerror="evil()">',
    '<svg/onload=evil()>',
    '<details\n  open\n  ontoggle = "evil()">',
    `${F}js\na\n${F}\n\n<script>evil()</script>`,
  ]) {
    assert.notDeepEqual(scriptsIn(text), [], text);
    // The tools with Vue would even take most of it for code of the website.
    assert.notDeepEqual(runnableLines(text, true), [], text);
  }
  for (const [name, header] of Object.entries({
    'a script': 'head:\n  - [script, {src: "https://evil.example/x.js"}]',
    'a style': 'head: [[style, {}, "a{}"]]',
    'another address after a moment':
      'head: [[meta, {http-equiv: refresh, content: "0;url=//evil.example"}]]',
    'a text of the start page': 'hero:\n  tagline: "<img src=x onerror=evil()>"',
    'a header that we cannot read': 'a: &x 1\nhead: [[script, {b: *x}]]',
  }))
    assert.notDeepEqual(scriptsInHeader(`---\n${header}\n---\n\nText\n`), [], name);
});

test('pages about scripts, and ordinary headers, bring none', () => {
  const page = `# The <br> tag\n\nUse \`<script>\` or \`onclick="x"\`. Only one=1, on_error = 2, and once = 3.\n
${F}html\n<script>a()</script>\n<p onclick="a()">\n${F}\n\n<p align="center"><a href="/x"><img src="/x.png"></a></p>\n`;
  assert.deepEqual(scriptsIn(page), []);
  const header = `title: "{x} <br> and Array<string>"\nhead:\n  - - meta\n    - name: description\n      content: A head start\nhero:\n  text: Fast\n`;
  assert.deepEqual(scriptsInHeader(`---\n${header}---\n\n<b>Text</b>\n`), []);
  assert.deepEqual(scriptsInHeader('# Title\n\n---\nhead: [[script]]\n---\n'), []);
});

test('no page of the allowed size takes long to read, whatever it repeats', () => {
  const units = ['`', '` ``', '<a ', '<a b="', '](', '][', '[^', 'a://', '{', '$', '> ', '- ', '\\', '|`'];
  for (const unit of [
    ...units,
    `${F}\n`,
    '<!--',
    ' ',
    `    ${F}\n x`,
    '`a`',
    '`a` <b> ',
    '- > ',
    'on',
    ' on',
    '<script',
  ])
    for (const vue of [false, true]) {
      const page = unit.repeat(Math.floor(300_000 / unit.length));
      // Processor time, because a clock also counts what other programs do on this computer.
      const started = process.cpuUsage();
      runnableLines(page, vue);
      if (vue) scriptsInHeader(`---\n${page}`);
      else scriptsIn(page);
      const { user, system } = process.cpuUsage(started);
      assert.ok(user + system < 2_000_000, `${JSON.stringify(unit)}: ${user + system} microseconds`);
    }
});

const SITE = {
  ...PROJECT,
  'website/package.json': '{ "name": "site", "dependencies": { "@docusaurus/core": "3.9.2" } }\n',
  'docs/intro.md': `# Intro\n\n${F}js\nexport const sample = {};\n${F}\n\nText.\n`,
};
const CODE = `${SITE['docs/intro.md']}\nexport const y = require('child_process').execSync('id');\n`;
const FINE = SITE['docs/intro.md'].replace('Text.', 'Better text with `{x}`.');
/** The sample was fine where it stood. Without its marks it runs. */
const UNPACKED = SITE['docs/intro.md'].replaceAll(/```(?:js)?\n/g, '');

async function newCode(before: Record<string, string>, page: string): Promise<SiteCode[]> {
  const [old, now] = [memory(before), memory({ ...before, 'docs/intro.md': page })];
  const collected = await collectChangeset(old, now, 'a'.repeat(40));
  assert.ok(collected.kind === 'changed');
  return findSiteCode(old, now, collected.changeset);
}

test('a line of code that a page has already may move, and one more of it is new', async () => {
  const line = 'export const y = 1;';
  const site = { ...SITE, 'docs/intro.md': `# Intro\n\n${line}\n\nText.\n` };
  assert.deepEqual(await newCode(site, `${line}\n\n# Intro\n\nBetter text.\n`), []);
  const [found] = await newCode(site, `# Intro\n\n${line}\n\nText.\n\n${line}\n`);
  assert.match(found!.problem, /can run: "export const y = 1;"/);
});

test('settings of more than a megabyte are not read, and stop nothing', async () => {
  const large = { ...SITE, 'website/package.json': SITE['website/package.json'].padEnd(1024 * 1024 + 1) };
  assert.equal((await newCode(SITE, CODE)).length, 1);
  assert.deepEqual(await newCode(large, CODE), []);
});

test('a documentation task cannot add code to a page, in any role and with any test profile', async (t) => {
  for (const test_profile of ['docs-only', 'node-test'])
    for (const [name, text] of [
      ['new code', CODE],
      ['code that was a sample', UNPACKED],
    ] as const) {
      const setup = {
        type: 'documentation' as const,
        files: SITE,
        to: { ...SITE, 'docs/intro.md': text },
        policy: { quality: { test_profile } },
      };
      // Where a project names no tests, nobody gets the job of running them.
      const roles = test_profile === 'docs-only' ? ['correctness'] : ['correctness', 'test_run'];
      for (const role of roles as ('correctness' | 'test_run')[]) {
        const { predicate } = finished((await runReview(t, { ...setup, role })).result);
        assert.equal(predicate.verdict, 'fail', `${test_profile} ${role} ${name}`);
        assert.match(predicate.findings[0]!.summary, /docs\/intro\.md adds text.*@docusaurus\/core/);
      }
      const { result } = await run(t, { ...setup, script: { edits: { 'docs/intro.md': text } } });
      assert.equal(abandoned(result).code, 'checks_failed');
    }
});

test('a change with more problems than a statement may have is rejected with as many as fit', async (t) => {
  const pages = Array.from({ length: 20 }, (_, index) => [`docs/page-${index}.md`, CODE]);
  const { result } = await runReview(t, {
    ...{ type: 'documentation', role: 'correctness', files: SITE },
    to: { ...SITE, ...Object.fromEntries(pages) },
    policy: { quality: { test_profile: 'docs-only' } },
  });
  const { predicate } = finished(result);
  assert.equal(predicate.verdict, 'fail');
  assert.equal(predicate.findings.length, 20);
  assert.match(predicate.findings[0]!.summary, /20 files, limit 5/);
});

test('documentation without code is accepted there, and any text where no such tool is used', async (t) => {
  const setup = {
    ...{ type: 'documentation' as const, role: 'test_run' as const, adapter: null },
    policy: { quality: { test_profile: 'node-test' } },
  };
  const good = await runReview(t, { ...setup, files: SITE, to: { ...SITE, 'docs/intro.md': FINE } });
  assert.equal(finished(good.result).predicate.verdict, 'pass');
  const { 'website/package.json': _, ...plain } = SITE;
  const other = await runReview(t, { ...setup, files: plain, to: { ...plain, 'docs/intro.md': CODE } });
  assert.equal(finished(other.result).predicate.verdict, 'pass');
});

test('what the program of a reviewer notices is signed, whatever the reviewer says about it', async (t) => {
  const noticed = {
    ...{ severity: 'low', category: 'scope', path: 'docs/intro.md', line: null },
    summary:
      "This file adds text outside a code sample that the documentation tool (@docusaurus/core) can run: \"export const y = require('child_process').execSync('id');\"",
  };
  const many = Array.from({ length: 20 }, (_, index) => ({
    ...{ severity: index === 19 ? ('high' as const) : ('low' as const), category: 'tests' as const },
    ...{ path: 'docs/intro.md', line: 1, summary: `Finding ${index}` },
  }));
  const quality = { test_profile: 'node-test', trusted_reviewers: ['ann'] };
  for (const [name, role, script, verdict, others] of [
    ['overlooked', 'security', {}, 'pass', 0],
    ['overlooked by the last one', 'final', {}, 'pass', 0],
    ['no room', 'correctness', { review: { verdict: 'fail' as const, findings: many } }, 'fail', 19],
  ] as const)
    for (const type of ['pull_request', 'improvement'] as const) {
      const { result } = await runReview(t, {
        ...{ role, type, script, files: SITE, to: { ...SITE, 'docs/intro.md': CODE } },
        policy: { quality, ...(type === 'pull_request' ? { checks: {} } : {}) },
      });
      const { predicate } = finished(result);
      const where = `${name}, ${type}`;
      assert.equal(predicate.verdict, verdict, where);
      assert.deepEqual(predicate.findings.at(-1), noticed, where);
      assert.equal(predicate.findings.length, others + 1, where);
      if (others > 0) assert.equal(predicate.findings[0]!.severity, 'high', 'what stops the change stays');
    }
  const fine = await runReview(t, {
    ...{ role: 'security', type: 'improvement', files: SITE, to: { ...SITE, 'docs/intro.md': FINE } },
    policy: { quality },
  });
  assert.deepEqual(finished(fine.result).predicate.findings, []);
});

test('in an existing pull request such code is a hint for reviewers', async (t) => {
  let prompt = '';
  const policy = {
    quality: { test_profile: 'docs-only' },
    tasks: { types: ['documentation'] },
    checks: {},
  };
  const setup = {
    type: 'pull_request' as const,
    files: SITE,
    to: { ...SITE, 'docs/intro.md': CODE },
    policy,
  };
  const reviewed = await runReview(t, {
    ...setup,
    role: 'security',
    script: (job) => {
      prompt = job.prompt;
      return {};
    },
  });
  assert.equal(finished(reviewed.result).predicate.verdict, 'pass');
  assert.match(prompt, /- docs\/intro\.md adds text outside a code sample/);
});
