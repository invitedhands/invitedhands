import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEvidence } from '@invitedhands/github';
import { type Evidence, openCertificate } from '@invitedhands/protocol';
import { RECIPE, World } from './world.ts';

const NEWER = `sha256:${'6'.repeat(64)}`;

test('while two setups are approved, the certificate names both and the change can be checked by anybody', async () => {
  const w = await World.create({ recipes: [RECIPE, NEWER] });
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']), { recipe_digest: NEWER });
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'qualified');
  await w.release(author, task);

  const { body } = await w.send<Evidence>(null, 'GET', `/v1/evidence/${digest}`);
  const key = w.keys.board.publicKey;
  assert.deepEqual((await openCertificate(body.certificate, key))?.other_recipes, [NEWER]);
  assert.deepEqual((await checkEvidence(body, { boardKey: key })).problems, []);
});
