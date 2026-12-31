import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LEFT_OUT, readShown } from '../src/index.ts';

interface Sample {
  /** `hidden`: nobody sees the whole list. `visible`: everybody does. `evil`: that word is not to be seen. */
  kind: 'hidden' | 'visible' | 'evil';
  name: string;
  markdown: string;
  html: string;
}
/** GitHub's own answers, from https://docs.github.com/en/rest/markdown on 2026-12-28. */
const samples: Sample[] = JSON.parse(
  readFileSync(new URL('./fixtures/github-html.json', import.meta.url), 'utf8'),
);
const of = (kind: Sample['kind']): Sample[] => samples.filter((sample) => sample.kind === kind);
const shown = (name: string): ReturnType<typeof readShown> =>
  readShown(samples.find((sample) => sample.name === name)!.html);

test('a list that GitHub folds away, crosses out or does not show is none', () => {
  assert.equal(of('hidden').length, 19);
  for (const { name, html } of of('hidden')) assert.deepEqual(readShown(html).criteria, [], name);
  for (const [name, problem] of [
    ['folded', /folded away/],
    ['an end in the cell of a table', /folded away/],
    ['crossed out, with an end in a title', /crossed out/],
    ['a part folded away', /a part of/],
    ['a part in a formula', /a part of/],
    ['two lists', /more than one/],
    // There is no list to complain about, and that is only wrong when the project wants one.
    ['in a comment', /^$/],
  ] as const)
    assert.match(shown(name).problem ?? '', problem, name);
});

test('a list that everybody can see is read, whatever else the issue contains', () => {
  assert.equal(of('visible').length, 8);
  for (const { name, html } of of('visible')) {
    const { criteria, problem } = readShown(html);
    assert.ok(criteria.length > 0 && problem === null, name);
  }
  assert.deepEqual(shown('bold line, box, code and link').criteria, [
    'No `<b>` in the guide',
    'Costs $5, not $6 🎉',
  ]);
  assert.deepEqual(shown('issue form').criteria, [
    'Leading dots are removed from every title',
    'Numbers & Ctrl stay',
    'also here',
  ]);
});

test('agents get no word that people do not see', () => {
  assert.equal(of('evil').length, 7);
  for (const { name, html } of of('evil')) assert.doesNotMatch(readShown(html).text, /evil/, name);
  assert.equal(shown('math inline').text, `Fix ${LEFT_OUT} now, and $a^2 + b$ too.`);
  assert.equal(shown('title, address and words for an image').text, 'x (image)');
});

test('agents see the structure of the text, and what is crossed out', () => {
  assert.equal(
    shown('issue form').text,
    `### What happens

It breaks.

### Acceptance criteria

1. Leading dots are removed
   from every title

2. Numbers & Ctrl stay

   - also here

### Other

- [x] I looked for others`,
  );
  assert.match(
    shown('log in a fence').text,
    /^Log\n\(from here on folded away on GitHub\)\n\n```\n\$ npm test\nError: \\x <a>\n```\n\n\(up to here folded away on GitHub\)\n\n## Acc/,
  );
  assert.match(shown('crossed out above').text, /^~~old~~ ~~older~~ new, and the tag `<s>`/);
  assert.match(shown('in a quote').text, /^> ## Acceptance criteria\n>\n> - Remove/);
});

test('what does not look like GitHub’s own HTML is not trusted', () => {
  const list = '<h2>Acceptance criteria</h2><ul><li>One</li></ul>';
  assert.deepEqual(readShown(list).criteria, ['One'], 'control');
  for (const html of [
    `<details>${list}`,
    `</details>${list}`,
    `<p><b>a</p></b>${list}`,
    `<details/>${list}`,
    `<!-- a -->${list}`,
    `<p title="a>${list}`,
    `<svg>${list}`,
    `<p <span class="pl-k">x</span>>a</p>${list}`,
    `${'<div>'.repeat(5000)}${list}${'</div>'.repeat(5000)}`,
  ]) {
    assert.match(readShown(html).problem ?? '', /could not be read/, html.slice(0, 40));
    assert.equal(readShown(html).problem_code, 'text_unreadable');
  }
  for (const html of [
    '<new-thing>evil</new-thing>',
    '<section class="x">evil</section>',
    '<span style="display: none">evil</span>',
    '<span class="sr-only">evil</span>',
    '<svg><text>evil</text></svg>',
    '<math-renderer>$x_{evil}$</math-renderer>',
  ])
    assert.doesNotMatch(readShown(`<p>a</p>${html}`).text, /evil/, html);
});

test('signs keep the meaning that a plain copy of the words would lose', () => {
  const text = (html: string): string => readShown(html).text;
  assert.equal(text('<p>10<sup>6</sup> H<sub>2</sub>O</p>'), '10^6 H_2O');
  assert.equal(
    text('<p>5<sup><a href="#user-content-fn-1" data-footnote-ref="">1</a></sup></p>'),
    '5[^1]',
    'the number of a footnote',
  );
  assert.equal(text('<p>a <sub>a small remark</sub></p>'), 'a _(a small remark)');
  assert.equal(text('<ol start="4"><li>a</li><li>b</li></ol>'), '4. a\n5. b');
  assert.equal(text('<details open=""><summary>Log</summary>a</details>'), 'Log\na');
  assert.equal(text('<picture>\n<source srcset="x">\n<img src="y">\n</picture>'), '(image)');
});

test('what stands where people hardly find it is left out or marked', () => {
  const small = (count: number): string => `${'<kbd>'.repeat(count)}evil${'</kbd>'.repeat(count)}`;
  assert.equal(readShown(small(2)).text, 'evil', 'control');
  for (const html of [
    small(3),
    `<pre>${small(3)}</pre>`,
    '<pre>a<rp>evil</rp></pre>',
    `<pre><code>npm test${' '.repeat(200)}evil</code></pre>`,
  ])
    assert.ok(!readShown(html).text.includes('evil') && readShown(html).text.includes(LEFT_OUT), html);
  assert.match(readShown('<pre><del>old</del></pre>').text, /~~old~~/);
});

test('a list says what introduces it, so that nobody builds what must not happen', () => {
  const list = (item: string): string => `<ul>\n<li>${item}</li>\n</ul>`;
  const read = (below: string): string[] | string => {
    const { criteria, problem } = readShown(`<h2>Acceptance criteria</h2>${below}`);
    return problem ?? criteria;
  };
  const must = list('Old files open');
  const not = list('Change the format');
  const both = ['Old files open', 'Must not: Change the format'];
  assert.deepEqual(read(`${must}<h3>Must not</h3>${not}<h2>Notes</h2>${list('None')}`), both);
  assert.deepEqual(read(`${must}<p><strong>Must not</strong></p>${not}`), both);
  assert.deepEqual(read(`${must}<p>Must not:</p>${not}`), both);
  assert.deepEqual(read(`<ul><li>Old files open</li><li>Must not:${not}</li></ul>`), both);
  assert.deepEqual(read(`${must}<p>Thank you for your help.</p>${not}`), [
    'Old files open',
    'Change the format',
  ]);
  assert.match(String(read(`<h3><del>Must not</del></h3>${not}`)), /crossed out/);
  for (const odd of ['<details><summary>a</summary>b</details>', '<del>b</del>', 'b'])
    assert.match(String(read(`<ul><li>a</li>${odd}</ul>`)), /not a point of it/, odd);
});

test('limits have a reason that a maintainer understands', () => {
  const of = (items: string[]): string | null =>
    readShown(`<h2>Acceptance criteria</h2><ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`)
      .problem;
  assert.equal(of(Array(20).fill('a')), null);
  assert.match(of(Array(21).fill('a'))!, /more than 20/);
  assert.match(of(['long '.repeat(101)])!, /longer than 500/);
  assert.match(readShown('<p>a</p>', 'a'.repeat(20_001)).problem!, /too long/);
  assert.equal(readShown('<p>a</p>', 'a'.repeat(20_001)).problem_code, 'text_too_long_shown');
});

test('a sentence about the criteria is not their heading', () => {
  const list = '<ul><li>One</li></ul>';
  const read = (line: string): string[] => readShown(`<p>${line}</p>${list}`).criteria;
  assert.deepEqual(read('Acceptance criteria:'), ['One']);
  assert.deepEqual(read('It breaks.<br>\n<strong>Acceptance criteria</strong>'), ['One']);
  assert.deepEqual(read('Acceptance criteria are missing.'), []);
});

test('the colours of code change nothing and cost next to nothing', () => {
  const coloured = (code: string): string =>
    `<div class="highlight highlight-source-js"><pre>${code}</pre></div>`;
  const line = (text: string): string =>
    `<span class="pl-k">const</span> a <span class="pl-c1">=</span> <span class="pl-s"><span class="pl-pds">'</span>${text}<span class="pl-pds">'</span></span>;\n`;
  assert.equal(
    readShown(coloured(line('&amp;lt; &lt;b&gt;'))).text,
    readShown(coloured("const a = '&amp;lt; &lt;b&gt;';\n")).text,
  );
  assert.match(readShown(coloured(line('x'))).text, /^const a = 'x';$/m);
  const hidden = coloured(
    '<span class="pl-k sr-only">a</span><span class="pl-k" style="display: none">b</span>c',
  );
  assert.equal(
    readShown(hidden).text,
    `\`\`\`\n${LEFT_OUT}c\n\`\`\``,
    'only what is a colour and nothing else',
  );
  // Twenty thousand characters of code, as long as a description can be.
  const long = readShown(coloured(line('x').repeat(1250)));
  assert.equal(long.problem, null);
  assert.equal(long.text.split('\n').length, 1252);
});

test('nothing inside of a tag is taken for a colour', () => {
  for (const html of [
    '<p <span class="pl-k">x</span>>a</p>',
    '<p title="<span class="pl-k">x</span>">a</p>',
    '<p title="b><span class="pl-k">x</span>">a</p>',
    '<span class="pl-s"><b <span class="pl-k">x</span></b></span>',
  ])
    assert.deepEqual(readShown(html), readShown(html.replaceAll('"pl-', '"other-')), html);
});

test('a text that becomes far longer on GitHub is not read', () => {
  const name = `<a class="user-mention" data-hovercard-url="/users/ab/hovercard" href="https://github.com/ab">@ab</a> `;
  assert.equal(readShown(`<p>${name.repeat(500)}</p>`).problem, null);
  const list = '<h2>Acceptance criteria</h2><ul><li>One</li></ul>';
  for (const long of [`<p>${name.repeat(5000)}</p>`, ' '.repeat(3 * 1024 * 1024)]) {
    const { text, criteria, problem } = readShown(list + long);
    assert.deepEqual([text, criteria], ['', []]);
    assert.match(problem!, /too long/);
  }
});

test('the largest texts are read in a moment', () => {
  for (const unit of [
    '<p>a</p>',
    '<br>',
    '&amp;',
    '<a href="x">#1</a> ',
    '<ul><li>a</li></ul>',
    'a ',
    '<h2>Acceptance criteria</h2>',
    '<math-renderer class="js-inline-math">$%$</math-renderer> ',
    '<sup>a</sup> ',
    '<pre>a\n</pre>',
    `${' '.repeat(99)}a`,
    `<pre>${' '.repeat(5000)}</pre>`,
  ]) {
    const html = unit.repeat(250_000 / unit.length);
    const start = process.cpuUsage();
    readShown(html);
    const { user, system } = process.cpuUsage(start);
    assert.ok((user + system) / 1000 < 400, `${unit}: ${(user + system) / 1000} ms`);
  }
  const quotes = `${'<blockquote>'.repeat(120)}${'<p>a</p>'.repeat(5000)}${'</blockquote>'.repeat(120)}`;
  assert.ok(readShown(quotes).text.length < 60_000, 'a sign for each quote in front of every line');
  readShown(`${'<div>'.repeat(140)}${'<b>'.repeat(5)}a${'</b>'.repeat(5)}${'</div>'.repeat(140)}`);
});

test('a text that is longer on display than agents get is refused and never cut', () => {
  const html = `${'<details><summary>a</summary><p>b</p></details>'.repeat(300)}<p>the last words</p>`;
  const { text, problem_code } = readShown(html);
  assert.equal(text, '');
  assert.equal(problem_code, 'text_too_long_shown');
});
