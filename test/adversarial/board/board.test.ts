import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Envelope, openRelease, type TestRun } from '@invitedhands/protocol';
import { WindowLimiter } from '../../../packages/board/src/limiter.ts';
import { LEASE_MS, LIMITS } from '../../../packages/board/src/limits.ts';
import { MINUTE, type Person, policyText, REPO, testRun, World } from '../../../packages/board/test/world.ts';

/** Attacks on the board. GitHub, people and the clock are fakes from the board's own test world. */

const evidenceStatus = async (w: World, digest: string): Promise<number> =>
  (await w.send(null, 'GET', `/v1/evidence/${digest}`)).status;

test('one anonymous request with an unusual method does not stop a self-hosted board', {
  // Without a limit, a server that neither answers nor ends would hold up the whole suite.
  timeout: 20_000,
}, async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./serve.ts', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const exited = new Promise<'exited'>((resolve) => child.once('exit', () => resolve('exited')));
    const origin = await new Promise<string>((resolve, reject) => {
      child.stdout.once('data', (chunk) => resolve(String(chunk).trim()));
      child.once('exit', () => reject(new Error('the server did not start')));
    });
    // Control: it answers before the attack.
    assert.equal((await fetch(`${origin}/v1/info`)).status, 200);
    const socket = connect(Number(new URL(origin).port), '127.0.0.1');
    socket.on('error', () => {});
    // Unread, the answer would keep the connection open for ever.
    socket.resume();
    socket.end('TRACE / HTTP/1.1\r\nHost: x\r\n\r\n');
    const alive = fetch(`${origin}/v1/info`).then(
      (answer) => answer.status,
      () => 'refused' as const,
    );
    await new Promise((resolve) => socket.once('close', resolve));
    assert.equal(await Promise.race([exited, alive]), 200);
    assert.equal((await fetch(`${origin}/v1/info`)).status, 200);
  } finally {
    child.kill('SIGKILL');
  }
});

test('a verification code works only after a person asked for the release', async () => {
  // Preview mode promises the maintainer that nothing is ever submitted.
  const w = await World.create({
    policy: 'version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: preview}\n',
  });
  const { author, task, digest } = await w.qualified();
  assert.equal((await w.release(author, task)).status, 403);
  // With the certificate in hand the author opens the pull request alone, and every checker calls it genuine.
  assert.notEqual(await evidenceStatus(w, digest), 200);
});

/** A copy that was pushed, not forked, has the same commit ids and is not marked as a fork. */
const COPY = { owner: 'mallory', name: 'widgets' };

/** Mallory's group brings the same change to `qualified` in their own repository. */
async function qualifyCopy(w: World): Promise<{ digest: string; mallory: Person }> {
  w.addRepo(COPY, policyText());
  w.addIssue(1, {}, COPY);
  const [mallory] = await w.people('mallory');
  await w.register(mallory!, COPY);
  const work = await w.mustClaim(mallory!, ['implementer'], { repositories: [COPY], issue: 1 });
  const answer = await w.submitCandidate(mallory!, work);
  assert.equal(answer.status, 200);
  const people = await w.reviewers('friend');
  // The reviews wait for the tests when the author ran none.
  for (const [person, role] of [
    [people.tester, 'test_run'],
    [people.correct, 'correctness'],
    [people.secure, 'security'],
  ] as const) {
    const review = await w.mustClaim(person, [role], { repositories: [COPY] });
    assert.equal((await w.submitReview(person, review)).status, 200);
  }
  assert.equal((await w.release(mallory!, work.task_id)).status, 200, 'control: public');
  return { digest: answer.body.candidate_digest!, mallory: mallory! };
}

const ownerOf = async (w: World, path: string): Promise<string | undefined> =>
  (await w.send<{ task?: { repository: { owner: string } } }>(null, 'GET', path)).body.task?.repository.owner;

test('a result that may not be submitted yet has no working verification code', async () => {
  const w = await World.create({ policy: policyText('tasks: {types: [documentation], max_active: 2}\n') });
  w.addIssue(2);
  const results = [await w.candidate(1), await w.candidate(2)];
  for (const role of ['correctness', 'security', 'test_run'] as const)
    for (const n of [1, 2]) {
      const person = await w.person(`${role.replace('_', '-')}${n}`);
      await w.submitReview(person, await w.mustClaim(person, [role]));
    }
  const [first, second] = results;
  assert.equal((await w.release(first!.author, first!.task)).status, 200, 'control');
  // The project allows one pull request a week. The second author opens theirs by hand, with this code.
  assert.equal((await w.release(second!.author, second!.task)).status, 409, 'control');
  assert.notEqual(await evidenceStatus(w, second!.digest), 200);
});

test('the same change in another repository does not take over a verification code', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.qualified();
  assert.equal((await w.release(author, task)).status, 200, 'control: public');
  assert.equal(await ownerOf(w, `/v1/evidence/${digest}`), 'acme');
  // The clock of a test stands still, and two results of the same millisecond have no first one.
  w.now += MINUTE;
  const copy = await qualifyCopy(w);
  assert.equal(copy.digest, digest);
  assert.equal(await ownerOf(w, `/v1/evidence/${digest}`), 'acme');
  // And removing the copy's participant must not void the original either.
  await w.send(copy.mallory.key, 'DELETE', '/v1/devices/me');
  assert.equal(await ownerOf(w, `/v1/evidence/${digest}`), 'acme');
});

test('a reviewer cannot take over a verification code by finishing a copy first', async () => {
  const w = await World.create();
  const original = await w.candidate(1);
  // Whoever reviews it has the change in hand and can bring it to their own repository before it qualifies.
  const copy = await qualifyCopy(w);
  assert.equal(copy.digest, original.digest);
  w.now += MINUTE;
  const people = await w.reviewers('honest');
  for (const [person, role] of [
    [people.correct, 'correctness'],
    [people.secure, 'security'],
    [people.tester, 'test_run'],
  ] as const) {
    const review = await w.mustClaim(person, [role], { repositories: [REPO] });
    assert.equal((await w.submitReview(person, review)).status, 200);
  }
  assert.equal(w.state(original.task), 'qualified', 'control');
  assert.equal((await w.release(original.author, original.task)).status, 200, 'control: public');
  // The checker knows the repository of the pull request, so it can say which of the results it means.
  assert.equal(await ownerOf(w, `/v1/evidence/${original.digest}?repository=acme/widgets`), 'acme');
});

test('the link in a pull request leads to the result for this repository', async () => {
  const w = await World.create();
  const done = await w.qualified();
  const { status, body } = await w.release(done.author, done.task);
  assert.equal(status, 200, JSON.stringify(body));
  const { authorization } = body as { authorization: Envelope };
  const release = await openRelease(authorization, w.keys.board.publicKey, w.now);
  const links = release!.body.match(/https?:[^\s)]+\/v1\/evidence\/[^\s)]+/g) ?? [];
  assert.ok(links.length > 0, 'control: the text has such a link');
  for (const link of links) assert.equal(new URL(link).searchParams.get('repository'), 'acme/widgets', link);
});

test('one account cannot take an approved issue away from everybody with one bad change', async () => {
  const w = await World.create();
  const [vandal, donor] = await w.people('vandal', 'donor');
  await w.register(vandal!);
  const work = await w.mustClaim(vandal!, ['implementer'], { repositories: [REPO], issue: 1 });
  const bad = await w.changeset();
  bad.files[0]!.path = '.github/workflows/ci.yml';
  assert.equal((await w.submitCandidate(vandal!, work, bad)).body.state, 'rejected');
  const next = await w.claim(donor!, ['implementer'], { repositories: [REPO], issue: 1 });
  assert.ok(next.work, next.reasons.join('; '));
});

const WITH_TESTS = policyText('quality: {test_profile: node-test}\n');

/** A change with all three seats open. The author has run the tests, or the reviews would wait for somebody who does. */
async function openToAll(
  w: World,
  login = 'author',
  ref = REPO,
  profile: TestRun['profile'] = 'node-test',
): Promise<string> {
  const author = await w.person(login);
  await w.register(author, ref);
  const work = await w.mustClaim(author, ['implementer'], { repositories: [ref], profiles: [profile] });
  const { candidate } = testRun();
  const test_run: TestRun = {
    ...testRun({ profile, baseline: candidate }),
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null },
  };
  assert.equal((await w.submitCandidate(author, work, undefined, { test_run })).status, 200);
  return work.task_id;
}
/**
 * Nobody gets a seat that is not open, and then such a test shows nothing. After two days the seats are open to all, so
 * whoever was turned away has to get one with the very same request.
 */
async function openAfterTwoDays(w: World, asked: [Person, Parameters<World['claim']>[1]][]): Promise<void> {
  w.now += LIMITS.seatWaitMs;
  for (const [person, roles] of asked)
    assert.ok(
      (await w.claim(person, roles, { repositories: [REPO], profiles: ['node-test'] })).work,
      `control: ${roles} is open`,
    );
}

test('friends cannot fill every review seat by naming the repository', async () => {
  const w = await World.create({ policy: WITH_TESTS });
  // With fewer than three owners in the network chance protects nothing, so the rule starts at three.
  for (const owner of ['other', 'third']) {
    w.addRepo({ owner, name: 'thing' }, policyText());
    await w.register(await w.person(owner), { owner, name: 'thing' });
  }
  const task = await openToAll(w);
  const friends = await w.reviewers('friend');
  const seats = [
    await w.claim(friends.correct, ['correctness'], { repositories: [REPO] }),
    await w.claim(friends.secure, ['security'], { repositories: [REPO] }),
    await w.claim(friends.tester, ['test_run'], { repositories: [REPO], profiles: ['node-test'] }),
  ];
  const steered = seats.filter(({ work }) => work?.task_id === task).length;
  assert.equal(steered, 1, `${steered} of 3 seats went to people who chose this repository`);
  await openAfterTwoDays(w, [
    [friends.secure, ['security']],
    [friends.tester, ['test_run']],
  ]);
});

test('with only two seats, nobody who names the project gets one of them right away', async () => {
  // The project runs its own tests, so an author and two friends are enough. One of the two may choose today, and the
  // other one needs a single draw: they got a change through on the first day in 73 of 210 tries.
  const quality = policyText('quality: {require_independent_test_run: false}\n');
  const w = await World.create({ policy: quality });
  for (const owner of ['other', 'third']) {
    w.addRepo({ owner, name: 'thing' }, quality);
    await w.register(await w.person(owner), { owner, name: 'thing' });
  }
  const { task } = await w.candidate();
  const friend = await w.person('friend');
  const { work } = await w.claim(friend, ['security'], { repositories: [REPO] });
  assert.notEqual(work?.task_id, task);
  await openAfterTwoDays(w, [[friend, ['security']]]);
});

test('the only volunteer who looks at a change did not choose it', async () => {
  // One review is enough when somebody trusted looks last. That one hears that a volunteer found the change safe.
  const quality = 'quality: {test_profile: node-test, independent_reviews: 1, trusted_reviewers: [maya]}\n';
  const w = await World.create({ policy: policyText(quality) });
  for (const owner of ['other', 'third']) {
    w.addRepo({ owner, name: 'thing' }, policyText());
    await w.register(await w.person(owner), { owner, name: 'thing' });
  }
  const task = await openToAll(w);
  const friend = await w.person('friend');
  const { work } = await w.claim(friend, ['security'], { repositories: [REPO] });
  assert.notEqual(work?.task_id, task, 'a friend of the author got the only review at once');
  await openAfterTwoDays(w, [[friend, ['security']]]);
});

test('an approval of an ordinary change does not publish a hole in code that is merged already', async () => {
  const w = await World.create();
  await w.candidate();
  const { secure } = await w.reviewers();
  const work = await w.mustClaim(secure, ['security']);
  const hole = {
    ...{ severity: 'medium' as const, category: 'authorization' as const, path: 'src/auth.js', line: null },
    summary: 'The login accepts an empty password.',
  };
  // The change does not touch this file. What an approval says becomes public with its evidence.
  const { status } = await w.submitReview(secure, work, { verdict: 'pass', findings: [hole] });
  assert.equal(status, 422);
});

test('friends cannot steer more than one seat by other means than the name of the project', async () => {
  // Nobody else here uses this test profile.
  const w = await World.create({ policy: WITH_TESTS });
  const task = await openToAll(w);
  const shams = [1, 2, 3].map((n) => ({ owner: `sham${n}`, name: 'thing' }));
  for (const [index, repo] of shams.entries()) {
    w.addRepo(repo, policyText('quality: {test_profile: python-pytest}\n'));
    w.addIssue(1, {}, repo);
    await openToAll(w, `helper${index}`, repo, 'python-pytest');
    // One helper takes the seat for correctness and keeps it. The other seats stay open.
    const helper = await w.person(`blocker${index}`);
    await w.mustClaim(helper, ['correctness'], { repositories: [repo] });
  }
  const friends = await w.reviewers('friend');
  const seats = {
    'names the project': await w.claim(friends.secure, ['security'], { repositories: [REPO] }),
    'names three projects, two without this seat': await w.claim(friends.correct, ['correctness'], {
      repositories: [REPO, shams[0], shams[1]],
    }),
    'asks for a rare test profile': await w.claim(friends.tester, ['test_run'], { profiles: ['node-test'] }),
  };
  const steered = Object.entries(seats).flatMap(([how, { work }]) => (work?.task_id === task ? [how] : []));
  assert.equal(steered.length, 1, steered.join('; '));
  await openAfterTwoDays(w, [[friends.correct, ['correctness']]]);
});

test('filling the address table does not lock out everybody else', () => {
  const limiter = new WindowLimiter(120, 60_000);
  for (let i = 0; i < 10_000; i++) limiter.take(`2001:db8:${i.toString(16)}:0`, 0);
  assert.equal(limiter.take('192.0.2.1', 0), true);
});

test('an objection cannot be cleared by its author deleting their account, without a new review', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  const work = await w.mustClaim(secure, ['security']);
  // GitHub is down at the moment of the objection, so the decision has to wait.
  const read = w.github.read.bind(w.github);
  w.github.read = () => Promise.reject(new Error('down'));
  await w.submitReview(secure, work, {
    verdict: 'fail',
    findings: [
      { severity: 'high', category: 'data_exposure', path: null, line: null, summary: 'Leaks a token.' },
    ],
  });
  w.github.read = read;
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await w.send(secure.key, 'DELETE', '/v1/devices/me')).status, 200);
  for (const [person, role] of [
    [correct, 'correctness'],
    [tester, 'test_run'],
  ] as const)
    await w.submitReview(person, await w.mustClaim(person, [role]));
  const [first, second] = await w.people('third', 'fourth');
  await w.submitReview(first!, await w.mustClaim(first!, ['security']));
  // The freed seat alone is not enough: the objection asks for one more review of that kind.
  assert.equal(w.state(task), 'independent_review');
  await w.submitReview(second!, await w.mustClaim(second!, ['security']));
  assert.equal(w.state(task), 'qualified');
});

test('a signed request works once, for one path, and never for another host', async () => {
  const w = await World.create();
  const [person] = await w.people('person');
  const request = await w.sign(person!.key, 'POST', '/v1/repositories', REPO);
  assert.equal((await w.deliver(request.clone())).status, 200);
  const issued = await w.sign(person!.key, 'DELETE', '/v1/devices/me');
  const elsewhere = new Request('https://board.test/v1/devices/me?x=1', issued.clone());
  assert.equal((await w.deliver(elsewhere)).status, 401);
  // The public address is configured. A different Host header cannot widen what a signature covers.
  const foreign = await w.sign(person!.key, 'GET', '/v1/devices/me');
  assert.equal((await w.deliver(new Request('https://evil.test/v1/devices/me', foreign))).status, 200);
  assert.equal((await w.deliver(issued.clone())).status, 200);
  assert.equal((await w.deliver(issued)).status, 401);
});

test('leases, tasks and results of other people cannot be touched or read', async () => {
  const w = await World.create();
  const { author, work, task } = await w.candidate();
  const { correct, secure } = await w.reviewers();
  const review = await w.mustClaim(correct, ['correctness']);
  const { id, fence } = review.lease;
  assert.equal((await w.send(secure.key, 'POST', `/v1/leases/${id}/renew`, { fence })).status, 410);
  assert.equal((await w.send(secure.key, 'POST', `/v1/leases/${id}/release`, { fence })).status, 410);
  assert.equal((await w.submitReview(secure, review)).status, 410);
  assert.equal((await w.submitReview(author, { ...review, lease: work.lease })).status, 403);
  assert.equal((await w.send(secure.key, 'GET', `/v1/tasks/${task}`)).status, 404);
  assert.equal((await w.release(correct, task)).status, 404);
  // A reviewer sees the state, never the checks or who else reviews.
  assert.deepEqual((await w.status(correct, task)).checks, []);
});

test('the author cannot review their own change from a second device', async () => {
  const w = await World.create();
  const { author } = await w.candidate();
  const second = await w.person(author.login);
  for (const role of ['correctness', 'security', 'test_run'] as const)
    assert.equal((await w.claim(second, [role])).work, null);
});

/** An honest change whose pull request is open on GitHub. */
async function submitted(w: World) {
  const done = await w.qualified();
  const answer = await w.release(done.author, done.task);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const release = await openRelease(
    (answer.body as { authorization: Envelope }).authorization,
    w.keys.board.publicKey,
    w.now,
  );
  w.openPull(7, release!.branch, done.author.login);
  const report = await w.send(done.author.key, 'POST', `/v1/tasks/${done.task}/submitted`, {
    pull_request: 7,
  });
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.equal(await evidenceStatus(w, done.digest), 200, 'control: the code works');
  return done;
}

test('an old but honest code is not called an invention', async () => {
  const w = await World.create();
  const { digest } = await submitted(w);
  w.now += 91 * 24 * 60 * 60 * 1000;
  for (let i = 0; i < 5; i++) await w.service.maintain();
  assert.notEqual(await evidenceStatus(w, digest), 404);
});

test('a reviewer who leaves does not turn an open pull request into a warning', async () => {
  const w = await World.create();
  const { digest, people } = await submitted(w);
  assert.equal((await w.send(people.correct.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal(await evidenceStatus(w, digest), 200);
});

test('a ban in any other AI policy format stops the work, whatever our own file says', async () => {
  const bans: Record<string, string> = {
    'AI_POLICY.md': '# AI policy\n\nWe do not accept AI-generated contributions.\n',
    '.github/AI_POLICY.md': 'AI-generated pull requests are not allowed and will be closed.\n',
    'ai-policy.yaml': 'this file: [cannot be understood\n',
  };
  for (const [path, text] of Object.entries({ none: '', ...bans })) {
    const w = await World.create();
    if (text) w.github.repo(REPO).files[path] = text;
    const [donor] = await w.people('donor');
    // The refusal may come when the project is registered or when work is asked for.
    await w.send(donor!.key, 'POST', '/v1/repositories', REPO);
    const { work } = await w.claim(donor!, ['implementer'], { repositories: [REPO], issue: 1 });
    assert.equal(work !== null, text === '', path);
  }
});

test('a ban that is added while people work stops the release', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  w.github.repo(REPO).files['AI_POLICY.md'] = 'We do not accept AI-generated contributions.\n';
  assert.notEqual((await w.release(author, task)).status, 200);
});

test('a request to go on with a job gains nothing when somebody else sends it again', async () => {
  const w = await World.create();
  const [author, other] = await w.people('author', 'other');
  await w.register(author!);
  const { lease } = await w.mustClaim(author!, ['implementer']);
  const path = `/v1/leases/${lease.id}/renew`;
  const until = async (request: Request): Promise<unknown> => {
    const { status, body } = await w.deliver(request.clone());
    return status === 200 ? body.expires_at : status;
  };
  w.now += 40 * MINUTE;
  const caught = await w.sign(author!.key, 'POST', path, { fence: lease.fence });
  const first = await until(caught);
  assert.equal(first, w.now + LEASE_MS.implementer, 'control');
  w.now += MINUTE;
  assert.equal(await until(caught), 401, 'the same signed request cannot be used twice');
  const changed = new Request(caught.clone(), { body: JSON.stringify({ fence: lease.fence + 1 }) });
  assert.equal(await until(changed), 401);
  const elsewhere = new Request(`https://board.test${path.replace('renew', 'release')}`, caught.clone());
  assert.equal(await until(elsewhere), 401);

  // The job is given back, and somebody else has it.
  const back = await w.send(author!.key, 'POST', path.replace('renew', 'release'), { fence: lease.fence });
  assert.equal(back.status, 200);
  const next = await w.mustClaim(other!, ['implementer']);
  assert.equal(await until(caught), 401);
  const stale = await w.sign(author!.key, 'POST', path, { fence: lease.fence });
  assert.equal(await until(stale), 410);
  const own = await w.sign(other!.key, 'POST', `/v1/leases/${next.lease.id}/renew`, {
    fence: next.lease.fence,
  });
  assert.equal(await until(own), next.lease.expires_at);
  w.now += 10 * MINUTE;
  assert.equal(await until(own), 401, 'an old one is too old');
});

test('the maintainer hears that many people gave the review of a change back', async () => {
  // A change can be written so that a careful reviewer never comes to an end. Then only the others answer.
  const w = await World.create();
  const { author, task } = await w.candidate();
  for (const person of await w.people('one', 'two', 'three', 'four', 'five', 'six')) {
    const work = await w.mustClaim(person, ['security'], { repositories: [REPO] });
    const { id, fence } = work.lease;
    assert.equal((await w.send(person.key, 'POST', `/v1/leases/${id}/release`, { fence })).status, 200);
  }
  const { correct, secure, tester } = await w.reviewers();
  for (const [person, role] of [
    [correct, 'correctness'],
    [secure, 'security'],
    [tester, 'test_run'],
  ] as const)
    await w.submitReview(person, await w.mustClaim(person, [role], { repositories: [REPO] }));
  const { candidate_digest, state } = await w.status(author, task);
  assert.equal(state, 'qualified', 'control');
  const { body } = await w.send(
    author.key,
    'GET',
    `/v1/evidence/${candidate_digest}?repository=acme/widgets`,
  );
  const { freshness } = body as { freshness: { detail: string }[] };
  assert.match(freshness.map(({ detail }) => detail).join('\n'), /\b(?:6|six)\b/i);
});
