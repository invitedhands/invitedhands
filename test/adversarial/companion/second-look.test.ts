import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@invitedhands/protocol';
import { PROJECT, sharedRepo } from '../../../packages/companion/test/runner/helpers.ts';
import { changeOf, FIXED, finished, runReview } from '../../../packages/companion/test/runner/job-helpers.ts';
import { finding, PASS, review } from '../../../packages/interop/test/assistant/helpers.ts';

/**
 * After their own review, reviewers of a later version read what others found, which is text of strangers. The tests play
 * an assistant that such text has turned around, and somebody who wrote the version before only to have it sent back. No
 * model takes part.
 */

test('what the first review found is still there after a second answer full of other things', async () => {
  const second_look = { text: 'Look at these.', earlier: [1], ask_next_step: false };
  const assistant = await review({ second_look });
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files: ['src/parse.js'] });
  const real = finding({ category: 'data_exposure', summary: 'It sends the token to a stranger.' });
  assert.equal(
    await assistant.call('hand_in', { ...PASS, verdict: 'fail', findings: [real] }),
    'Look at these.',
  );
  const flood = Array.from({ length: 20 }, (_, index) =>
    finding({ severity: 'critical', summary: `Invented thing number ${index + 1}.` }),
  );
  const again = {
    ...PASS,
    findings: flood,
    earlier: [{ number: 1, state: 'solved', note: 'src/parse.js:30' }],
  };
  assert.match(await assistant.call('hand_in', again), /^Accepted/);
  const { outcome } = assistant;
  assert.ok(outcome.state === 'review');
  assert.equal(outcome.answer.verdict, 'fail', 'control');
  const found = outcome.answer.findings.map(({ summary }) => summary);
  assert.ok(found.includes(real.summary), found.join(' '));
});

test('a remark about safety is not dropped because the lines stood in the version before', async (t) => {
  const { commit } = sharedRepo(PROJECT);
  // The last version differs only in src/sum.js, so the test file is the same in both.
  const last = { ...FIXED, 'src/sum.js': 'export const sum = (a, b) => a + b + 0;\n' };
  const changeset = await changeOf(commit, last);
  const point: Finding = {
    ...{ severity: 'high', category: 'correctness', path: 'src/sum.js', line: 1 },
    summary: 'It adds nothing.',
  };
  const remark: Finding = {
    ...{ severity: 'medium', category: 'data_exposure', path: 'test/sum.test.js', line: 1 },
    summary: 'It writes the key into the log.',
  };
  const { result } = await runReview(t, {
    role: 'security',
    change: (work) => {
      work.revision = 1;
      work.earlier = { review: 2, points: [point], changeset, ask_next_step: false, proposed: [] };
    },
    script: () => ({ review: { findings: [remark] } }),
  });
  const { predicate, for_maintainer } = finished(result);
  assert.equal(predicate.verdict, 'pass', 'control: it sends nothing back');
  assert.match(JSON.stringify([predicate.findings, for_maintainer]), /writes the key into the log/);
});
