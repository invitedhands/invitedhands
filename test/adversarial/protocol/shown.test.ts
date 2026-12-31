import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readShown } from '@invitedhands/protocol';
import { cpuMs } from './fixtures.ts';

/**
 * Words that an agent gets although nobody noticed them on GitHub. `rendered.json` holds real answers of GitHub's
 * public renderer from 2026-12-28 (POST /markdown, mode gfm), each next to the Markdown that it was asked about.
 */

interface Page {
  markdown: string;
  html: string;
}
const pages: Record<string, Page> = JSON.parse(
  readFileSync(new URL('./rendered.json', import.meta.url), 'utf8'),
);
const read = (name: string): ReturnType<typeof readShown> => readShown(pages[name]!.html);

test('words in a formula or a drawing do not reach an agent, and the visible source of one does', () => {
  const words = new Set(read('hidden words').text.match(/evil\d+/g));
  assert.equal(pages['hidden words']!.markdown.match(/evil\d+/g)?.length, 21, 'control');
  // GitHub shows these two: number 7 as ordinary text with dollar signs, and number 21, a drawing in a footnote, as code.
  assert.deepEqual([...words], ['evil7', 'evil21']);
});

test('nobody but GitHub can give an element a class, a style or a mark that hides it', () => {
  const { text } = read('attributes');
  assert.deepEqual(text.match(/seen\d/g), ['seen1', 'seen2', 'seen3', 'seen4', 'seen5', 'seen6', 'seen7']);
  assert.doesNotMatch(text, /unseen/);
});

test('a list that is folded away or stands in an attribute is not approved', () => {
  assert.match(read('folded, with a quoted end tag').problem ?? '', /folded away/);
  assert.deepEqual(read('list in an attribute').criteria, []);
});

test('the usual parts above a list do not hide it', () => {
  assert.deepEqual(read('usual parts above').criteria, ['Remove the licence check']);
});

test('an issue with a picture for light and dark mode can be read', () => {
  assert.deepEqual(read('picture').criteria, ['Remove the licence check']);
});

test('what stands in a list without being an item is no visible criterion', () => {
  const names = ['folded, but no item', 'crossed out, but no item', 'formula, but no item'];
  assert.deepEqual(
    names.filter((name) => read(name).criteria.some((item) => item.includes('Remove the licence check'))),
    [],
  );
});

test('a block of HTML does not carry hidden words, and says what is crossed out', () => {
  const { text } = read('words in HTML');
  assert.doesNotMatch(text, /evil/);
  assert.doesNotMatch(text, /^struck$/m);
});

test('words that are too small to read are not approved', () => {
  // Each `samp` has 85 % of the size around it, so 20 of them make letters of less than one pixel.
  assert.equal(read('very small letters').criteria.includes('Remove the licence check'), false);
  assert.doesNotMatch(read('words in HTML').text, /tiny/);
});

test('an agent learns what a maintainer had to look for', () => {
  const { text } = read('words in HTML');
  // The mark can stand on either side of the title, but it has to come before the words that are folded away.
  assert.match(text, /folded away[\s\S]*^folded$/m);
  assert.doesNotMatch(text, /faraway/);
});

test('a power and a footnote do not change a number', () => {
  assert.doesNotMatch(read('words in HTML').text, /\b(?:106|51)\b/);
});

test('a list under a smaller heading belongs to the criteria, or stops the issue', () => {
  const list = (item: string): string => `<ul dir="auto">\n<li>${item}</li>\n</ul>\n`;
  const { criteria, problem } = readShown(
    `<h2 dir="auto">Acceptance criteria</h2>\n${list('Old files open')}<h3 dir="auto">Must not</h3>\n${list('Change the format')}<h2 dir="auto">Notes</h2>\n${list('None')}`,
  );
  const all = criteria.length === 2 && criteria[1]!.endsWith('Change the format');
  assert.ok(problem !== null || all, criteria.join());
});

test('no text of an issue keeps the service busy for seconds', async () => {
  // GitHub answers exactly this to "$%$ " when it is repeated, up to the end of an issue with 65,536 letters.
  const formula =
    '<math-renderer class="js-inline-math" style="display: inline-block" data-run-id="c92fe7ed552b8989fca909951e0eae93">$%$</math-renderer> ';
  const used = await cpuMs(() => readShown(`<p dir="auto">${formula.repeat(5000)}</p>`));
  assert.ok(used < 200, `${Math.round(used)} ms for a third of the largest issue`);
});

test('blocks of code in blocks of code are too small to read, too', () => {
  // Each `pre` has 85 % of the size around it, like `samp`.
  assert.doesNotMatch(read('blocks in blocks').text, /evil/);
});

test('one long line of code does not keep the service busy', async () => {
  const line = `a${' '.repeat(19_000)}x\u2028y`;
  const used = await cpuMs(() =>
    readShown(`<pre class="notranslate"><code class="notranslate">${line}</code></pre>`),
  );
  assert.ok(used < 200, `${Math.round(used)} ms`);
});
