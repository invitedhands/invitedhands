import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProjectsToLookAt, ReviewRole, Role, Said, Work } from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import { DAY, HOUR, inWords, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/** Jobs that nobody should get again, and the projects that stop because of them. */

const MANY = policyText('tasks: {types: [documentation], max_active: 9}\nchecks: {}\n').replace(
  'per_week: 1',
  'per_week: 9',
);
const LIST = '/v1/repos/acme/widgets/results';
const SAID =
  /^The assistant of a volunteer could not work on this, so nobody else gets it\. That can be a mistake/;
const PAUSED = /^This project is paused here until the operator has looked at it, and for a week at most\.$/;

const messageOf = (body: Record<string, unknown>): string => (body.error as { message: string }).message;

async function start(issues = 1): Promise<World> {
  const w = await World.create({ policy: MANY });
  for (let number = 2; number <= issues; number++) w.addIssue(number);
  await w.register(await w.person('founder'));
  return w;
}

async function giveBack(w: World, by: Person, { lease }: Work, reason: string | null): Promise<void> {
  const body = { fence: lease.fence, ...(reason === null ? {} : { reason }) };
  const answer = await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, body);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}
/** Takes one job and gives it back for this reason. */
async function report(
  w: World,
  by: Person,
  issue: number,
  { roles = ['implementer'] as Role[], reason = 'provider_refused' as string | null, ref = REPO } = {},
): Promise<Work> {
  const work = await w.mustClaim(by, roles, { repositories: [ref], ...(issue ? { issue } : {}) });
  await giveBack(w, by, work, reason);
  return work;
}
const review = (role: ReviewRole, reason: string | null = 'provider_refused') => ({ roles: [role], reason });
const refusedNow = async (w: World) =>
  (
    await w.send<{ refused: { number: number; reason: Said; again_at: null }[] }>(null, 'GET', LIST)
  ).body.refused.map((entry) => ({ ...entry, reason: inWords(entry.reason) }));
const isListed = async (w: World): Promise<boolean> =>
  (await w.send<{ repositories: unknown[] }>(null, 'GET', '/v1/repositories')).body.repositories.length > 0;
const toLookAt = async (w: World): Promise<ProjectsToLookAt['projects']> =>
  ((await w.admin({ action: 'projects_to_look_at' })) as ProjectsToLookAt).projects;

test('a job that a provider refused goes to nobody else until the maintainer approves it again', async () => {
  const w = await start();
  const [ann, ben] = await w.people('ann', 'ben');
  const { task_id } = await report(w, ann!, 1);
  assert.equal(w.state(task_id), 'cancelled');
  assert.equal((await w.claim(ben!, ['implementer'])).work, null);

  const [entry, ...others] = await refusedNow(w);
  assert.deepEqual([entry?.number, entry?.again_at, others], [1, null, []]);
  assert.match(entry!.reason, SAID);
  assert.doesNotMatch(entry!.reason, /ann|provider|refus/i, 'it blames nobody');

  w.now += HOUR;
  w.reapprove(1);
  for (const login of ['cleo', 'dora']) await report(w, await w.person(login), 1, { reason: null });
  assert.equal((await w.claim(ben!, ['implementer'], { repositories: [REPO], issue: 1 })).work, null);
  assert.match((await refusedNow(w))[0]!.reason, /^Volunteers tried it already/, 'that was another approval');
});

const TESTS = { reason: 'tests_do_not_work' };
const ONE_FAILED = /^Your tests did not work on the computer of a volunteer, .* Others can still try it\./;
const NOBODY_ELSE = /^Your tests did not work for volunteers, .* nobody else gets it\./;
const listed = async (w: World): Promise<[number, string, null][]> =>
  (await refusedNow(w)).map(({ number, reason, again_at }) => [number, reason, again_at]);

test('tests that do not work without any change: the maintainer reads it at once, and two people end it', async () => {
  const w = await start(2);
  const [ann, ben, cleo] = await w.experienced('ann', 'ben', 'cleo');
  const { task_id } = await report(w, ann!, 1, TESTS);
  assert.equal(w.state(task_id), 'eligible', 'it can be the computer of this person');
  const [[number, said, again_at]] = (await listed(w)) as [[number, string, null]];
  assert.deepEqual([number, again_at], [1, null]);
  assert.match(said, ONE_FAILED);
  assert.doesNotMatch(said, /ann/);

  // The same person with a second computer is no second person.
  const second = await w.person('ann');
  assert.equal((await w.claim(second, ['implementer'], { repositories: [REPO], issue: 1 })).work, null);

  await report(w, ben!, 1, TESTS);
  assert.equal(w.state(task_id), 'cancelled');
  assert.match((await listed(w))[0]![1], NOBODY_ELSE);
  const named = { repositories: [REPO], issue: 1 };
  assert.equal((await w.claim(cleo!, ['implementer'], named)).work, null);
  // It says nothing about what the project does to volunteers.
  assert.equal(await isListed(w), true);
  assert.deepEqual(await toLookAt(w), []);
  await w.mustClaim(cleo!, ['implementer'], { repositories: [REPO], issue: 2 });

  // The maintainer repairs them and approves it again, so nothing of before counts any more.
  w.now += HOUR;
  w.reapprove(1);
  assert.equal(w.state((await report(w, await w.person('dora'), 1, TESTS)).task_id), 'eligible');
  assert.match((await listed(w))[0]![1], ONE_FAILED);
});

test('whoever only runs the tests reports the same, and a run that gives a result ends the doubt', async () => {
  const w = await start();
  const { task } = await w.candidate(1, 'author', { test_run: null });
  await report(w, await w.person('one'), 0, { roles: ['test_run'], ...TESTS });
  assert.match((await listed(w))[0]![1], ONE_FAILED);
  const tester = await w.person('two');
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.deepEqual(await listed(w), []);
  assert.equal(w.count('given_back'), 0);

  const other = await start();
  const second = await other.candidate(1, 'author', { test_run: null });
  // Two accounts that never finished anything would be too cheap for ending the work of somebody else.
  for (const by of await other.people('new-1', 'new-2'))
    await report(other, by, 0, { roles: ['test_run'], ...TESTS });
  assert.equal(other.state(second.task), 'independent_review');
  assert.match((await listed(other))[0]![1], ONE_FAILED, 'the maintainer reads it all the same');
  const [one, two] = await other.experienced('one', 'two');
  await report(other, one!, 0, { roles: ['test_run'], ...TESTS });
  assert.equal(other.state(second.task), 'independent_review');
  await report(other, two!, 0, { roles: ['test_run'], ...TESTS });
  assert.equal(other.state(second.task), 'cancelled');
  assert.match((await listed(other))[0]![1], NOBODY_ELSE);
  assert.equal(w.state(task), 'independent_review');
});

test('nobody can say that the tests never work about a change whose author signed their result', async () => {
  const w = await start();
  const { task } = await w.candidate();
  await report(w, await w.person('one'), 0, { roles: ['test_run'], ...TESTS });
  await report(w, await w.person('two'), 0, { roles: ['test_run'], ...TESTS });
  assert.equal(w.state(task), 'independent_review');
  assert.deepEqual(await listed(w), []);
  const tester = await w.person('three');
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run'], { repositories: [REPO] }));

  // Nobody has run them for a pull request that exists already, so there the reports count.
  await w.addPull(21);
  w.now += 11 * MINUTE;
  const [four, five] = await w.experienced('four', 'five');
  const { task_id } = await report(w, four!, 0, { roles: ['test_run'], ...TESTS });
  assert.match((await listed(w))[0]![1], ONE_FAILED);
  await report(w, five!, 0, { roles: ['test_run'], ...TESTS });
  assert.equal(w.state(task_id), 'cancelled');
});

test('such a report counts only where somebody has to run tests, and never replaces a heavier one', async () => {
  const w = await start(2);
  await w.candidate();
  const [ann, ben] = await w.people('ann', 'ben');
  await report(w, ann!, 0, { roles: ['security'], ...TESTS });
  assert.deepEqual(await listed(w), [], 'a reviewer runs nothing');
  await report(w, ben!, 2);
  w.now += HOUR;
  w.reapprove(2);
  await report(w, ben!, 2, TESTS);
  const [row] = w.driver.exec('SELECT reason, about_project FROM given_back');
  assert.deepEqual({ ...row }, { reason: 'provider_refused', about_project: 1 });

  for (const setting of ['test_profile: docs-only', 'require_independent_test_run: false']) {
    const own = await World.create({ policy: policyText(`quality: {${setting}}\n`) });
    await own.register(await own.person('founder'));
    await report(own, await own.person('ann'), 1, TESTS);
    assert.equal(own.count('given_back'), 0, setting);
  }
});

test('without a reason somebody else gets the job, as before', async () => {
  const w = await start();
  const [ann, ben] = await w.people('ann', 'ben');
  await report(w, ann!, 1, { reason: null });
  const work = await w.mustClaim(ben!, ['implementer'], { repositories: [REPO], issue: 1 });
  // This one is only for the review of a whole goal.
  await w.submitCandidate(ben!, work);
  const { task_id } = await report(w, await w.person('cleo'), 0, review('security', 'whole_unreadable'));
  assert.equal(w.state(task_id), 'independent_review');
  assert.equal(w.count('given_back'), 0);
});

test('a version that a provider refuses to read is gone, and only when that does not help, the issue ends', async () => {
  const w = await start();
  const { task } = await w.candidate();
  const [rita, sam, tom] = await w.people('rita', 'sam', 'tom');
  await report(w, rita!, 0, review('security', 'suspicious_project'));
  assert.equal(w.state(task), 'changes_requested', 'the version can be the cause as well as the issue');
  assert.deepEqual(await refusedNow(w), []);
  assert.equal((await w.claim(sam!, ['correctness', 'security'])).work, null);

  const next = await report(w, tom!, 1);
  assert.deepEqual([next.task_id, next.candidate, next.feedback], [task, null, []]);
  assert.equal(w.state(task), 'cancelled');
  assert.match((await refusedNow(w))[0]!.reason, SAID);
});

test('one person ends one job of a project and never more', async () => {
  const w = await start(3);
  const [ann, ben] = await w.people('ann', 'ben');
  await report(w, ann!, 1);
  const { task_id } = await report(w, ann!, 2);
  assert.equal(w.state(task_id), 'eligible', 'the second one was only given back');
  await w.mustClaim(ben!, ['implementer'], { repositories: [REPO], issue: 2 });
  assert.equal(await isListed(w), true);
  assert.equal(w.count('given_back'), 1);
  // A month later it counts again, and is still the word of one person.
  w.now += 31 * DAY;
  await w.register(ann!);
  assert.equal(w.state((await report(w, ann!, 3)).task_id), 'cancelled');
  assert.equal(await isListed(w), true);
  assert.equal(w.count('given_back'), 2);
});

test('one person ends only so many jobs a month in all projects together', async () => {
  const w = await start();
  const [ann] = await w.people('ann');
  const states: string[] = [];
  for (let number = 0; number <= LIMITS.reportsPerOwner; number++) {
    const ref = { owner: `owner-${number}`, name: 'thing' };
    w.addRepo(ref, MANY);
    w.addIssue(1, {}, ref);
    await w.register(ann!, ref);
    states.push(w.state((await report(w, ann!, 1, { ref })).task_id));
    w.now += DAY;
  }
  assert.deepEqual(states, [...Array(LIMITS.reportsPerOwner).fill('cancelled'), 'eligible']);
});

test('a second person stops the project for everybody until the operator has looked', async () => {
  const w = await start(4);
  const [ann, ben, cleo] = await w.experienced('ann', 'ben', 'cleo');
  const running = await w.mustClaim(cleo!, ['implementer'], { repositories: [REPO], issue: 3 });
  await report(w, ann!, 1);
  assert.equal(await isListed(w), true);
  assert.deepEqual(
    (await toLookAt(w)).map(({ stopped, refused }) => [stopped, refused]),
    [[false, 1]],
  );
  await report(w, ben!, 2, { reason: 'suspicious_project' });

  assert.equal(await isListed(w), false);
  assert.equal(w.state(running.task_id), 'cancelled');
  const { id, fence } = running.lease;
  assert.equal((await w.send(cleo!.key, 'POST', `/v1/leases/${id}/renew`, { fence })).status, 410);
  assert.equal((await w.claim(cleo!, ['implementer'])).work, null);
  for (const answer of [
    await w.send(cleo!.key, 'POST', '/v1/repositories', REPO),
    await w.send(null, 'GET', LIST),
  ]) {
    assert.equal(answer.status, 403);
    assert.match(messageOf(answer.body), PAUSED);
  }

  const since = w.now - 30 * DAY;
  assert.deepEqual(await toLookAt(w), [
    { repository: REPO, stopped: true, refused: 1, suspicious: 1, given_back: 2, since },
  ]);
  // The operator has looked, and what was said before is settled.
  await w.admin({ action: 'block_repository', repository: REPO, blocked: false });
  assert.deepEqual(
    (await toLookAt(w)).map(({ stopped }) => stopped),
    [],
  );
  await w.register(cleo!);
  await report(w, cleo!, 4);
  assert.equal(await isListed(w), true, 'one more report is again only one');
  assert.deepEqual(
    (await toLookAt(w)).map(({ stopped, refused }) => [stopped, refused]),
    [[false, 1]],
  );
});

test('a stop ends by itself after a week, and the same people cannot repeat it', async () => {
  const w = await start(8);
  const [ann, ben, cleo] = await w.experienced('ann', 'ben', 'cleo');
  await report(w, ann!, 1);
  await report(w, ben!, 2);
  w.now += 7 * DAY - MINUTE;
  w.store.cleanup();
  assert.equal(await isListed(w), false);
  w.now += 2 * MINUTE;
  w.store.cleanup();
  // It comes back by itself, for whoever works on whatever there is.
  await w.mustClaim(cleo!, ['implementer']);
  assert.equal(await isListed(w), true);
  // The operator has not looked yet, so it is still on their list.
  assert.deepEqual(
    (await toLookAt(w)).map(({ stopped, refused }) => [stopped, refused]),
    [[false, 2]],
  );

  // A month later both may end one job again. That is all.
  w.now += 31 * DAY;
  await w.register(cleo!);
  const [again] = await w.experienced('ann');
  await report(w, again!, 3);
  await report(w, ben!, 4);
  assert.equal(await isListed(w), true);
  const [eva] = await w.experienced('eva');
  await report(w, eva!, 5);
  assert.equal(await isListed(w), true, 'one of two others');
});

test('two accounts that never finished anything end one job each and not the project', async () => {
  const w = await start(4);
  for (const [index, by] of (await w.people('new-1', 'new-2')).entries()) {
    assert.equal(w.state((await report(w, by, index + 1)).task_id), 'cancelled');
  }
  assert.equal(await isListed(w), true);
  const [ann] = await w.experienced('ann');
  await report(w, ann!, 3);
  assert.equal(await isListed(w), true, 'only the third report counts');
});

test('one change or one review is enough for a word that counts', async () => {
  const w = await start(4);
  const ann = (await w.candidate(1, 'ann')).author;
  const ben = await w.person('ben');
  await w.submitReview(ben, await w.mustClaim(ben, ['correctness']));
  await report(w, ann, 2);
  assert.equal(await isListed(w), true);
  await report(w, ben, 3);
  assert.equal(await isListed(w), false);
});

test('what somebody does in a project of their own or in one with a list says nothing elsewhere', async () => {
  const w = await start(4);
  const people = await w.people('ann', 'ben');
  const own = [
    { ref: { owner: 'Ann', name: 'thing' }, policy: MANY },
    { ref: { owner: 'team', name: 'thing' }, policy: `${MANY}volunteers: {only: [ben]}\n` },
  ];
  for (const [index, { ref, policy }] of own.entries()) {
    const by = people[index]!;
    w.addRepo(ref, policy);
    for (const number of [1, 2, 3, 4, 5]) w.addIssue(number, {}, ref);
    await w.register(by, ref);
    const work = await w.mustClaim(by, ['implementer'], { repositories: [ref], issue: 5 });
    assert.equal((await w.submitCandidate(by, work, await w.changeset('TWO 5'))).status, 200);
  }
  // Anybody can set up such a project, so this makes nobody's word count.
  for (const [index, by] of people.entries()) await report(w, by, index + 1);
  assert.equal(await isListed(w), true);
  // On the other hand they may start and give up there what they like.
  w.now += HOUR;
  for (const [index, { ref }] of own.entries()) {
    for (const issue of [1, 2, 3]) await report(w, people[index]!, issue, { ref, reason: null });
    await report(w, people[index]!, index + 3, { reason: null });
  }
});

test('whoever gives back jobs of three people in a row gets one a day until they finish one', async () => {
  const w = await start(9);
  const [ann] = await w.people('ann');
  const others = ['beta', 'gamma'].map((owner) => ({ owner, name: 'things' }));
  for (const ref of others) {
    w.addRepo(ref, MANY);
    for (const number of [1, 2]) w.addIssue(number, {}, ref);
    await w.register(ann!, ref);
  }
  for (const ref of [REPO, ...others]) {
    await report(w, ann!, 1, { ref, reason: null });
    w.now += MINUTE;
  }
  const refused = await w.claim(ann!, ['implementer', 'correctness']);
  assert.equal(refused.work, null);
  assert.match(
    refused.reasons[0]!,
    /^This account gave back its last jobs .* one a day until it finishes one\.$/,
  );
  assert.equal(refused.retry_after_s, (DAY - MINUTE) / 1000);

  w.now += DAY;
  await w.register(ann!);
  await report(w, ann!, 4, { reason: null });
  w.now += HOUR;
  assert.equal((await w.claim(ann!, ['implementer'])).work, null);
  w.now += DAY;
  await w.register(ann!);
  const work = await w.mustClaim(ann!, ['implementer'], { repositories: [REPO], issue: 5 });
  assert.equal(
    (await w.submitCandidate(ann!, work, await w.changeset('TWO 5'))).body.state,
    'independent_review',
  );
  // From here on it counts anew. A change that the automatic checks refuse is no result.
  w.now += MINUTE;
  for (const ref of others) await report(w, ann!, 2, { ref, reason: null });
  const last = await w.mustClaim(ann!, ['implementer'], { repositories: [REPO], issue: 8 });
  const elsewhere = await w.changeset('TWO 8', { baseline_commit: 'c'.repeat(40) });
  assert.equal((await w.submitCandidate(ann!, last, elsewhere)).body.state, 'rejected');
  assert.equal((await w.claim(ann!, ['implementer'])).work, null);
});

test('a project that the operator keeps out is no longer one to look at', async () => {
  const w = await start(2);
  const [ann, ben] = await w.people('ann', 'ben');
  await report(w, ann!, 1);
  await report(w, ben!, 2);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.deepEqual(
    (await toLookAt(w)).map(({ stopped }) => stopped),
    [false],
  );
  const answer = await w.send(ann!.key, 'POST', '/v1/repositories', REPO);
  assert.match(messageOf(answer.body), /operator does not accept/);
});

test('whoever wrote a change cannot stop the project with it', async () => {
  const w = await start(4);
  const mallory = (await w.candidate(1, 'mallory')).author;
  const [rita, sam, tom] = await w.experienced('rita', 'sam', 'tom');
  await report(w, rita!, 0, review('correctness'));
  await report(w, mallory, 2);
  assert.equal(await isListed(w), true, 'one of the two wrote what the other could not read');

  // A second change by the same author that nobody can read is still about the author.
  const again = await w.mustClaim(mallory, ['implementer'], { repositories: [REPO], issue: 3 });
  assert.equal((await w.submitCandidate(mallory, again, await w.changeset('TWO 3'))).status, 200);
  await report(w, sam!, 0, review('correctness'));
  assert.equal(await isListed(w), true);

  await report(w, tom!, 4);
  assert.equal(await isListed(w), false, 'nobody of them had a hand in this one');
});

test('a correction that nobody can work on says nothing about the project', async () => {
  const w = await start(2);
  const { author, task } = await w.candidate();
  const [rita, sam] = await w.people('rita', 'sam');
  await w.submitReview(rita!, await w.mustClaim(rita!, ['correctness']), { verdict: 'fail' });
  await w.restOfRound(task);
  // The words of the objection can be what the provider refused, so the next one does not get them.
  assert.equal((await report(w, author, 0)).task_id, task);
  const next = await w.mustClaim(await w.person('tom'), ['implementer'], { repositories: [REPO], issue: 1 });
  assert.deepEqual([next.task_id, next.candidate, next.feedback], [task, null, []]);
  await report(w, sam!, 2);
  assert.equal(await isListed(w), true);
});

test('pull requests of others end their own check and do not stop the project', async () => {
  const w = await World.create({ policy: MANY });
  w.github.repo(REPO).issues.clear();
  for (const number of [71, 72])
    await w.addPull(number, { author: { login: `dana-${number}`, is_bot: false } });
  await w.register(await w.person('founder'));
  for (const login of ['ann', 'ben']) await report(w, await w.person(login), 0, review('correctness'));
  assert.equal(await isListed(w), true);
  assert.equal((await w.claim(await w.person('cleo'), ['correctness'])).work, null);
  const refused = await refusedNow(w);
  assert.deepEqual(refused.map(({ number }) => number).sort(), [71, 72]);
  assert.match(refused[0]!.reason, SAID);
});

test('the maintainer reads how many reviews of a change ended without an answer', async () => {
  const w = await World.create({ policy: MANY });
  w.github.repo(REPO).issues.clear();
  await w.addPull(71);
  await w.register(await w.person('founder'));
  const notes = async () =>
    (await w.send<{ results: { notes: string[] }[] }>(null, 'GET', LIST)).body.results[0]!.notes.join();
  const finish = async (prefix: string) => {
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      const by = await w.person(`${prefix}-${role.replace('_', '-')}`);
      await w.submitReview(by, await w.mustClaim(by, [role]));
    }
  };
  for (const by of await w.people('one', 'two')) await report(w, by, 0, review('security', null));
  await finish('first');
  assert.doesNotMatch(await notes(), /without an answer/, 'two are nothing special');

  await w.addPull(71, {
    head_commit: 'd'.repeat(40),
    snapshot: { label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: w.now }] },
  });
  w.now += 2 * HOUR;
  for (const by of await w.people('three', 'four')) await report(w, by, 0, review('security', null));
  await w.mustClaim(await w.person('five'), ['security']);
  w.now += HOUR;
  await finish('second');
  assert.match(await notes(), /^3 reviews of this change were begun and ended without an answer\./);

  // After a correction it is another change.
  const own = await start();
  const { author, task } = await own.candidate();
  const count = () => own.driver.exec('SELECT unanswered FROM tasks WHERE id = ?', task)[0]!.unanswered;
  await report(own, await own.person('one'), 0, review('security', null));
  assert.equal(count(), 1);
  const rita = await own.person('rita');
  await own.submitReview(rita, await own.mustClaim(rita, ['correctness']), { verdict: 'fail' });
  await own.restOfRound(task);
  const again = await own.mustClaim(author, ['implementer']);
  assert.equal((await own.submitCandidate(author, again, await own.changeset('THREE'))).status, 200);
  assert.equal(count(), 0);
});

test('the operator also sees where many people give work back, and nobody else sees it', async () => {
  const w = await start(LIMITS.givenBackOften);
  for (let number = 1; number <= LIMITS.givenBackOften; number++) {
    assert.deepEqual(await toLookAt(w), []);
    await report(w, await w.person(`volunteer-${number}`), number, { reason: null });
  }
  const [project, ...others] = await toLookAt(w);
  assert.deepEqual([project?.stopped, project?.refused, project?.given_back], [false, 0, 5]);
  assert.deepEqual(others, []);

  // The stopped ones come first, whatever happens elsewhere.
  const names = ['quiet', 'stopped', 'refused'];
  for (const name of names) {
    w.addRepo({ owner: 'acme', name }, MANY);
    for (const number of [1, 2]) w.addIssue(number, {}, { owner: 'acme', name });
    await w.register(await w.person(`owner-of-${name}`), { owner: 'acme', name });
  }
  for (const [issue, name] of [
    [1, 'refused'],
    [1, 'stopped'],
    [2, 'stopped'],
  ] as const) {
    const reporter = await w.person(`reporter-${name}-${issue}`);
    await report(w, reporter, issue, { ref: { owner: 'acme', name } });
  }
  assert.deepEqual(
    (await toLookAt(w)).map(({ repository }) => repository.name),
    ['stopped', 'refused', 'widgets'],
  );
  const ann = await w.person('ann');
  assert.equal((await w.send(ann.key, 'POST', '/v1/admin', { action: 'projects_to_look_at' })).status, 403);
});

test('reports are in the export, go with a blocked account and end after 90 days', async () => {
  const w = await start(2);
  const [ann, ben] = await w.people('ann', 'ben');
  await report(w, ann!, 1);
  const own = await w.send<{ given_back: unknown[] }>(ann!.key, 'GET', '/v1/devices/me');
  assert.deepEqual(own.body.given_back, [
    { repo: 'acme/widgets', number: 1, at: w.now, reason: 'provider_refused' },
  ]);
  await w.admin({ action: 'revoke_owner', login: 'ann' });
  assert.equal(w.count('given_back'), 0);
  await report(w, ben!, 2);
  assert.equal(await isListed(w), true, 'a blocked account no longer counts');
  w.now += 91 * DAY;
  w.store.cleanup();
  assert.equal(w.count('given_back'), 0);
});
