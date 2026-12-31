import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UpstreamError } from '@invitedhands/github';
import {
  buildFileChange,
  type Changeset,
  EvidenceSchema,
  type Predicate,
  type RepoEntry,
  type ResultList,
  URI,
  type Work,
} from '@invitedhands/protocol';
import { DAY, HEAD, HOUR, type Person, policyText, REPO, ranCommands, World } from './world.ts';

/** Most people have no container program. They write and review, and somebody who has one runs the tests. */

const CUSTOM = `version: 1
enabled: true
tasks: {types: [improvement, bugfix], max_active: 3}
quality: {test_profile: custom}
submission: {mode: verified_only}
test_plan:
  image: docker.io/library/golang:1.25@sha256:${'2'.repeat(64)}
  tests: [go test ./...]
`;
/** No test settings at all, although code is changed. */
const OWN_CI = `version: 1
enabled: true
tasks: {types: [improvement, bugfix], max_active: 3}
quality: {require_independent_test_run: false}
submission: {mode: verified_only}
checks: {}
`;
const NO_PROGRAM = { profiles: [] };
const TESTER = { profiles: ['docs-only', 'custom'] };
/** What the client sends for an author who chose not to run tests. */
const RAN_NOTHING: Partial<Predicate> = {
  issue_reproduced: 'not_attempted',
  summary: 'Trim is shorter now. The author ran no tests.',
};

async function start(policy = CUSTOM, label = 'enhancement'): Promise<World> {
  const w = await World.create({ policy });
  w.addIssue(1, { labels: ['ai-contribution-welcome', label] });
  w.github.repo(REPO).files['slug.go'] = 'package slug\n';
  await w.register(await w.person('founder'));
  return w;
}
const change = async (comment = 'shorter'): Promise<Changeset> => ({
  schema: URI.candidate,
  baseline_commit: HEAD,
  files: [
    (await buildFileChange('slug.go', 'package slug\n', `package slug\n// ${comment}\n`))!,
    (await buildFileChange('slug_test.go', null, `package slug\n// ${comment}\n`))!,
  ],
});
/** Somebody without a container program writes a change. */
async function written(w: World, over: Partial<Predicate> = RAN_NOTHING): Promise<[Person, Work]> {
  const author = await w.person('author');
  const work = await w.mustClaim(author, ['implementer'], NO_PROGRAM);
  const answer = await w.submitCandidate(author, work, await change(), over);
  assert.equal(answer.body.state, 'independent_review', JSON.stringify(answer.body));
  return [author, work];
}
/** What the tests of the project say after the change, and with only the new test. */
async function tested(
  w: World,
  name: string,
  candidate: 'pass' | 'fail' = 'pass',
  tests_only?: 'fail',
): Promise<void> {
  const person = await w.person(name);
  const work = await w.mustClaim(person, ['test_run'], TESTER);
  const test_run = ranCommands(work.task.policy, { 'go test ./...': ['pass', candidate, tests_only] });
  const answer = await w.submitReview(person, work, { test_run });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}
const reviewer = async (w: World, name: string) =>
  w.claim(await w.person(name), ['correctness', 'security'], NO_PROGRAM);
async function reviewed(w: World, name: string): Promise<void> {
  const person = await w.person(name);
  const work = await w.mustClaim(person, ['correctness', 'security'], NO_PROGRAM);
  assert.equal((await w.submitReview(person, work)).status, 200);
}
const entry = async (w: World): Promise<RepoEntry> =>
  (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories[0]!;
/** What the maintainer reads about each: the result, and whether a volunteer ran the tests. */
const results = async (w: World): Promise<unknown[]> =>
  (await w.send<ResultList>(null, 'GET', '/v1/repos/acme/widgets/results')).body.results.map(
    ({ result, tests_run }) => [result, tests_run],
  );
const waitsFor = async (w: World, by: Person, task: string): Promise<string> =>
  (await w.status(by, task)).checks.map(({ detail }) => detail).join();

test('an author without a container program, one tester and two reviewers: verified', async () => {
  const w = await start();
  const [author, work] = await written(w);
  assert.equal((await reviewer(w, 'too-early')).work, null);
  assert.equal((await entry(w)).reviews_wanted, 1, 'nobody is sent there for nothing');
  assert.match(await waitsFor(w, author, work.task_id), /^somebody who can run the tests .* comes first/);
  assert.equal((await w.claim(author, ['test_run'], TESTER)).work, null, 'never the author');

  await tested(w, 'tester');
  assert.equal(w.state(work.task_id), 'independent_review');
  assert.equal(await waitsFor(w, author, work.task_id), '');
  assert.equal((await entry(w)).reviews_wanted, 2);
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  assert.equal(w.state(work.task_id), 'qualified');
  const { candidate_digest } = await w.status(author, work.task_id);
  const answer = await w.send(author.key, 'GET', `/v1/evidence/${candidate_digest}`);
  const evidence = EvidenceSchema.parse(answer.body);
  assert.equal(evidence.attestations.length, 4);
  assert.equal((await w.release(author, work.task_id)).status, 200);
  assert.deepEqual(w.errors, []);
});

test('a change that fails its tests goes back at once, and nobody has reviewed it in vain', async () => {
  const w = await start();
  const [author, work] = await written(w);
  for (const [round, name] of ['one', 'two'].entries()) {
    assert.equal((await reviewer(w, `early-${name}`)).work, null);
    await tested(w, `tester-${name}`, 'fail');
    assert.equal(w.state(work.task_id), 'changes_requested');
    assert.equal((await reviewer(w, `late-${name}`)).work, null);
    // Whoever got two versions back lets others go first.
    const writer = round === 0 ? author : await w.person('another-author');
    const again = await w.mustClaim(writer, ['implementer'], NO_PROGRAM);
    assert.deepEqual([again.task_id, again.revision], [work.task_id, round + 1]);
    assert.match(JSON.stringify(again.feedback), /go test/);
    await w.submitCandidate(writer, again, await change(`corrected ${name}`), RAN_NOTHING);
  }
  const given = w.driver.exec(`SELECT role, COUNT(*) AS n FROM participation GROUP BY role ORDER BY role`);
  assert.deepEqual(
    given.map(({ role, n }) => [role, n]),
    [
      ['implementer', 3],
      ['test_run', 2],
    ],
  );
  await tested(w, 'tester-three');
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  assert.equal(w.state(work.task_id), 'qualified');
});

test('a bug fix whose new test proves nothing stops before the reviews too', async () => {
  const w = await start(CUSTOM, 'bug');
  const [, work] = await written(w);
  await tested(w, 'tester');
  assert.equal(w.state(work.task_id), 'changes_requested');
  const other = await start(CUSTOM, 'bug');
  const [, fixed] = await written(other);
  await tested(other, 'tester', 'pass', 'fail');
  await reviewed(other, 'first');
  await reviewed(other, 'second');
  assert.equal(other.state(fixed.task_id), 'qualified');
});

test('only a finished test run that passed opens the reviews', async () => {
  const w = await start();
  const [, work] = await written(w);
  const [unsure, away] = await w.people('unsure', 'away');
  const first = await w.mustClaim(unsure!, ['test_run'], TESTER);
  assert.equal((await reviewer(w, 'while-it-runs')).work, null);
  await w.submitReview(unsure!, first, { verdict: 'inconclusive' });
  assert.equal((await reviewer(w, 'after-nothing')).work, null);
  await w.mustClaim(away!, ['test_run'], TESTER);
  w.now += DAY;
  assert.equal((await reviewer(w, 'after-a-day')).work, null);

  // GitHub cannot be read when the result arrives, so the decision is made later.
  const { read } = w.github;
  const next = await w.person('next');
  const run = await w.mustClaim(next, ['test_run'], TESTER);
  w.github.read = () => Promise.reject(new UpstreamError('down'));
  await w.submitReview(next, run, { test_run: ranCommands(run.task.policy) });
  assert.equal((await reviewer(w, 'before-the-decision')).work, null);
  w.github.read = read;
  await w.service.maintain();
  // Two days without anybody count from here, or friends could take all seats at once.
  const [task] = w.driver.exec('SELECT seats_since, tests_first FROM tasks');
  assert.deepEqual({ ...task }, { seats_since: w.now, tests_first: 0 });
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  assert.equal(w.state(work.task_id), 'qualified');
  assert.deepEqual(w.errors, []);
});

test('nobody has to wait when the author ran the tests, and a run that would not count is none', async () => {
  const w = await start();
  const author = await w.person('author');
  const work = await w.mustClaim(author, ['implementer'], TESTER);
  await w.submitCandidate(author, work, await change(), { test_run: ranCommands(work.task.policy) });
  assert.ok((await reviewer(w, 'at-once')).work);

  const other = await start();
  const run = ranCommands(work.task.policy);
  await written(other, { test_run: { ...run, commands: [] } });
  assert.equal((await reviewer(other, 'at-once')).work, null);
});

test('a project that leaves the tests to itself: three people without a container program are enough', async () => {
  const w = await start(OWN_CI, 'bug');
  const listed = await entry(w);
  assert.deepEqual(
    [listed.test_profile, listed.own_commands, listed.implementations_wanted],
    [null, false, 1],
  );
  const [author, work] = await written(w);
  assert.equal((await entry(w)).reviews_wanted, 2);
  assert.equal((await w.claim(await w.person('tester'), ['test_run'], TESTER)).work, null);
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  assert.equal(w.state(work.task_id), 'qualified');
  await w.submit({ author, task: work.task_id }, 40);
  assert.deepEqual(await results(w), [['verified', false]]);
  assert.deepEqual(w.errors, []);
});

test('commands in the policy that no volunteer will run are not announced', async () => {
  const w = await start(
    CUSTOM.replace('{test_profile: custom}', '{test_profile: custom, require_independent_test_run: false}'),
  );
  const { own_commands, test_profile } = await entry(w);
  assert.deepEqual({ own_commands, test_profile }, { own_commands: false, test_profile: null });
});

test('the same for a check of a pull request that exists already', async () => {
  const w = await start(OWN_CI);
  w.github.repo(REPO).issues.clear();
  await w.addPull(7);
  w.now += HOUR;
  const { readPullRequest } = w.github;
  w.github.readPullRequest = () => assert.fail('read for somebody who can do nothing with it');
  for (const repositories of [[], [REPO]]) {
    const only = await w.claim(await w.person('tester'), ['test_run'], { ...TESTER, repositories });
    assert.equal(only.work, null);
  }
  w.github.readPullRequest = readPullRequest;
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  const report = await w.send(null, 'GET', `/v1/checks/acme/widgets/7/${'e'.repeat(40)}`);
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.deepEqual(await results(w), [['no_objection', false]]);
});

test('the list says whether a volunteer ran the tests of a pull request that exists already', async () => {
  const w = await World.create({ policy: CUSTOM.replace('submission:', 'checks: {}\nsubmission:') });
  w.github.repo(REPO).issues.clear();
  await w.addPull(7);
  await w.register(await w.person('founder'));
  await reviewed(w, 'first');
  assert.deepEqual(await results(w), [['in_progress', null]]);
  await reviewed(w, 'second');
  await tested(w, 'tester');
  assert.deepEqual(await results(w), [['no_objection', true]]);
  // After another push the result is about something else.
  await w.addPull(7, { head_commit: 'f'.repeat(40) });
  w.now += HOUR;
  assert.deepEqual(await results(w), [['outdated', null]]);
});

test('a project without tests needs nobody to run them, and everybody reads that nothing was run', async () => {
  const w = await World.create({ policy: policyText('quality: {test_profile: docs-only}\n') });
  await w.register(await w.person('founder'));
  const author = await w.person('author');
  const work = await w.mustClaim(author, ['implementer'], NO_PROGRAM);
  await w.submitCandidate(author, work);
  assert.equal((await entry(w)).reviews_wanted, 2);
  assert.equal((await w.claim(await w.person('tester'), ['test_run'], TESTER)).work, null);
  await reviewed(w, 'first');
  await reviewed(w, 'second');
  assert.equal(w.state(work.task_id), 'qualified');

  const { candidate_digest } = await w.status(author, work.task_id);
  const { body } = await w.send(author.key, 'GET', `/v1/evidence/${candidate_digest}`);
  const { gate, attestations } = EvidenceSchema.parse(body);
  assert.equal(attestations.length, 3);
  const check = gate.checks.find(({ id }) => id === 'independent_test_run');
  assert.match(check!.detail, /^nothing was run: the policy names no tests/);
  const allowed = await w.release<{ authorization: { payload: string } }>(author, work.task_id);
  assert.match(atob(allowed.body.authorization.payload), /Tests: none were run/);
  await w.submit({ author, task: work.task_id }, 40);
  assert.deepEqual(await results(w), [['verified', null]], 'nobody has to miss them');
  assert.deepEqual(w.errors, []);
});
