import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboutAccounts, EvidenceSchema, type Predicate, ResultListSchema } from '@invitedhands/protocol';
import { DAY, HOUR, type Person, policyText, REPO, World, weeklyPolicy } from './world.ts';

/**
 * Everybody can join, and somebody with five accounts would like to write a change with one of them and approve it with
 * the others. See "One person with many accounts" in the threat model. In these tests, `stranger` is new and everybody
 * else is known.
 */

const NO: Partial<Predicate> = {
  verdict: 'fail',
  findings: [
    {
      severity: 'high',
      category: 'correctness',
      path: 'docs/guide.md',
      line: 2,
      summary: 'The second line is wrong now.',
    },
  ],
};
const REVIEWS = ['correctness', 'security', 'test_run'] as const;

const roleOf = async (w: World, person: Person, ...roles: (typeof REVIEWS)[number][]) =>
  (await w.claim(person, roles.length > 0 ? roles : [...REVIEWS])).work?.lease.role ?? null;

const metrics = async (w: World) =>
  ((await w.admin({ action: 'metrics' })) as { metrics: Record<string, number> }).metrics;

test('one person of a change is new at most, and never the one who looks for safety', async () => {
  const w = await World.create();
  await w.candidate();
  const [nina, noah] = [await w.stranger('nina'), await w.stranger('noah')];
  assert.equal(await roleOf(w, nina, 'security'), null);
  const work = await w.mustClaim(nina, ['correctness', 'security']);
  assert.equal(work.lease.role, 'correctness');
  assert.equal(await roleOf(w, noah), null, 'while nina works on it');
  assert.equal((await w.submitReview(nina, work)).status, 200);
  assert.equal(await roleOf(w, noah), null, 'and afterwards');
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  assert.equal(await roleOf(w, ann, 'security'), 'security');
  assert.equal(await roleOf(w, bob, 'test_run'), 'test_run');
});

test('an approval that says how to go on is refused, because nobody looks whether everybody may read it', async () => {
  const w = await World.create();
  await w.candidate();
  const ann = await w.person('ann');
  const work = await w.mustClaim(ann, ['correctness']);
  const next_step = { step: 'repair', why: null, reason: 'See the other file.' } as const;
  assert.equal((await w.submitReview(ann, work, { next_step })).status, 422);
  assert.equal((await w.submitReview(ann, work)).status, 200);
});

test('what somebody new wrote is checked by people whom we know, and they write one change after the other', async () => {
  const policy = weeklyPolicy()
    .replace('per_week: 1', 'per_week: 9')
    .replace('[documentation]}', '[documentation], max_active: 2}');
  const w = await World.create({ policy });
  w.addIssue(2);
  await w.register(await w.person('founder'));
  const nina = await w.stranger('nina');
  const work = await w.mustClaim(nina, ['implementer'], { repositories: [REPO], issue: 1 });
  assert.equal((await w.submitCandidate(nina, work)).status, 200);
  assert.equal(await roleOf(w, await w.stranger('noah')), null);

  const second = await w.claim(nina, ['implementer'], { repositories: [REPO], issue: 2 });
  assert.equal(second.work, null);
  assert.match(second.reasons.join(), /you write one after the other\. You can review meanwhile/);

  await w.approve(work.task_id);
  assert.equal(w.state(work.task_id), 'qualified');
  assert.ok((await w.claim(nina, ['implementer'], { repositories: [REPO], issue: 2 })).work, 'then the next');
});

test('an objection of somebody new asks somebody known, whose answer decides', async () => {
  for (const agrees of [true, false]) {
    const w = await World.create();
    const { task } = await w.candidate();
    const nina = await w.stranger('nina');
    assert.equal((await w.submitReview(nina, await w.mustClaim(nina, ['correctness']), NO)).status, 200);
    assert.equal(w.state(task), 'independent_review', 'it stops nothing by itself');
    const [ann, bob, cleo] = (await w.people('ann', 'bob', 'cleo')) as [Person, Person, Person];
    await w.submitReview(bob, await w.mustClaim(bob, ['security']));
    await w.submitReview(cleo, await w.mustClaim(cleo, ['test_run']));
    assert.equal(w.state(task), 'independent_review');
    assert.equal(await roleOf(w, await w.stranger('noah')), null);
    const again = await w.mustClaim(ann, ['correctness']);
    await w.submitReview(ann, again, agrees ? NO : {});
    assert.equal(w.state(task), agrees ? 'changes_requested' : 'qualified');
  }
});

test('a review that somebody new gave back goes to somebody known', async () => {
  const w = await World.create();
  await w.candidate();
  const nina = await w.stranger('nina');
  const { lease } = await w.mustClaim(nina, ['correctness']);
  const path = `/v1/leases/${lease.id}/release`;
  const left = await w.send(nina.key, 'POST', path, { fence: lease.fence });
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.equal(await roleOf(w, await w.stranger('noah'), 'correctness'), null);
  assert.equal(await roleOf(w, await w.person('ann'), 'correctness'), 'correctness');
});

test('when only somebody known can go on, the numbers say so, and the maintainer sees what is missing', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  assert.equal((await metrics(w)).waiting_for_known, 0, 'one of the reviews can still go to somebody new');
  const nina = await w.stranger('nina');
  await w.submitReview(nina, await w.mustClaim(nina, ['correctness']));
  const answer = await w.send(null, 'GET', '/v1/repos/acme/widgets/results');
  const { refused, open_checks } = ResultListSchema.parse(answer.body);
  assert.deepEqual(refused, [], 'somebody has started on it');
  assert.deepEqual(
    open_checks!.map(({ number, missing }) => [number, missing]),
    [[1, ['security', 'test_run']]],
  );
  w.now += 2 * DAY + HOUR;
  const { waiting_for_known, waiting_for_known_hours } = await metrics(w);
  assert.equal(waiting_for_known, 1);
  assert.ok(waiting_for_known_hours! >= 48, String(waiting_for_known_hours));
  assert.equal(await roleOf(w, await w.stranger('noah')), null, 'waiting never makes the rule weaker');
  assert.equal(w.state(task), 'independent_review');
});

test('whoever the policy names is no stranger to this project', async () => {
  const w = await World.create({ policy: policyText('volunteers: {only: [author1, nina, ann, bob]}\n') });
  await w.candidate();
  const pick = { repositories: [REPO] };
  const nina = await w.stranger('nina');
  assert.equal((await w.claim(nina, ['security'], pick)).work?.lease.role, 'security');
});

test('the evidence says how many accounts worked on it and how many of them are new', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const nina = await w.stranger('nina');
  await w.submitReview(nina, await w.mustClaim(nina, ['correctness']));
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.submitReview(ann, await w.mustClaim(ann, ['security']));
  await w.submitReview(bob, await w.mustClaim(bob, ['test_run']));
  assert.equal(w.state(task), 'qualified');
  assert.equal((await w.release(author, task)).status, 200);
  const evidence = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
  assert.match(
    aboutAccounts(evidence.freshness)!,
    /^Four accounts worked on this\..* Three of the accounts had changes merged .*, one is new\.$/,
  );
});

test('three merged changes in established projects of three owners and thirty days make somebody known', async () => {
  const w = await World.create({ policy: weeklyPolicy() });
  const places = ['acme', 'beta', 'gamma', 'delta'].map((owner) => ({ owner, name: 'widgets' }));
  const founder = await w.person('founder');
  for (const place of places) {
    if (place.owner !== 'acme') {
      w.addRepo(place, weeklyPolicy());
      w.addIssue(1, {}, place);
    }
    // The last one was made up by somebody with several accounts.
    w.github.repo(place).is_established = place.owner !== 'delta';
    await w.register(founder, place);
  }
  const nina = await w.stranger('nina');
  const known = async () =>
    ((await w.send(nina.key, 'GET', '/v1/devices/me')).body.device as { known: boolean }).known;
  const help = async (place: (typeof places)[number], number: number) => {
    const work = await w.mustClaim(nina, ['implementer'], { repositories: [place], issue: 1 });
    assert.equal((await w.submitCandidate(nina, work)).status, 200);
    // Nothing else is open here, so whoever comes could have picked this project. After two days that is no matter.
    w.now += 2 * DAY;
    await w.approve(work.task_id, `reviewer-${place.owner}`);
    const { authorization } = (await w.release<{ authorization: { payload: string } }>(nina, work.task_id))
      .body;
    const { branch } = JSON.parse(atob(authorization.payload)) as { branch: string };
    w.openPull(number, branch, 'nina', {}, place);
    await w.send(nina.key, 'POST', `/v1/tasks/${work.task_id}/submitted`, { pull_request: number });
    w.openPull(number, branch, 'nina', { state: 'merged' }, place);
    w.now += DAY + HOUR;
    await w.service.maintain();
    await w.service.lookAround();
    assert.equal(w.state(work.task_id), 'merged', place.owner);
  };
  const [acme, beta, gamma, delta] = places;
  for (const place of [acme!, delta!, beta!]) await help(place, 7);
  w.now += 31 * DAY;
  await w.service.maintain();
  assert.equal(await known(), false, 'one of the three was in a project that nobody knows');
  await help(gamma!, 7);
  await w.service.maintain();
  assert.equal(await known(), true);
});
