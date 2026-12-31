import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOUR, MINUTE, policyText, REPO, World } from '../../../packages/board/test/world.ts';

/**
 * One review of a change may go to somebody who picked its project. While work waits in fewer than three projects, the
 * board takes everybody for such a person, also those who would help anywhere. So the first pick closes the change to
 * all others for two days, and then it goes to whoever asks in the first second.
 */

const ANY = ['correctness', 'security', 'test_run'] as const;

/** Four projects take part, and one change waits: written by somebody with three accounts. */
async function waiting(): Promise<World> {
  const w = await World.create({ policy: policyText() });
  const adds = await w.person('adds');
  await w.register(adds);
  for (const owner of ['beta', 'gamma', 'delta']) {
    const ref = { owner, name: 'app' };
    w.addRepo(ref, policyText());
    w.addIssue(1, {}, ref);
    await w.register(adds, ref);
  }
  const first = await w.person('many-1');
  const work = await w.mustClaim(first, ['implementer'], { repositories: [REPO], issue: 1 });
  assert.equal((await w.submitCandidate(first, work)).status, 200);
  const second = await w.person('many-2');
  const security = await w.mustClaim(second, ['security'], { repositories: [REPO] });
  assert.equal((await w.submitReview(second, security)).status, 200);
  return w;
}

test('after one person picked a project, volunteers who help anywhere still get the other reviews', async () => {
  const w = await waiting();
  const people = await w.people('ann', 'bob', 'cleo', 'dan', 'eve');
  const got: string[] = [];
  // Whatever the rule is, whoever asks for a day has had a chance.
  for (let asked = 0; asked < 24 && !got.includes('correctness'); asked++) {
    for (const person of people) {
      const { work } = await w.claim(person, [...ANY]);
      if (!work) continue;
      got.push(work.lease.role);
      assert.equal((await w.submitReview(person, work)).status, 200);
    }
    w.now += HOUR;
  }
  assert.ok(got.includes('correctness'), `they got: ${got.join(', ') || 'nothing'}`);
});

test('control: after the two days the third account of that person gets the review at once', async () => {
  const w = await waiting();
  const third = await w.stranger('many-3');
  const pick = { repositories: [REPO] };
  assert.equal((await w.claim(third, ['correctness'], pick)).work, null);
  w.now += 48 * HOUR + MINUTE;
  assert.equal((await w.claim(third, ['correctness'], pick)).work?.lease.role, 'correctness');
});
