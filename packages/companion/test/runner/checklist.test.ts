import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Predicate, Work } from '@invitedhands/protocol';
import type { SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob, ReviewAnswer } from '../../src/contracts.ts';
import { askGate, checkOf, finished, passingOn, runReview, type Setup, STANDARDS } from './job-helpers.ts';

/** What reviewers answer to the statements of the maintainer. */

type Answer = ReviewAnswer['checklist'][number];
const yes = (number: number, note = `src/sum.js:${number}`): Answer => ({ number, holds: 'yes', note });
const no = (number: number): Answer => ({ number, holds: 'no', note: 'src/sum.js:1 has none' });

/** A review by a prepared assistant that gets a folder and gives this list of answers. */
async function reviewed(
  t: TestContext,
  checklist: Answer[],
  setup: Setup & { review?: Partial<ReviewAnswer> } = {},
): Promise<{ predicate: Predicate; prompt: string; work: Work }> {
  const { review, ...rest } = setup;
  let prompt = '';
  let work: Work | null = null;
  const script = (job: AgentJob): SimulatedScript => {
    prompt = job.prompt;
    return { review: { ...review, checklist } };
  };
  const change = (given: Work): void => {
    work = given;
  };
  const { result } = await runReview(t, { role: 'correctness', policy: STANDARDS, script, change, ...rest });
  return { predicate: finished(result).predicate, prompt, work: work! };
}

/** The same with functions, which give a list back until it is complete. Also what they said each time. */
async function corrected(
  t: TestContext,
  ...lists: Answer[][]
): Promise<{ predicate: Predicate; answers: string[] }> {
  const reviews = lists.map((checklist) => ({ checklist }));
  const { result, fake } = await runReview(t, {
    ...{ role: 'correctness', policy: STANDARDS, fake: { reviews } },
  });
  const answers = fake!.asked().flatMap(({ name, text }) => (name === 'hand_in' ? [text] : []));
  return { predicate: finished(result).predicate, answers };
}

test('a complete list of answers is passed on in the order of the statements', async (t) => {
  const { predicate, work } = await reviewed(t, [
    { number: 2, holds: 'not_applicable', note: 'No state at all.' },
    yes(1),
    yes(7),
  ]);
  assert.equal(predicate.verdict, 'pass');
  assert.deepEqual(predicate.checklist, [
    { holds: 'yes', note: 'src/sum.js:1' },
    { holds: 'not_applicable', note: 'No state at all.' },
  ]);
  const gate = askGate(work, work.candidate!.changeset, [predicate]);
  assert.equal(checkOf(gate, 'correctness_review'), 'pass');
  const none = await reviewed(t, [yes(1)], { policy: {} });
  assert.equal(none.predicate.checklist, undefined, 'answers to statements that nobody made are dropped');
});

test('reviewers know that "no" and "does not apply" need a reason', async (t) => {
  const { prompt } = await reviewed(t, [yes(1), yes(2)]);
  assert.match(prompt, /"no" and "not_applicable" need a reason in the note/);
});

test('answers that are missing are asked for until all are there, and the review stays one job', async (t) => {
  const { predicate, answers } = await corrected(
    t,
    [yes(1)],
    [yes(1), { number: 2, holds: 'not_applicable', note: ' ' }],
    [yes(1), yes(2)],
  );
  const missing = /^- checklist, statement 2: There has to be exactly one answer/m;
  assert.match(answers[0]!, missing);
  assert.match(answers[1]!, missing, 'without a reason it is no answer');
  assert.doesNotMatch(answers[0]!, /statement 1/);
  assert.match(answers[2]!, /^Accepted\./);
  assert.equal(predicate.verdict, 'pass');
  assert.deepEqual(
    predicate.checklist?.map(({ note }) => note),
    ['src/sum.js:1', 'src/sum.js:2'],
  );
});

test('a review that still leaves out an answer is no approval, and no objection either', async (t) => {
  const twice = [yes(2), { ...yes(2), holds: 'no' as const }];
  for (const [name, list] of [
    ['left out', [yes(1)]],
    ['no reason given', [yes(1), yes(2, '  ')]],
    ['two answers', [yes(1), ...twice]],
  ] as const) {
    const { predicate, work } = await reviewed(t, [...list]);
    assert.deepEqual([predicate.verdict, predicate.checklist], ['inconclusive', undefined], name);
    assert.match(predicate.summary, /Statement 2 of the checklist was not answered/, name);
    const gate = askGate(work, work.candidate!.changeset, [predicate]);
    assert.equal(checkOf(gate, 'no_objection'), 'pass', name);
    assert.notEqual(checkOf(gate, 'correctness_review'), 'pass', name);
  }
  const { predicate, answers } = await corrected(t, [yes(1)]);
  assert.equal(answers.length, 3);
  assert.deepEqual([predicate.verdict, predicate.checklist], ['inconclusive', undefined]);
  assert.match(predicate.summary, /Statement 2 of the checklist was not answered/);
});

test('one "no" is an objection, whatever the verdict says and however incomplete the list is', async (t) => {
  for (const verdict of ['pass', 'inconclusive'] as const)
    for (const list of [[no(1), yes(2)], [no(1)]]) {
      const { predicate, work } = await reviewed(t, list, { review: { verdict } });
      assert.equal(predicate.verdict, 'fail');
      const gate = askGate(work, work.candidate!.changeset, [predicate]);
      assert.equal(checkOf(gate, 'no_objection'), 'fail');
      const text = JSON.stringify([predicate.checklist, predicate.findings]);
      assert.match(text, /src\/sum\.js:1 has none/);
    }
  const later = await corrected(t, [yes(1)], [yes(1), no(2)]);
  assert.equal(later.predicate.verdict, 'fail', 'also when it comes with the second answer');
});

test('a review that already rejects the change counts without the rest of the list', async (t) => {
  const finding = {
    severity: 'high',
    category: 'correctness',
    path: null,
    line: null,
    summary: 'x',
  } as const;
  for (const review of [{ verdict: 'fail' as const, findings: [finding] }, { findings: [finding] }])
    assert.equal((await reviewed(t, [], { review })).predicate.verdict, 'fail');
  // Our functions ask for a reason. Whoever passes one on without it does not object, and approves nothing either.
  const bare = {
    verdict: 'fail',
    issue_reproduced: 'not_attempted',
    findings: [],
    checklist: [],
    summary: 'No.',
  };
  const { result } = await runReview(t, {
    ...{ role: 'correctness', policy: STANDARDS, adapter: passingOn(bare) },
  });
  assert.equal(finished(result).predicate.verdict, 'inconclusive');
});
