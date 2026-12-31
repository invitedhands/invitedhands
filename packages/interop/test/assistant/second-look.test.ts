import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Assistant, ReviewAnswer } from '../../src/assistant/index.ts';
import { finding, lines, MARKER, PASS, PRIVATE, review } from './helpers.ts';

/** The question after a review of a later version: what became of the problems that others found. */

const FAIL: ReviewAnswer = { ...PASS, verdict: 'fail', findings: [finding()] };
const QUESTION = `Look at these.\n[BEGIN DATA problems ${MARKER}]\n1. It loses the last line.\n[END DATA problems ${MARKER}]`;
const about = (state: 'solved' | 'not_solved' | 'was_none', note = 'src/parse.js:30'): ReviewAnswer => ({
  ...PASS,
  earlier: [{ number: 1, state, note }],
});

async function reviewed(first: ReviewAnswer, look = {}): Promise<{ assistant: Assistant; said: string }> {
  const second_look = { text: QUESTION, earlier: [1], ask_next_step: false, ...look };
  const assistant = await review({ second_look });
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files: ['src/parse.js'] });
  return { assistant, said: await assistant.call('hand_in', first) };
}

const answerOf = ({ outcome }: Assistant): ReviewAnswer => {
  assert.ok(outcome.state === 'review');
  return outcome.answer;
};

test('nobody hears of the problems of others before their own review is handed in', async () => {
  const second_look = { text: QUESTION, earlier: [1], ask_next_step: false };
  const assistant = await review({ second_look });
  const before = [
    await assistant.call('next_job', {}),
    await assistant.call('next_job', { part: 2 }),
    await assistant.call('read_project', { files: ['src/parse.js'] }),
    await assistant.call('read_project', { find: 'last line' }),
    await assistant.call('hand_in', { ...PASS, summary: 3 }),
  ];
  assert.doesNotMatch(before.join('\n'), /It loses the last line/);
  assert.equal(await assistant.call('hand_in', PASS), QUESTION);
  assert.equal(assistant.closed, false);
  assert.match(await assistant.call('hand_in', about('solved')), /^Accepted/);
  assert.equal(assistant.closed, true);
  assert.deepEqual(assistant.outcome, {
    ...{ state: 'review', gaps: [] },
    answer: { ...PASS, earlier: about('solved').earlier },
  });
});

test('the second answer adds to the review and takes nothing away', async () => {
  const { assistant } = await reviewed(FAIL);
  const more = finding({ severity: 'critical', line: 31, summary: 'The repair loses the first line.' });
  const other = { summary: 'All is well.', issue_reproduced: 'no' as const };
  assert.match(
    await assistant.call('hand_in', { ...about('solved'), ...other, findings: [more] }),
    /^Accepted/,
  );
  const { earlier, ...rest } = answerOf(assistant);
  assert.deepEqual(rest, { ...FAIL, findings: [...FAIL.findings, more] });
  assert.equal(earlier!.length, 1);
});

test('when the review took every place, something serious in the second answer still gets one', async () => {
  const small = Array.from({ length: 20 }, (_, index) =>
    finding({ severity: index === 7 ? 'info' : 'low', summary: `Small thing ${index + 1}.` }),
  );
  const { assistant } = await reviewed({ ...PASS, findings: small });
  const more = finding({ severity: 'high', line: 31, summary: 'The repair loses the first line.' });
  assert.match(
    await assistant.call('hand_in', { ...about('solved'), findings: [finding({ severity: 'low' }), more] }),
    /^Accepted/,
  );
  const { verdict, findings } = answerOf(assistant);
  assert.equal(verdict, 'fail');
  assert.deepEqual(findings, [...small.filter(({ severity }) => severity === 'low'), more]);
});

test('a problem that is not solved turns an approval into an objection, and one that never was does not', async () => {
  for (const [state, verdict] of [
    ['not_solved', 'fail'],
    ['was_none', 'pass'],
    ['solved', 'pass'],
  ] as const) {
    const { assistant } = await reviewed(PASS);
    assert.match(await assistant.call('hand_in', about(state)), /^Accepted/);
    assert.equal(answerOf(assistant).verdict, verdict, state);
  }
});

test('an objection in the second answer does not get lost when it has to be handed in again', async () => {
  const wrongForms: object[] = [about('not_solved', ' '), { ...about('not_solved'), extra: 1 }];
  for (const refused of wrongForms) {
    const { assistant } = await reviewed(PASS);
    assert.match(await assistant.call('hand_in', refused), /^Not taken yet/);
    assert.match(await assistant.call('hand_in', about('solved')), /^Accepted/);
    assert.equal(answerOf(assistant).verdict, 'inconclusive');
  }
});

test('without a usable second answer the review stands, but it approves nothing', async () => {
  for (const [first, verdict] of [
    [PASS, 'inconclusive'],
    [FAIL, 'fail'],
  ] as const) {
    const { assistant } = await reviewed(first);
    assert.equal(answerOf(assistant).verdict, verdict, 'it ended here');
    const address = about('solved', 'See https://made-up-host.dev/x');
    for (let index = 0; index < 3; index++) await assistant.call('hand_in', address);
    assert.equal(assistant.closed, true);
    assert.equal(answerOf(assistant).verdict, verdict, 'nothing could be used');
    assert.deepEqual(answerOf(assistant).findings, first.findings);
    assert.ok(!JSON.stringify(assistant.outcome).includes('made-up-host'));
  }
});

test('something private in any field of the second answer ends the job', async () => {
  const { assistant } = await reviewed(PASS);
  await assistant.call('hand_in', { ...about('solved'), summary: `Ask ${PRIVATE.email}` });
  assert.equal(assistant.outcome.state === 'stopped' && assistant.outcome.reason, 'private');
});

test('whoever objects is asked once how to go on, and to ask the project needs one of the reasons', async () => {
  const look = { ask_next_step: true };
  const next = (next_step: object) => ({ ...about('solved'), next_step });
  const reason = 'The issue wants two things that exclude each other.';
  for (const incomplete of [about('solved'), next({ step: 'ask_project', reason })]) {
    const { assistant } = await reviewed(FAIL, look);
    assert.match(await assistant.call('hand_in', incomplete), /- next_step: You send the change back/);
    assert.match(await assistant.call('hand_in', incomplete), /^Accepted/, 'only once');
    assert.equal(answerOf(assistant).verdict, 'fail');
  }
  for (const complete of [
    next({ step: 'start_over', reason }),
    next({ step: 'ask_project', why: 'unclear_issue', reason }),
  ]) {
    const { assistant } = await reviewed(FAIL, look);
    assert.match(await assistant.call('hand_in', complete), /^Accepted/);
    assert.deepEqual(answerOf(assistant).next_step, complete.next_step);
  }
  const { assistant } = await reviewed(PASS, look);
  assert.match(await assistant.call('hand_in', about('solved')), /^Accepted/, 'nobody objects');
});

test('a long question comes in parts that go on after those of the job', async () => {
  const text = `Look.\n[BEGIN DATA since ${MARKER}]\n${lines(5000)}[END DATA since ${MARKER}]`;
  const { assistant, said } = await reviewed(PASS, { text });
  const of = Number(/^This is part 2 of (\d+) of your job/.exec(said)?.[1]);
  assert.ok(of > 2);
  assert.match(
    await assistant.call('hand_in', about('solved')),
    /- earlier, part 3: You did not ask for this/,
  );
  let whole = said;
  for (let part = 3; part <= of; part++) whole += await assistant.call('next_job', { part });
  for (const number of [1, 2500, 5000]) assert.ok(whole.includes(`\nconst v${number} = ${number};\n`));
  assert.match(await assistant.call('hand_in', about('solved')), /^Accepted/);
  assert.equal(answerOf(assistant).verdict, 'pass');
});
