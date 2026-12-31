import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptanceCriteria, issueText, verificationCodes } from '../src/index.ts';

const heading = '## Acceptance criteria\n\n';
test('an item that its author wrapped is read as a whole', () => {
  const item = '- Leading dots are removed\n  from every title\n- Numbers stay\n';
  assert.deepEqual(acceptanceCriteria(heading + item), [
    'Leading dots are removed from every title',
    'Numbers stay',
  ]);
});

test('words that only the author of the issue can see are no criterion', () => {
  assert.deepEqual(acceptanceCriteria(`<details>\n\n${heading}- Folded away\n`), []);
  assert.deepEqual(acceptanceCriteria(`${heading}- One\n\n${heading}- Two\n`), []);
  assert.deepEqual(acceptanceCriteria(`<s>\n\n${heading}- Crossed out\n`), []);
  assert.deepEqual(acceptanceCriteria(`${heading}- One\n\n<details>\n\n- Two\n\n</details>\n`), []);
  assert.deepEqual(acceptanceCriteria(`${heading}- ${'long '.repeat(200)}\n`), [], 'never only a part');
});

test('code, comments and addresses do not get in the way, and any other tag does', () => {
  for (const above of [
    'The tag `<s>` is lost.',
    '```html\n<details>\n```',
    '<!-- Please fill\nthis in. -->',
    'See <https://example.org>, 1 < 2.',
  ])
    assert.deepEqual(
      acceptanceCriteria(`${above}\n\n${heading}- \`<del>\` is kept\n`),
      ['`<del>` is kept'],
      above,
    );
  // This reading does not know what a tag hides. GitHub does, and its answer is used as soon as there is one.
  assert.deepEqual(acceptanceCriteria(`<details><summary>Log</summary>x</details>\n\n${heading}- One\n`), []);
});

test('agents get what GitHub displays, and a careful guess where that is unknown', () => {
  const shown = { text: 'Hi', criteria: [], problem: null, problem_code: null };
  assert.equal(issueText({ body: '<b title="x">Hello</b>', shown }), 'Hi');
  assert.equal(
    issueText({ body: '1 < 2, <b title="a > b">bold</b> and [a link](https://x.example "secret")' }),
    '1 < 2, bold and [a link]',
  );
  assert.equal(issueText({ body: 'Hi <b title="everything after this' }), 'Hi ');
});

test('ordinary checksums, also in other alphabets, are not taken for a verification code', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  for (const text of [
    'FROM node@',
    'Контрольная сумма файла: ',
    '校验和是这个文件的唯一标识请仔细核对它: ',
    'The code: ',
  ])
    assert.deepEqual(verificationCodes(text + digest), [], text);
  assert.deepEqual(
    verificationCodes(`V\u0435r\u0456f\u0456\u0441\u0430t\u0456\u043en \u0441\u043ed\u0435: ${digest}`),
    [digest],
  );
});
