import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Predicate, ResultList, Work } from '@invitedhands/protocol';
import { hand, LARGE, named, PLANS, POLICY as WITH_PLANS } from './planned.ts';
import { DAY, type Person, policyText, REPO, START, World } from './world.ts';

/** Computers that work while nobody sits there, and projects that want a person to sign. GitHub is made up. */

const ALONE = { alone: true };
const HERE = { ...ALONE, repositories: [REPO] };
const signed = (policy: string): string => policy.replace(/mode: verified_only/, '$&, sign_off: dco');
const SIGNED = signed(policyText());
const BETA = { owner: 'beta', name: 'gears' };
const WRONG: Partial<Predicate> = {
  verdict: 'fail',
  findings: [{ severity: 'high', category: 'edge_case', path: null, line: null, summary: 'It is wrong.' }],
};
const refused = async (w: World): Promise<[number, string][]> =>
  (await w.send<ResultList>(null, 'GET', '/v1/repos/acme/widgets/results')).body.refused.map(
    ({ number, reason }) => [number, reason.says],
  );

test('where a person has to sign, a computer that works by itself writes nothing, but it reviews', async () => {
  const w = await World.create({ policy: SIGNED });
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.register(ann);
  for (const over of [HERE, { ...HERE, issue: 1 }]) {
    const { work, reasons } = await w.claim(ann, ['implementer'], over);
    assert.equal(work, null);
    assert.match(reasons.join(), /wants a person to sign .* your computer works by itself/);
  }
  assert.deepEqual(await refused(w), [], 'that is nothing the maintainer has to know');
  const work = await w.mustClaim(ann, ['implementer'], { repositories: [REPO] });
  await w.submitCandidate(ann, work);
  for (const role of ['correctness', 'security'] as const)
    await w.mustClaim(role === 'security' ? await w.person('eve') : bob, [role], HERE);
});

test('it is led to another project instead, without asking GitHub about this one', async () => {
  const w = await World.create({ policy: SIGNED });
  w.addRepo(BETA, policyText());
  w.addIssue(1, {}, BETA);
  const ann = await w.person('ann');
  await w.register(ann);
  await w.register(ann, BETA);
  const work = await w.mustClaim(ann, ['implementer'], ALONE);
  assert.equal(work.task.repository.owner, 'beta');
});

test('nobody signs for a plan, so it can write one', async () => {
  const w = await World.create({ policy: signed(WITH_PLANS) });
  w.addIssue(LARGE, {
    labels: ['ai-plan-welcome'],
    label_events: [{ label: 'ai-plan-welcome', actor: 'maintainer', at: START - DAY }],
  });
  const ann = await w.person('ann');
  await w.register(ann);
  await hand(w, ann, await w.mustClaim(ann, ['implementer'], { ...named(LARGE, PLANS), ...ALONE }));
});

test('a computer that works by itself leaves a correction to somebody who can sign, and does something else', async () => {
  const w = await World.create({ policy: SIGNED });
  const { author, task } = await w.candidate();
  await w.sendBack(task, WRONG, { role: 'security' });

  const nothing = await w.claim(author, ['implementer'], HERE);
  assert.equal(nothing.work, null);
  assert.match(nothing.reasons.join(), /wants a person to sign/);
  assert.deepEqual(await refused(w), [], 'that is nothing the maintainer has to know');
  w.addRepo(BETA, policyText());
  w.addIssue(1, {}, BETA);
  await w.register(author, BETA);
  const other = await w.mustClaim(author, ['implementer'], ALONE);
  assert.equal(other.task.repository.owner, 'beta', 'and does not wait for it');
  await w.send(author.key, 'POST', `/v1/leases/${other.lease.id}/release`, { fence: other.lease.fence });

  const again: Work = await w.mustClaim(await w.person('fresh'), ['implementer'], { repositories: [REPO] });
  assert.deepEqual([again.task_id, again.revision], [task, 1], 'whoever sits there first');
  assert.deepEqual(await refused(w), []);
  assert.deepEqual(w.errors, []);
});

test('where nobody has to sign, it does all of it by itself, corrections as well', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { tester, secure } = await w.reviewers();
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run'], ALONE));
  await w.submitReview(secure, await w.mustClaim(secure, ['security'], ALONE), WRONG);
  await w.restOfRound(task);
  assert.equal((await w.mustClaim(author, ['implementer'], ALONE)).task_id, task);
});
