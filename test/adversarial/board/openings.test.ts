import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Envelope, type OpeningAnswer, openRelease } from '@invitedhands/protocol';
import {
  andQuality,
  DAY,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  World,
} from '../../../packages/board/test/world.ts';

/**
 * After a day somebody else may open the pull request of a finished change. Whoever does it is a stranger to all who
 * worked on it. So the worst they may be able to do is to waste half an hour. And their account may not become the place
 * where somebody puts what nobody else has looked at.
 */

const NOTHING = { sponsor: null, confirmed: [] };

async function permission(w: World, by: Person, task: string): Promise<string> {
  const { status, body } = await w.release(by, task, NOTHING);
  assert.equal(status, 200, JSON.stringify(body));
  return (await openRelease(body.authorization as Envelope, w.keys.board.publicKey, w.now))!.branch;
}

/** Bob has the permission, opens the pull request at once, and `closed_by` closes it. Nobody reports anything. */
async function openedAndClosed(closed_by: string) {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const bob = await w.person('bob');
  w.now += DAY + HOUR;
  const { body } = await w.send<OpeningAnswer>(bob.key, 'POST', '/v1/openings', { repositories: [] });
  assert.equal(body.opening?.task.task_id, task, 'control: it is his turn');
  const branch = await permission(w, bob, task);
  w.openPull(7, branch, 'bob', { state: 'closed', closed_by });
  w.now += 31 * MINUTE;
  return { w, author, task };
}

test('control: a pull request that the project closed is its answer, whoever opened it', async () => {
  const { w, author, task } = await openedAndClosed('maintainer');
  assert.equal((await w.release(author, task, NOTHING)).status, 409);
  assert.equal(w.state(task), 'closed');
});

test('whoever opens the pull request for somebody else cannot end the work by closing it again', async () => {
  const { w, author, task } = await openedAndClosed('bob');
  await permission(w, author, task);
  assert.equal(w.state(task), 'release_authorized');
});

test('what only the project itself has checked does not go into the account of a stranger', async () => {
  const w = await World.create({ policy: andQuality(policyText(), 'own_checks_after_days: 0') });
  const { author, task } = await w.candidate(1, 'maintainer');
  const mine = { repositories: [REPO], finish: { issue: 1 } };
  for (let checks = 0; checks < 3; checks++) {
    const { work, reasons } = await w.claim(author, ['correctness', 'security', 'test_run'], mine);
    assert.ok(work, `control: ${reasons.join()}`);
    assert.equal((await w.submitReview(author, work)).status, 200);
  }
  assert.equal(w.state(task), 'qualified', 'control: one account did all of it');
  const bob = await w.person('bob');
  w.now += DAY + HOUR;
  const { body } = await w.send<OpeningAnswer>(bob.key, 'POST', '/v1/openings', { repositories: [] });
  assert.equal(body.opening, null);
});
