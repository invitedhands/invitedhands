import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Evidence,
  EvidenceSchema,
  POLICY_PATH,
  type RepoEntry,
  type Role,
  TEST_PROFILES,
} from '@invitedhands/protocol';
import { hand, LARGE, named, PLANS, POLICY as WITH_PLANS } from './planned.ts';
import { type Candidate, DAY, decideAgain, HOUR, type Person, policyText, REPO, World } from './world.ts';

/** Projects whose maintainer names the people who may work there. GitHub is made up. */

const PICK = { repositories: [REPO] };
const REVIEWS = ['correctness', 'security', 'test_run'] as const;
const only = (logins: string): string => `volunteers: {only: [${logins}]}\n`;
const OWNERS = ['beta', 'gamma', 'delta'].map((owner) => ({ owner, name: 'gears' }));

/** Enough other projects that chance means something, so that the rules against friends apply. */
async function crowded(policy: string): Promise<World> {
  const w = await World.create({ policy });
  for (const ref of OWNERS) {
    w.addRepo(ref, policyText());
    await w.register(await w.person(ref.owner), ref);
  }
  return w;
}
async function evidence(w: World, { author, digest }: Candidate): Promise<Evidence> {
  const { body } = await w.send(author.key, 'GET', `/v1/evidence/${digest}?repository=acme/widgets`);
  assert.equal((await decideAgain(body)).decision, 'qualified');
  return EvidenceSchema.parse(body);
}
const NOT_ON_IT = /this account is not among them/;
const refusal = async (w: World, by: Person, roles: Role[], over: object = PICK): Promise<string> => {
  const { work, reasons } = await w.claim(by, roles, { profiles: TEST_PROFILES, ...over });
  assert.equal(work, null, by.login);
  return reasons.join(' ');
};

test('only people on the list write and review, and everybody else reads why', async () => {
  const w = await World.create({ policy: policyText(only('Author1, ann, bob, tim')) });
  const eve = await w.person('eve');
  await w.register(eve);
  assert.match(await refusal(w, eve, ['implementer']), NOT_ON_IT);
  const { calls } = w.github;
  assert.match(await refusal(w, eve, ['implementer'], { ...PICK, issue: 1 }), NOT_ON_IT);
  assert.equal(w.github.calls, calls, 'and nobody asks GitHub for that');
  const { task } = await w.candidate();
  assert.match(await refusal(w, eve, [...REVIEWS]), NOT_ON_IT);
  const [ann, bob, tim] = (await w.people('ann', 'bob', 'tim')) as [Person, Person, Person];
  await w.review(ann, 'correctness');
  await w.review(bob, 'security');
  await w.review(tim, 'test_run');
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(w.errors, []);
});

test('the maintainer reads how many people on the list have added the project, and nobody else does', async () => {
  const w = await World.create({ policy: policyText(only('Ann, bob, cat')) });
  const logins = ['maintainer', 'ann', 'bob', 'eve'];
  const [mona, ann, bob, eve] = (await w.people(...logins)) as [Person, Person, Person, Person];
  await w.register(mona);
  const read = (by: Person) =>
    w.send<{ people: unknown; notes: unknown[] }>(by.key, 'GET', '/v1/repos/acme/widgets/private');
  const people = async (): Promise<unknown> => {
    const { status, body } = await read(mona);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.notes, []);
    return body.people;
  };
  assert.deepEqual(await people(), { listed: 3, joined: 0 });
  // Whoever asks for any work has not added this project, and whoever is not on the list does not count.
  await w.claim(ann, ['implementer']);
  await w.claim(eve, ['implementer'], PICK);
  assert.deepEqual(await people(), { listed: 3, joined: 0 });
  await w.claim(ann, ['correctness'], PICK);
  await w.claim(bob, ['correctness'], PICK);
  assert.deepEqual(await people(), { listed: 3, joined: 2 });
  for (const other of [ann, eve]) assert.equal((await read(other)).status, 404, other.login);
  await w.send(bob.key, 'DELETE', '/v1/devices/me');
  assert.deepEqual(await people(), { listed: 3, joined: 1 }, 'somebody left');
  w.now += 29 * DAY;
  w.store.cleanup();
  assert.deepEqual(await people(), { listed: 3, joined: 0 }, 'nobody has asked for four weeks');
});

test('a project cannot be aimed at somebody by writing their name into it', async () => {
  const w = await World.create({ policy: policyText(only('author1, ann')) });
  await w.register(await w.person('author1'));
  const ann = await w.person('ann');
  // They lend their AI to anybody, and did not name this project.
  assert.equal((await w.claim(ann, ['implementer'])).work, null);
  await w.candidate();
  assert.equal((await w.claim(ann, [...REVIEWS])).work, null);
  await w.mustClaim(ann, ['correctness'], PICK);
});

test('people on the list need no chance and no two days, and the evidence says how they came', async () => {
  const w = await crowded(policyText(only('author1, ann, bob, tim')));
  const candidate = await w.candidate();
  const [ann, bob, tim] = (await w.people('ann', 'bob', 'tim')) as [Person, Person, Person];
  await w.review(ann, 'correctness');
  await w.review(bob, 'security');
  await w.review(tim, 'test_run');
  assert.equal(w.state(candidate.task), 'qualified');
  const { freshness } = await evidence(w, candidate);
  assert.match(
    freshness.find(({ id }) => id === 'assignment')!.detail,
    /3 went to somebody the maintainer named/,
  );
});

test('without a list the same people are drawn like everybody else', async () => {
  const w = await crowded(policyText());
  const people = await w.people('ann', 'bob');
  for (const person of people) assert.equal((await w.claim(person, ['security'], PICK)).work, null);
  await w.candidate();
  const answers = [];
  for (const person of people) answers.push(await w.claim(person, ['security'], PICK));
  assert.equal(answers.filter(({ work }) => work !== null).length, 1);
  assert.match(answers.find(({ work }) => !work)!.reasons.join(), /drawn by lot/);
});

test('a list changes nothing about who reviews what: never their own work, and one seat for each person', async () => {
  const w = await crowded(
    policyText(`tasks: {types: [documentation], max_active: 3}\n${only('author1, ann, bob')}`),
  );
  w.addIssue(2);
  const { author } = await w.candidate();
  assert.equal((await w.claim(author, [...REVIEWS], PICK)).work, null);
  assert.equal((await w.claim(await w.person('author1'), [...REVIEWS], PICK)).work, null, 'another computer');
  const ann = await w.person('ann');
  await w.review(ann, 'correctness');
  assert.equal((await w.claim(ann, ['security', 'test_run'], PICK)).work, null);
  assert.equal((await w.claim(await w.person('ann'), ['security', 'test_run'], PICK)).work, null);
});

test('with few people on the list somebody may review the same author again', async () => {
  const policy = policyText(
    `tasks: {types: [documentation], max_active: 3}\n${only('author1, ann, bob, tim')}`,
  ).replace('per_week: 1', 'per_week: 9, max_open_pull_requests: 9');
  const w = await crowded(policy);
  const { author } = await w.candidate();
  const [ann, bob, tim] = (await w.people('ann', 'bob', 'tim')) as [Person, Person, Person];
  for (const issue of [1, 2]) {
    if (issue === 2) {
      w.addIssue(2);
      w.now += HOUR;
      const next = await w.mustClaim(author, ['implementer'], { ...PICK, issue });
      await w.submitCandidate(author, next, await w.changeset('TWO 2'));
    }
    await w.review(ann, 'correctness');
    await w.review(bob, 'security');
    await w.review(tim, 'test_run');
  }
  assert.equal(w.driver.exec(`SELECT COUNT(*) AS n FROM tasks WHERE state = 'qualified'`)[0]!.n, 2);
});

test('whoever has the last look is on the list without being named twice', async () => {
  const quality = 'quality: {trusted_reviewers: [maya, noor], independent_reviews: 1}\n';
  const w = await World.create({ policy: policyText(`${quality}${only('ann, tim')}`) });
  const maya = await w.person('maya');
  await w.register(maya);
  const work = await w.mustClaim(maya, ['implementer'], { ...PICK, issue: 1 });
  await w.submitCandidate(maya, work);
  const [ann, tim, noor, eve] = (await w.people('ann', 'tim', 'noor', 'eve')) as Person[];
  await w.review(ann!, 'security');
  await w.review(tim!, 'test_run');
  assert.match(await refusal(w, eve!, ['final']), NOT_ON_IT);
  await w.review(noor!, 'final');
  assert.equal(w.state(work.task_id), 'qualified');
});

test('checks of pull requests are for the people on the list, but anybody may have written the change', async () => {
  const w = await World.create({ policy: policyText(`checks: {}\n${only('ann, bob, tim')}`) });
  w.github.repo(REPO).issues.clear();
  await w.addPull(7);
  await w.register(await w.person('founder'));
  const [eve, ann, bob, tim] = (await w.people('eve', 'ann', 'bob', 'tim')) as Person[];
  assert.match(await refusal(w, eve!, [...REVIEWS]), NOT_ON_IT);
  assert.equal((await w.claim(ann!, [...REVIEWS])).work, null, 'not without naming the project');
  const { task_id } = await w.review(ann!, 'correctness');
  await w.review(bob!, 'security');
  await w.review(tim!, 'test_run');
  assert.equal(w.state(task_id), 'checked');
  assert.deepEqual(w.errors, []);
});

test('plans are written and read by people on the list', async () => {
  const w = await World.create({ policy: WITH_PLANS + only('paula, ann, bob') });
  w.addIssue(LARGE, {
    labels: ['ai-plan-welcome'],
    label_events: [{ label: 'ai-plan-welcome', actor: 'maintainer', at: w.now - DAY }],
  });
  const [eve, paula, ann, bob] = (await w.people('eve', 'paula', 'ann', 'bob')) as Person[];
  await w.register(eve!);
  assert.match(await refusal(w, eve!, ['implementer'], named(LARGE, PLANS)), NOT_ON_IT);
  assert.equal((await w.claim(paula!, ['implementer'], PLANS)).work, null, 'not without naming the project');
  const work = await w.mustClaim(paula!, ['implementer'], named(LARGE, PLANS));
  await hand(w, paula!, work);
  assert.match(await refusal(w, eve!, ['correctness', 'security']), NOT_ON_IT);
  await w.review(ann!, 'correctness');
  await w.review(bob!, 'security');
  assert.equal(w.state(work.task_id), 'checked');
});

test('the list of projects says that somebody has to be invited, and by whose rules', async () => {
  const w = await crowded(policyText(only('ann')));
  await w.register(await w.person('ann'));
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  const found = Object.fromEntries(body.repositories.map((entry) => [entry.owner, entry.by_invitation]));
  assert.deepEqual(found, { acme: true, beta: false, gamma: false, delta: false });
});

test('somebody who is taken off the list gets nothing more, and work under the old list ends', async () => {
  const w = await World.create({ policy: policyText(only('author1, ann, bob')) });
  const { task } = await w.candidate();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.review(ann, 'correctness');
  w.github.repo(REPO).files[POLICY_PATH] = policyText(only('author1, ann'));
  w.now += 7 * HOUR;
  await w.service.maintain();
  assert.equal((await w.claim(bob, [...REVIEWS], PICK)).work, null);
  assert.equal(w.state(task), 'cancelled');
  assert.match(await refusal(w, bob, ['implementer'], { ...PICK, issue: 1 }), NOT_ON_IT);
});
