import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Evidence,
  EvidenceSchema,
  POLICY_PATH,
  type Policy,
  type Predicate,
  type ResultList,
  type Role,
  type TestRun,
  type Work,
} from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import {
  DAY,
  decideAgain,
  HOUR,
  inWords,
  MINUTE,
  type Person,
  policyText,
  RECIPE,
  REPO,
  ranCommands,
  testRun,
  World,
} from './world.ts';

/** The last look by people whom the maintainer trusts, after everything else has passed. GitHub is made up. */

const named = (logins: string, more = '') => `quality: {trusted_reviewers: [${logins}]${more}}\n`;
const start = (logins: string, more = '') => World.create({ policy: policyText(named(logins, more)) });
const PICK = { repositories: [REPO] };
const WRONG: Partial<Predicate> = {
  verdict: 'fail',
  findings: [{ severity: 'high', category: 'edge_case', path: null, line: null, summary: 'It is wrong.' }],
};

/** Everything but the last look. */
async function others(w: World, prefix = 'other'): Promise<void> {
  for (const role of ['correctness', 'security', 'test_run'] as const)
    await w.review(await w.person(`${prefix}-${role.replace('_', '-')}`), role);
}
const ALL = ['correctness', 'security', 'test_run', 'final'] as const;
const nothing = async (w: World, by: Person, ...roles: Role[]) =>
  assert.equal(
    (await w.claim(by, roles.length > 0 ? roles : [...ALL], PICK)).work,
    null,
    `${by.login} ${roles}`,
  );
const giveBack = (w: World, by: Person, { lease }: Work) =>
  w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
const evidence = async (w: World, author: Person, task: string): Promise<Evidence> => {
  const { candidate_digest } = await w.status(author, task);
  const { body } = await w.send(
    author.key,
    'GET',
    `/v1/evidence/${candidate_digest}?repository=acme/widgets`,
  );
  assert.equal((await decideAgain(body)).decision, 'qualified');
  return EvidenceSchema.parse(body);
};
const assigned = (found: Evidence) => found.freshness.find(({ id }) => id === 'assignment')!.detail;
const checkOf = (found: Evidence) => found.gate.checks.find(({ id }) => id === 'final_check');
const waits = async (w: World, by: Person, task: string) =>
  (await w.status(by, task)).checks.find(({ id }) => id === 'final_check');
const listOf = async (w: World): Promise<ResultList> =>
  (await w.send<ResultList>(null, 'GET', '/v1/repos/acme/widgets/results')).body;
const wantedNow = async (w: World): Promise<number> =>
  (await w.send<{ repositories: { reviews_wanted: number }[] }>(null, 'GET', '/v1/repositories')).body
    .repositories[0]!.reviews_wanted;

test('the last look comes after everything else, and only from somebody whom the maintainer trusts', async () => {
  const w = await start('Maya');
  const { author, task } = await w.candidate();
  const maya = await w.person('maya');
  await nothing(w, maya);
  assert.equal(await waits(w, author, task), undefined);
  const { correct, secure, tester } = await w.reviewers();
  await w.review(correct, 'correctness');
  await w.review(secure, 'security');
  await nothing(w, maya);
  await w.review(tester, 'test_run');

  assert.equal(w.state(task), 'independent_review');
  assert.match((await waits(w, author, task))!.detail, /maintainer trusts/);
  const [entry] = (await listOf(w)).refused;
  assert.deepEqual([entry!.kind, entry!.number, entry!.again_at], ['issue', 1, null]);
  assert.match(inWords(entry!.reason), /waits for the final check by somebody on your list/);
  assert.equal(await wantedNow(w), 0, 'nobody else can help here');
  w.now += 3 * DAY;
  await nothing(w, await w.person('late'));
  await nothing(w, author);

  const work = await w.review(maya, 'final');
  assert.equal(work.task_id, task);
  assert.equal(w.state(task), 'qualified');
  const found = await evidence(w, author, task);
  assert.deepEqual([checkOf(found)?.status, checkOf(found)?.detail], ['pass', 'the last look was for maya']);
  assert.match(assigned(found), /of 4 reviews .* 1 went to somebody the maintainer named/);
  assert.deepEqual((await listOf(w)).refused, []);
  assert.deepEqual(w.errors, []);
});

test('whoever has the last look reads what the author says and which test run counted, and nobody else does', async () => {
  const w = await start('maya');
  const own = testRun({ tool_versions: { node: 'of the author' } });
  const { author, task } = await w.candidate(1, 'author1', {
    summary: 'It was said here first.',
    test_run: own,
  });
  const { correct, secure, tester } = await w.reviewers();
  for (const [by, role] of [
    [correct, 'correctness'],
    [secure, 'security'],
  ] as const)
    assert.equal((await w.review(by, role)).to_check, undefined);
  const counted = testRun({ tool_versions: { node: 'of the tester' } });
  await w.review(tester, 'test_run', { test_run: counted });
  const maya = await w.person('maya');
  const work = await w.mustClaim(maya, ['final'], PICK);
  assert.deepEqual(work.to_check, { summary: 'It was said here first.', test_run: counted });
  for (const { login } of [author, correct, secure, tester])
    assert.ok(!JSON.stringify(work).includes(login), 'and no name');
  assert.deepEqual((await w.mustClaim(maya, ['final'], PICK)).to_check, work.to_check, 'asking again');

  // The next version has its own words.
  await w.submitReview(maya, work, WRONG);
  const again = await w.mustClaim(author, ['implementer'], PICK);
  assert.equal(again.to_check, undefined);
  await w.submitCandidate(author, again, await w.changeset('ZWEI'), { summary: 'Now it is right.' });
  await others(w);
  assert.equal((await w.mustClaim(maya, ['final'], PICK)).to_check?.summary, 'Now it is right.');
  assert.equal(w.state(task), 'independent_review');
});

test('what somebody signed is not kept for the last look after they left', async () => {
  const w = await start('maya');
  await w.candidate();
  await others(w);
  const kept = () => w.driver.exec('SELECT to_check FROM documents')[0]!.to_check;
  assert.match(String(kept()), /"test_run":\{/);
  await w.admin({ action: 'revoke_owner', login: 'other-test-run' });
  assert.equal(kept(), null);
  const maya = await w.person('maya');
  await nothing(w, maya);
  await w.review(await w.person('another'), 'test_run', {
    test_run: testRun({ tool_versions: { node: 'the new one' } }),
  });
  const { to_check } = await w.mustClaim(maya, ['final'], PICK);
  assert.deepEqual(to_check?.test_run?.tool_versions, { node: 'the new one' });
});

test('nobody gets the last look only because a project wrote down their name', async () => {
  const w = await start('maya');
  await w.candidate();
  await others(w);
  const maya = await w.person('maya');
  // They have to name the project as well. Otherwise anybody could aim made-up projects at one person.
  assert.equal((await w.claim(maya, [...ALL])).work, null);
  assert.equal((await w.claim(maya, ['correctness', 'security', 'test_run'], PICK)).work, null);
  await w.mustClaim(maya, ['final'], PICK);
});

test('nobody looks last at their own work, and without anybody else there is no last look', async () => {
  const w = await start('author1, maya', ', final_checks: 2');
  const { author, task } = await w.candidate();
  await others(w);
  await nothing(w, author);
  assert.equal(w.state(task), 'independent_review');
  assert.equal(w.driver.exec('SELECT extra_reviews FROM tasks')[0]!.extra_reviews, '["final"]');
  await w.review(await w.person('maya'), 'final');
  assert.equal(w.state(task), 'qualified');

  // The only person on the list wrote it. One review was enough only together with a last look, so now it takes two.
  const alone = await start('author1', ', independent_reviews: 1');
  const own = await alone.candidate();
  await others(alone);
  assert.equal(alone.state(own.task), 'qualified');
  const found = await evidence(alone, own.author, own.task);
  assert.deepEqual([checkOf(found)?.status, found.attestations.length], ['note', 4]);
});

test('with a last look one volunteer is enough, who looks for safety', async () => {
  const w = await start('maya', ', independent_reviews: 1');
  const { author, task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await nothing(w, correct, 'correctness');
  await w.review(secure, 'security');
  await nothing(w, correct, 'correctness', 'security');
  await w.review(tester, 'test_run');
  await w.review(await w.person('maya'), 'final');
  assert.equal(w.state(task), 'qualified');
  assert.equal((await evidence(w, author, task)).attestations.length, 4);
});

test('two last looks are open at once, and one person cannot do both', async () => {
  const w = await start('maya, noor, omar', ', final_checks: 2');
  const { author, task } = await w.candidate();
  await others(w);
  const [maya, noor, omar] = (await w.people('maya', 'noor', 'omar')) as [Person, Person, Person];
  const first = await w.mustClaim(maya, ['final'], PICK);
  const second = await w.mustClaim(noor, ['final'], PICK);
  await nothing(w, await w.person('maya'), 'final');
  await nothing(w, omar, 'final');
  await w.submitReview(maya, first);
  await nothing(w, maya, 'final');
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await waits(w, author, task))?.status, 'missing');
  await giveBack(w, noor, second);
  await w.review(omar, 'final');
  assert.equal(w.state(task), 'qualified');
  assert.match(checkOf(await evidence(w, author, task))!.detail, /(maya, omar|omar, maya)$/);
});

test('whoever is trusted may take it again after giving it back, letting it expire or finding no answer', async () => {
  const w = await start('maya');
  const { task } = await w.candidate();
  await others(w);
  const maya = await w.person('maya');
  await giveBack(w, maya, await w.mustClaim(maya, ['final'], PICK));
  const slow = await w.mustClaim(maya, ['final'], PICK);
  w.now += HOUR;
  assert.equal((await w.submitReview(maya, slow)).status, 410);
  assert.match((await w.claim(maya, ['final'], PICK)).reasons.join(), /two jobs from there/, 'two in a day');
  w.now += DAY;
  await w.review(maya, 'final', { verdict: 'inconclusive' });
  assert.equal(w.state(task), 'independent_review');
  await w.review(maya, 'final');
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(w.errors, []);
});

test('somebody who finds two of them is not given the one again that they gave back', async () => {
  // Chance would lead to the other one half of the time, so once proves nothing.
  for (let round = 0; round < 6; round++) {
    const w = await World.create({
      policy: policyText(`tasks: {types: [documentation], max_active: 3}\n${named('maya')}`),
    });
    w.addIssue(2);
    const tasks = [(await w.candidate(1)).task, (await w.candidate(2)).task];
    for (const prefix of ['one', 'two']) await others(w, prefix);
    const maya = await w.person('maya');
    const first = await w.mustClaim(maya, ['final'], PICK);
    await giveBack(w, maya, first);
    const second = await w.mustClaim(maya, ['final'], PICK);
    assert.deepEqual([first.task_id, second.task_id].sort(), tasks.sort());
  }
});

test('an objection in the last look sends it back, and then every check starts again', async () => {
  const w = await start('maya');
  const { author, task } = await w.candidate();
  await others(w);
  const maya = await w.person('maya');
  await w.review(maya, 'final', WRONG);
  assert.equal(w.state(task), 'changes_requested');
  w.now += MINUTE;
  const again = await w.mustClaim(author, ['implementer'], PICK);
  assert.match(again.feedback[0]!.summary, /It is wrong/);
  await w.submitCandidate(author, again, await w.changeset('ZWEI'));
  await nothing(w, maya);
  await others(w);
  await w.review(maya, 'final');
  assert.equal(w.state(task), 'qualified');
});

test('an objection whose author was blocked asks for another last look, without a deadlock', async () => {
  const w = await start('maya, noor');
  const { author, task } = await w.candidate();
  await others(w);
  const [maya, noor] = (await w.people('maya', 'noor')) as [Person, Person];
  const work = await w.mustClaim(maya, ['final'], PICK);
  w.github.outage = 'down';
  await w.submitReview(maya, work, { verdict: 'fail' });
  w.github.outage = null;
  await w.admin({ action: 'revoke_owner', login: 'maya' });
  await w.review(noor, 'final');
  // Two people are on the list. Both looks that the gate asks for now can only come from people who still take part.
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await waits(w, author, task))?.status, 'missing');
  await nothing(w, await w.person('eve'));
  await nothing(w, noor);
  assert.deepEqual(w.errors, []);
});

test('when another review is needed again, the last look waits for it', async () => {
  const w = await start('maya');
  const { author, task } = await w.candidate();
  await others(w);
  await w.admin({ action: 'revoke_owner', login: 'other-security' });
  const [maya, ann] = (await w.people('maya', 'ann')) as [Person, Person];
  await nothing(w, maya);
  assert.equal(await waits(w, author, task), undefined);
  const work = await w.mustClaim(ann, ['security'], PICK);
  await nothing(w, maya);
  await w.submitReview(ann, work);
  await w.review(maya, 'final');
  assert.equal(w.state(task), 'qualified');
});

test('a dispute about the tests is settled first', async () => {
  const plan = `quality: {test_profile: custom, trusted_reviewers: [maya]}
test_plan: {image: 'docker.io/library/debian:12@sha256:${'1'.repeat(64)}', tests: ['make test', 'make slow']}
`;
  const w = await World.create({ policy: policyText(plan) });
  const profiles = { profiles: ['custom'], ...PICK };
  const people = await w.people('author', 'ann', 'bob', 'maya', 'one', 'two');
  const [author, ann, bob, maya, one, two] = people as Person[];
  await w.register(author!);
  const work = await w.mustClaim(author!, ['implementer'], { ...profiles, issue: 1 });
  const ran = (policy: Policy, slow: 'pass' | 'fail'): { test_run: TestRun } => ({
    test_run: ranCommands(policy, { 'make slow': [slow, slow] }),
  });
  await w.submitCandidate(author!, work, undefined, ran(work.task.policy, 'pass'));
  await w.review(ann!, 'correctness');
  await w.review(bob!, 'security');
  await w.submitReview(one!, await w.mustClaim(one!, ['test_run'], profiles), ran(work.task.policy, 'fail'));
  assert.equal(w.state(work.task_id), 'independent_review', 'the author saw something else');
  await nothing(w, maya!);
  await w.submitReview(two!, await w.mustClaim(two!, ['test_run'], profiles), ran(work.task.policy, 'pass'));
  await w.review(maya!, 'final');
  assert.equal(w.state(work.task_id), 'qualified');
  assert.deepEqual(w.errors, []);
});

test('a last look that stops counting opens its seat again, once and only for people on the list', async () => {
  const old = `sha256:${'7'.repeat(64)}`;
  for (const why of ['another name', 'another setup']) {
    const w = await World.create({
      policy: policyText(named('maya, noor, omar', ', final_checks: 2')),
      recipes: [RECIPE, old],
    });
    const { task } = await w.candidate();
    await others(w);
    const [maya, noor, omar] = (await w.people('maya', 'noor', 'omar')) as [Person, Person, Person];
    await w.review(maya, 'final', why === 'another setup' ? { recipe_digest: old } : {});
    // What happens when an account enrols another computer under its new name, or the operator withdraws a setup.
    if (why === 'another name') w.driver.exec(`UPDATE devices SET login = 'maya-new' WHERE login = 'maya'`);
    else (w.config.approved_recipes as string[]).pop();
    await w.review(noor, 'final');
    assert.equal(w.state(task), 'independent_review', why);
    const seats = () => w.driver.exec('SELECT extra_reviews FROM tasks')[0]!.extra_reviews;
    for (let n = 0; n < 3; n++) {
      w.now += 7 * HOUR;
      await w.service.maintain();
      await nothing(w, await w.person(`late${n}`));
      await nothing(w, noor);
    }
    assert.equal(seats(), '["final","final"]', 'not one more with every look');
    await w.review(omar, 'final');
    assert.equal(w.state(task), 'qualified', why);
    assert.deepEqual(w.errors, []);
  }
});

test('naming the project and knowing the author do not count against the last look', async () => {
  const refs = ['beta', 'gamma', 'delta'].map((owner) => ({ owner, name: 'gears' }));
  const policy = policyText(`tasks: {types: [documentation], max_active: 3}\n${named('maya')}`).replace(
    'per_week: 1',
    'per_week: 9, max_open_pull_requests: 9',
  );
  const w = await World.create({ policy });
  for (const ref of refs) {
    w.addRepo(ref, policyText());
    await w.register(await w.person(ref.owner), ref);
  }
  const { author } = await w.candidate();
  const maya = await w.person('maya');
  for (const issue of [1, 2]) {
    if (issue === 2) {
      w.addIssue(2);
      w.now += DAY;
      const next = await w.mustClaim(author, ['implementer'], { ...PICK, issue });
      await w.submitCandidate(author, next, await w.changeset('TWO 2'));
    }
    w.now += 2 * DAY;
    await others(w, `round${issue}`);
    await w.review(maya, 'final');
  }
  assert.equal(w.driver.exec(`SELECT COUNT(*) AS n FROM tasks WHERE state = 'qualified'`)[0]!.n, 2);
});

test('checks of pull requests have a last look, too, but never by whoever wrote them', async () => {
  const policy = policyText(`checks: {}\n${named('maya, noor')}`);
  const w = await World.create({ policy });
  w.github.repo(REPO).issues.clear();
  const [maya, noor] = (await w.people('maya', 'noor')) as [Person, Person];
  const [row] = w.driver.exec(`SELECT owner FROM devices WHERE login = 'maya'`);
  // The account had another name when it opened the pull request.
  const id = Number(String(row!.owner).split(':')[1]);
  await w.addPull(7, { author: { login: 'old-name', id, is_bot: false } });
  await w.register(await w.person('founder'));
  await others(w);
  const [entry] = (await listOf(w)).results;
  assert.equal(entry!.result, 'in_progress');
  assert.match(entry!.reason!, /waits for the final check by somebody on your list/);
  await nothing(w, maya);
  const { task_id, to_check } = await w.review(noor, 'final');
  assert.equal(to_check?.summary, null, 'nobody here wrote it');
  assert.ok(to_check?.test_run);
  assert.equal(w.state(task_id), 'checked');
  assert.deepEqual(w.errors, []);

  const alone = await World.create({ policy: policyText(`checks: {}\n${named('maya')}`) });
  alone.github.repo(REPO).issues.clear();
  await alone.addPull(7, { author: { login: 'Maya', is_bot: false } });
  await alone.register(await alone.person('founder'));
  await others(alone);
  assert.equal((await listOf(alone)).results[0]!.result, 'no_objection');
});

test('a list that nobody on it answers can be changed, and the issue is free again', async () => {
  const w = await start('gone');
  const { task } = await w.candidate();
  await others(w);
  w.github.repo(REPO).files[POLICY_PATH] = policyText(named('maya'));
  w.now += 7 * HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'cancelled');
  await w.mustClaim(await w.person('fresh'), ['implementer'], { ...PICK, issue: 1 });
});

test('every time somebody takes the same seat again counts', async () => {
  // In a project of their own name, so that the limit for one project does not come first.
  const w = await start('acme');
  const { task } = await w.candidate();
  await others(w);
  const acme = await w.person('acme');
  for (let n = 0; n < LIMITS.declinesPerDay; n++)
    await giveBack(w, acme, await w.mustClaim(acme, ['final'], PICK));
  const { reasons } = await w.claim(acme, ['final'], PICK);
  assert.match(reasons.join(), /Too many reviews were given back/);
  assert.equal(w.state(task), 'independent_review');
  const { body } = await w.send<{ participation: unknown[] }>(acme.key, 'GET', '/v1/devices/me');
  assert.equal(body.participation.length, LIMITS.declinesPerDay);
});
