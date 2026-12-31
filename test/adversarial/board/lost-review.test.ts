import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EvidenceSchema, type Role } from '@invitedhands/protocol';
import { type Person, World } from '../../../packages/board/test/world.ts';

/**
 * A finished change loses one of its reviews, because its reviewer was blocked or has left, and only that review is made
 * again. Whoever can end a review can use that: to choose who looks in the end, to get the old proof out all the same,
 * or to keep a change from ever being finished.
 */

const leave = (w: World, { key }: Person) => w.send(key, 'DELETE', '/v1/devices/me');
const block = (w: World, { login }: Person) => w.admin({ action: 'revoke_owner', login });
const ALL: Role[] = ['correctness', 'security', 'test_run'];

for (const [how, lose] of [
  ['was blocked', block],
  ['has left', leave],
] as const)
  test(`when a reviewer ${how}, nothing of a finished change goes out before somebody new has looked`, async () => {
    const w = await World.create();
    const { author, task, digest, people } = await w.qualified();
    const before = EvidenceSchema.parse((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).body);
    await lose(w, people.secure);
    assert.equal(w.state(task), 'independent_review');

    // Neither the permission nor the old proof, for nobody.
    assert.equal((await w.release(author, task)).status, 409);
    for (const key of [author.key, people.correct.key, null])
      assert.notEqual((await w.send(key, 'GET', `/v1/evidence/${digest}`)).status, 200);

    // Nobody who had to do with it, whatever they offer to do.
    for (const by of [author, people.correct, people.tester])
      for (const role of ALL) assert.equal((await w.claim(by, [role])).work, null, `${by.login} as ${role}`);

    // The other two are not asked for once more, and one new person is enough.
    const fresh = await w.person('fresh');
    for (const role of ['correctness', 'test_run'] as const)
      assert.equal((await w.claim(fresh, [role])).work, null, role);
    assert.equal((await w.submitReview(fresh, await w.mustClaim(fresh, ['security']))).status, 200);
    assert.equal(w.state(task), 'qualified');
    assert.equal((await w.release(author, task)).status, 200);
    const after = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
    const signers = (bundle: typeof after): string[] =>
      [...JSON.stringify(bundle.attestations).matchAll(/"keyid":"([^"]+)"/g)].map(([, id]) => id!).sort();
    assert.equal(signers(after).length, signers(before).length);
    assert.ok(signers(before).includes(people.secure.key.deviceId), 'control');
    assert.ok(!signers(after).includes(people.secure.key.deviceId), 'their word is not in it any more');
  });

test('whoever leaves and comes back does not get the same change again', async () => {
  const w = await World.create();
  const { task, people } = await w.qualified();
  for (let round = 0; round < 3; round++) {
    const [one] = [people.secure];
    assert.equal((await leave(w, one)).status, 200);
    people.secure = await w.person(one.login);
    assert.equal(w.state(task), 'independent_review');
    for (const role of ALL) assert.equal((await w.claim(people.secure, [role])).work, null, role);
    if (round < 2) {
      const next = await w.person(`next${round}`);
      assert.equal((await w.submitReview(next, await w.mustClaim(next, ['security']))).status, 200);
      assert.equal(w.state(task), 'qualified');
      people.secure = next;
    }
  }
});

test('the author cannot turn an objection of the new reviewer into the old yes', async () => {
  const w = await World.create();
  const { author, task, digest, people } = await w.qualified();
  await leave(w, people.secure);
  const fresh = await w.person('fresh');
  await w.submitReview(fresh, await w.mustClaim(fresh, ['security']), { verdict: 'fail' });
  assert.notEqual(w.state(task), 'qualified');
  assert.notEqual((await w.release(author, task)).status, 200);
  assert.notEqual((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).status, 200);
});
