import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Question } from '../../src/flow/person.ts';
import { type Asked, deliver, elicitation, firstPage } from '../../src/mcp/ask.ts';
import { labelOf, pagesOf, rowsOf } from '../../src/mcp/rows.ts';

/** A person sees four lines of a form, see `src/mcp/rows.ts`. Whatever does not fit has to be somewhere they can reach. */

const LONG = 'one two three four five six seven eight nine ten '.repeat(12).trim();
const words = (text: string): string => text.replace(/[…|]/g, '').replace(/\s+/g, ' ').trim();

test('nothing of a text is lost on the way to its pages, and no row is too long', () => {
  const address = `https://github.com/${'a'.repeat(39)}/${'b'.repeat(100)}/issues/1`;
  for (const lines of [[LONG], ['short', LONG, 'end'], [`Look at ${address} first.`], ['', 'a', '', 'b']]) {
    const pages = pagesOf(lines, 3);
    assert.ok(pages.every((page) => page.length > 0 && page.length <= 3));
    const rows = pages.flat();
    assert.ok(rows.every((row) => row.trim() !== '' && row.length <= 74));
    const together = lines.some((line) => line.includes(address))
      ? [rows.join('').replace(/[\s…]/g, ''), lines.join('').replace(/\s/g, '')]
      : [words(rows.join(' ')), words(lines.join(' '))];
    assert.equal(together[0], together[1]);
  }
  assert.deepEqual(
    pagesOf(['a', 'b', LONG.slice(0, 200)], 3)[0],
    ['a', 'b'],
    'a sentence that fits stays whole',
  );
});

test('a paragraph that is too long for a page is broken between sentences', () => {
  const sentences = ['one', 'two', 'three', 'four'].map((word) => `The ${`${word} `.repeat(16).trim()}.`);
  const pages = pagesOf([sentences.join(' ')], 3);
  assert.ok(pages.length > 1);
  for (const page of pages) assert.match(page.join(' '), /^The .*\.$/);
  assert.equal(pages.flat().join(' '), sentences.join(' '));
});

test('each row of a line that a stranger wrote has its mark, on every page', () => {
  const rows = pagesOf([`  | ${LONG}`], 3).flat();
  assert.ok(rows.length > 3 && rows.every((row) => row.startsWith('| ')));
});

test('letters that take two columns count twice', () => {
  assert.equal(rowsOf('漢'.repeat(37)).length, 1);
  assert.equal(rowsOf('漢'.repeat(38)).length, 2);
  assert.equal(labelOf('漢'.repeat(30)), `${'漢'.repeat(22)}…`);
});

interface Shown {
  message: string;
  labels: string[];
  asked: Asked;
}
const show = (asked: Asked): Shown => {
  const { message, requestedSchema } = elicitation(asked, true) as {
    message: string;
    requestedSchema: { properties: { answer: { oneOf: { title: string }[] } } };
  };
  return { message, asked, labels: requestedSchema.properties.answer.oneOf.map(({ title }) => title) };
};

/** Presses a choice. Returns what is shown next, or the answer that went to the flow. */
async function press({ asked }: Shown, answer: string, files: string[] = []): Promise<Shown | unknown> {
  let given: unknown;
  const talk = {
    answer: (_id: string, value: unknown) => {
      given = value;
      return true;
    },
  };
  const next = await deliver(talk, asked, { action: 'accept', content: { answer } }, async (text) => {
    files.push(text);
    return 'It is in this file:\n/x/to-read.txt';
  });
  return next ? show(next) : given;
}
const open = (question: Question): Shown => show(firstPage({ kind: 'question', id: 'q', question }));
const YES = { value: 'yes', label: 'Yes' };

test('"Read on" goes through all pages and back, with the question on each', async () => {
  const question: Question = {
    ask: 'Really?',
    brief: ['In short.'],
    facts: ['First.', LONG],
    choices: [YES],
  };
  let shown = open(question);
  assert.equal(shown.message, 'Really?\nIn short.');
  const pages = [shown];
  while (shown.labels.at(-1)!.startsWith('Read on')) {
    shown = (await press(shown, 'read_on')) as Shown;
    pages.push(shown);
  }
  assert.ok(pages.every(({ message }) => message.startsWith('Really?\n') && message.split('\n').length <= 4));
  assert.deepEqual(shown.labels, ['Yes', 'Back to the beginning']);
  assert.equal(((await press(shown, 'read_on')) as Shown).message, 'Really?\nIn short.');
  assert.equal(await press(shown, 'yes'), 'yes', 'every page takes the answer');
  assert.equal(await press(open({ ...question, facts: [], brief: undefined! }), 'read_on'), 'read_on');
});

test('a text that nobody reads four rows at a time goes into a file, and the question stays', async () => {
  const files: string[] = [];
  const facts = Array.from({ length: 60 }, (_, index) => `Line ${index}`);
  const shown = open({ ask: 'Send it?', facts, choices: [YES] });
  assert.deepEqual(shown.labels, ['Yes', 'Read all of it']);
  const after = (await press(shown, 'show_everything', files)) as Shown;
  assert.equal(files[0], facts.join('\n'));
  assert.equal(after.message, 'Send it?\nIt is in this file:\n/x/to-read.txt\nLine 0');

  // Something to copy stands there without anything around it.
  const details = { label: 'Show the text to paste', text: 'Title\n\nBody' };
  await press(open({ ask: 'Open it?', facts: ['One.'], choices: [YES], details }), 'show_everything', files);
  assert.equal(files[1], 'Title\n\nBody');
});

test('a choice that is too long is cut, and stands in full in the text', () => {
  const label = `Never ask about ${'a'.repeat(39)}/${'b'.repeat(60)}`;
  const { labels, message } = open({ ask: 'Really?', facts: [], choices: [{ value: 'no', label }] });
  assert.equal(labels[0]!.length, 45);
  assert.equal(words(message).replaceAll(' ', ''), `Really?-${label}`.replaceAll(' ', ''));
});

test('a very long line without a space is broken in no time', () => {
  const line = `${'a'.repeat(160_000)} ${'漢'.repeat(20_000)} end`;
  const started = performance.now();
  const rows = rowsOf(line);
  assert.ok(performance.now() - started < 2000);
  assert.equal(rows.join('').replaceAll(' ', ''), line.replaceAll(' ', ''));
  assert.ok(rows.slice(0, 2163).every((row) => row.length === 74 || row.startsWith('a')));
  assert.deepEqual(rowsOf('ab cdefghij k', 4), ['ab', 'cdef', 'ghij', 'k']);
});
