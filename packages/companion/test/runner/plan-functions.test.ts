import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Assistant } from '@invitedhands/interop/assistant';
import { PolicySchema, planOf } from '@invitedhands/protocol';
import { planRules } from '../../src/runner/functions/plan-rules.ts';
import { abandoned, finished, run } from './job-helpers.ts';
import { type Answer, answer, GOOD, POLICY, part, plan, SETUP, whole } from './plan-helpers.ts';

/** Claude Code hands a plan in through our functions, and hears there what is wrong with it. The one here is made up. */

/** Everything that the rules can say about a plan, by the plan that they say it about. */
const MISTAKES: [plan: Answer, points: string[]][] = [
  [answer(part('reading'), part('writing')), ['plan: One last part has to wait for all others']],
  [
    answer(
      part('reading'),
      part('writing', { touches: ['src/writing.js', 'src/reading.js'] }),
      GOOD.parts[2]!,
    ),
    ['plan, parts 1, touches 1: Part 2 changes the same file or folder.'],
  ],
  [
    answer(part('reading'), part('writing', { touches: ['src'] }), GOOD.parts[2]!),
    ['plan, parts 1, touches 1: Part 2 changes the same file or folder.'],
  ],
  [answer(part('reading'), part('reading'), whole('reading')), ['plan: Two parts have the same id.']],
  [
    answer(part('reading', { after: ['nowhere'] }), part('writing'), GOOD.parts[2]!),
    ['plan, parts 1: It waits in `after` for a part that is not in the plan.'],
  ],
  [
    answer(part('reading', { type: 'documentation', touches: ['docs/reading.md'] }), ...GOOD.parts.slice(1)),
    ['plan, parts 1: This project does not accept this kind of work.'],
  ],
  [
    answer(
      part('reading'),
      part('writing', { touches: [1, 2, 3, 4, 5, 6].map((n) => `src/w${n}.js`) }),
      GOOD.parts[2]!,
    ),
    ['plan, parts 2: It names 6 files, and one change may have 5.'],
  ],
  [
    answer(
      part('reading', { touches: ['src/reading.js', '.github/workflows/ci.yml'] }),
      ...GOOD.parts.slice(1),
    ),
    ['plan, parts 1, touches 2: Volunteers may not change this file.'],
  ],
];

test('an assistant hears at once which part of its plan breaks which rule, without a word of the plan', async () => {
  const policy = PolicySchema.parse({
    version: 1,
    enabled: true,
    plans: {},
    quality: { test_profile: 'node-test' },
    ...POLICY,
  });
  for (const [wrong, expected] of MISTAKES) {
    const assistant = await Assistant.start({
      ...{ text: 'JOB', marker: 'a'.repeat(32), private_words: { email: null, folders: [] } },
      before: { names: async () => ({ names: [], complete: true }), read: async () => null },
      ...{ leftOut: () => false, search_everything: true },
      task: { kind: 'plan', ...planRules(policy) },
    });
    await assistant.call('next_job', {});
    const said = await assistant.call('hand_in', { plan: wrong, give_up_reason: null });
    for (const line of expected) assert.ok(said.includes(`- ${line}`), `${line}\n${said}`);
    assert.doesNotMatch(said, /reading|writing|nowhere|workflows/);
  }
});

test('Claude Code corrects its plan on the way, in one run and with all its turns', async (t) => {
  const answers = [MISTAKES[1]![0], GOOD].map((one) => ({ plan: one, give_up_reason: null }));
  const { result, fake } = await run(t, { ...SETUP, fake: { answers } });
  const { changeset, predicate } = finished(result);
  assert.deepEqual(planOf(changeset!), plan(GOOD));
  assert.equal(predicate.summary, 'A suggestion with 3 parts. First reading, then writing.');
  const said = fake!.asked().flatMap(({ name, text }) => (name === 'hand_in' ? [text] : []));
  assert.equal(said.length, 2);
  assert.match(said[0]!, /Part 2 changes the same file or folder/);
  assert.match(said[1]!, /^Accepted\./);
  assert.equal(fake!.calls().filter(({ args }) => args.includes('--print')).length, 1);
});

test('a plan that stays wrong is not handed in, and giving up needs a reason', async (t) => {
  const [wrong, gone] = await Promise.all(
    [
      { plan: MISTAKES[1]![0], give_up_reason: null },
      { plan: null, give_up_reason: 'It is one small change.' },
    ].map((one) => run(t, { ...SETUP, fake: { answers: [one] } })),
  );
  assert.notEqual(wrong!.result.outcome, 'finished');
  assert.equal(wrong!.fake!.calls().filter(({ args }) => args.includes('--print')).length, 1);
  assert.match(abandoned(gone!.result).reason, /gave this reason: It is one small change\./);
});
