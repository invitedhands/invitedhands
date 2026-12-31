import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UpstreamError } from '@invitedhands/github';
import {
  buildFileChange,
  type Changeset,
  ChangesetSchema,
  candidateDigest,
  canonicalJson,
  EvidenceSchema,
  type Finding,
  PLATFORM_LIMITS,
  type Predicate,
  signAttestation,
  URI,
  utf8,
  type Work,
} from '@invitedhands/protocol';
import { changesetText } from '../src/changeset.ts';
import {
  DAY,
  decideAgain,
  HEAD,
  HOUR,
  type Person,
  policyText,
  REPO,
  ranCommands,
  testRun,
  World,
} from './world.ts';

const high: Finding = {
  severity: 'high',
  category: 'correctness',
  path: 'docs/guide.md',
  line: 2,
  summary: 'The second line is still wrong.',
};
const release = (w: World, by: Person, work: Work) =>
  w.send(by.key, 'POST', `/v1/leases/${work.lease.id}/release`, { fence: work.lease.fence });

test('a candidate that breaks the policy is rejected at once and quietly, and somebody else may try once more', async () => {
  const w = await World.create({ policy: policyText('changes: {allowed_paths: ["src/**"]}\n') });
  const [alice, bob] = await w.people('alice', 'bob');
  await w.register(alice!);
  const work = await w.mustClaim(alice!, ['implementer']);
  const answer = await w.submitCandidate(alice!, work);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.state, 'rejected');
  assert.ok(answer.body.checks.some((check) => check.id === 'paths_allowed' && check.status === 'fail'));
  const named = { repositories: [REPO], issue: 1 };
  assert.match((await w.claim(alice!, ['implementer'], named)).reasons.join(), /already tried/);
  const second = await w.mustClaim(bob!, ['implementer'], named);
  assert.equal((await w.submitCandidate(bob!, second)).body.state, 'rejected');
  const last = await w.claim(await w.person('carol'), ['implementer'], named);
  assert.match(last.reasons.join(), /approve it again/);
});

test('a candidate for another baseline is rejected', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  const other = await w.changeset('TWO', { baseline_commit: 'c'.repeat(40) });
  assert.equal((await w.submitCandidate(alice, work, other)).body.state, 'rejected');
});

test('an implementer statement counts only for this lease, role, task and exact change', async () => {
  const w = await World.create();
  const [alice, mallory] = await w.people('alice', 'mallory');
  await w.register(alice!);
  const work = await w.mustClaim(alice!, ['implementer']);
  const wrong: Partial<Predicate>[] = [
    { role: 'correctness' },
    { lease_id: 'lease_other' },
    { task_digest: `sha256:${'9'.repeat(64)}` },
    { policy_digest: `sha256:${'9'.repeat(64)}` },
    { baseline_commit: 'c'.repeat(40) },
    { finished_at: w.now + HOUR, started_at: w.now },
    { started_at: w.now, finished_at: w.now - 1 },
    { recipe_digest: null },
    { recipe_digest: `sha256:${'8'.repeat(64)}` },
  ];
  for (const over of wrong)
    assert.equal((await w.submitCandidate(alice!, work, undefined, over)).status, 422, JSON.stringify(over));

  const changeset = await w.changeset();
  const path = `/v1/leases/${work.lease.id}/candidate`;
  const forged = await signAttestation(mallory!.key, await candidateDigest(changeset), w.predicate(work));
  const about = await signAttestation(alice!.key, `sha256:${'7'.repeat(64)}`, w.predicate(work));
  for (const attestation of [forged, about]) {
    const body = { fence: work.lease.fence, changeset, attestation };
    assert.equal((await w.send(alice!.key, 'POST', path, body)).status, 422);
  }
  assert.equal(w.state(work.task_id), 'implementing', 'a refused upload changes nothing');
  assert.equal((await w.submitCandidate(alice!, work)).status, 200);
});

test('repeating an upload whose answer got lost is harmless; a different one is refused', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  const first = await w.submitCandidate(alice, work);
  const written = w.written();
  const second = await w.submitCandidate(alice, work);
  assert.deepEqual(second.body, first.body);
  assert.equal(w.written(), written);
  assert.equal((await w.submitCandidate(alice, work, await w.changeset('OTHER'))).status, 409);
});

test('a reviewer cannot swap roles, answer for an old candidate, or sign for somebody else', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct, secure } = await w.reviewers();
  const work = await w.mustClaim(correct, ['correctness']);
  for (const role of ['security', 'test_run', 'implementer'] as const)
    assert.equal((await w.submitReview(correct, work, { role })).status, 422, role);
  const old = { ...work, candidate: { ...work.candidate!, digest: `sha256:${'5'.repeat(64)}` } };
  assert.equal((await w.submitReview(correct, old)).status, 422);
  assert.equal((await w.submitReview(secure, work)).status, 410);
  assert.equal((await w.submitCandidate(correct, work)).status, 403);
  assert.equal(w.count('attestations'), 1);
  assert.equal(w.state(task), 'independent_review');
});

test('one lease takes one statement', async () => {
  const w = await World.create();
  await w.candidate();
  const { correct } = await w.reviewers();
  const work = await w.mustClaim(correct, ['correctness']);
  assert.equal((await w.submitReview(correct, work)).status, 200);
  assert.equal((await w.submitReview(correct, work)).status, 200, 'the identical statement may be repeated');
  assert.equal((await w.submitReview(correct, work, { verdict: 'fail' })).status, 409);
  assert.equal(w.count('attestations'), 2);
});

test('the answer to a review never says how the candidate is doing', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const people = await w.reviewers();
  const bodies: unknown[] = [];
  for (const [person, role] of [
    [people.correct, 'correctness'],
    [people.secure, 'security'],
    [people.tester, 'test_run'],
  ] as const) {
    assert.deepEqual((await w.status(author, task)).checks, [], 'the author waits for all reviews');
    bodies.push((await w.submitReview(person, await w.mustClaim(person, [role]))).body);
  }
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(bodies, Array(3).fill({ accepted: true, counts: true }));
  assert.deepEqual((await w.status(people.correct, task)).checks, []);
  const stranger = await w.person('stranger');
  assert.equal((await w.send(stranger.key, 'GET', `/v1/tasks/${task}`)).status, 404);
});

test('a version that somebody gave back waits for the next one, and ends after 14 days', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  await w.sendBack(task);
  await release(w, author, await w.mustClaim(author, ['implementer']));
  assert.equal(w.state(task), 'changes_requested');
  const named = { repositories: [REPO], issue: 1 };
  assert.match((await w.claim(author, ['implementer'], named)).reasons.join(), /already tried/);
  const next = await w.person('next');
  const work = await w.mustClaim(next, ['implementer'], named);
  assert.deepEqual([work.task_id, work.revision], [task, 2]);
  await release(w, next, work);
  w.now += 13 * DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'changes_requested');
  w.now += 2 * DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'expired');
});

test('an inconclusive or non-standard review never counts and its seat goes to somebody else', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  const [custom, unsure] = await w.people('custom', 'unsure');
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  const own = await w.submitReview(custom!, await w.mustClaim(custom!, ['security']), {
    recipe_digest: null,
  });
  assert.deepEqual(own.body, { accepted: true, counts: false });
  const other = await w.submitReview(unsure!, await w.mustClaim(unsure!, ['security']), {
    verdict: 'inconclusive',
  });
  assert.deepEqual(other.body, { accepted: true, counts: false });
  w.now += 13 * DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'independent_review', 'waiting never becomes approval');
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  assert.equal(w.state(task), 'qualified');
  assert.equal(
    (await w.status(author, task)).checks.find((c) => c.id === 'security_review')?.detail,
    '1 of 1 passed',
  );
});

test('an objection counts even when the reviewer used another setup', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const critic = await w.person('critic');
  const work = await w.mustClaim(critic, ['security']);
  await w.submitReview(critic, work, { recipe_digest: null, findings: [high] });
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');
});

test('a passing test run without usable results is not accepted as one', async () => {
  const w = await World.create();
  await w.candidate();
  const { tester } = await w.reviewers();
  const work = await w.mustClaim(tester, ['test_run']);
  const pretend = { ...testRun().sandbox, kind: 'simulated' } as const;
  for (const test_run of [null, testRun({ profile: 'npm-test' }), testRun({ sandbox: pretend })])
    assert.equal((await w.submitReview(tester, work, { test_run })).status, 422);
  assert.equal((await w.submitReview(tester, work)).status, 200);
});

test('tasks end after fourteen days, whatever is still missing', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  w.now += 14 * DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'expired');
});

test('a decision that GitHub made impossible is made later, after a restart too', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const directory = mkdtempSync(join(tmpdir(), 'board-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'state.sqlite');
  const w = await World.create({ database });
  const { author, task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  const last = await w.mustClaim(tester, ['test_run']);
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  w.github.outage = 'rate limited';
  assert.deepEqual((await w.submitReview(tester, last)).body, { accepted: true, counts: true });
  assert.equal(w.state(task), 'independent_review');
  await w.service.maintain();
  assert.equal(w.state(task), 'independent_review', 'an unreadable GitHub decides nothing');
  w.driver.close();

  w.github.outage = null;
  const after = await World.create({ database, keys: w.keys, github: w.github, now: w.now });
  await after.service.maintain();
  assert.equal(after.state(task), 'qualified');
  assert.equal((await after.release(author, task)).status, 200);
  after.driver.close();
});

test('an author who objects to the change does not send it to reviewers', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  for (const over of [{ verdict: 'fail' }, { issue_reproduced: 'no' }, { findings: [high] }] as const) {
    const answer = await w.submitCandidate(alice, work, undefined, over as Partial<Predicate>);
    assert.equal(answer.status, 422);
  }
  assert.equal((await w.submitCandidate(alice, work)).body.state, 'independent_review');
});

test('the fast way to write a change down gives exactly the canonical text', async () => {
  const files = [
    await buildFileChange('docs/a.md', 'one\ntwo\nthree\nfour\n', 'one\n2 "två" \\ 🙂\u2028\nthree\n\n4\n'),
    await buildFileChange('docs/ü/b.md', null, 'tab\there\r\n\u0001'),
    await buildFileChange('docs/c.md', 'gone\n', null),
  ];
  const changeset: Changeset = {
    schema: URI.candidate,
    baseline_commit: HEAD,
    files: files.map((file) => file!),
  };
  assert.equal(changesetText(changeset), canonicalJson(changeset));
  assert.equal(changesetText(ChangesetSchema.parse(changeset)), canonicalJson(changeset));
});

test('a maximum-size change is accepted and one byte more is not', async () => {
  const w = await World.create({ policy: policyText('changes: {max_diff_lines: 1000}\n') });
  const alice = await w.person('alice');
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  const build = async (extra: number) => {
    const lines = Array.from({ length: 900 }, (_, i) => `${i} `.padEnd(280, 'x'));
    const file = (await buildFileChange('docs/new.md', null, lines.join('\n')))!;
    const changeset = { schema: URI.candidate, baseline_commit: HEAD, files: [file] };
    const room = PLATFORM_LIMITS.candidateBytes - utf8.encode(canonicalJson(changeset)).length + extra;
    file.hunks[0]!.add[0] += 'y'.repeat(room);
    return changeset;
  };
  assert.equal((await w.submitCandidate(alice, work, await build(1))).status, 413);
  assert.equal((await w.submitCandidate(alice, work, await build(0))).body.state, 'independent_review');
});

// ---------------------------------------------------------------- reviews that have to be repeated

const PLAN = `quality: {test_profile: custom}
test_plan: {image: 'docker.io/library/debian:12@sha256:${'1'.repeat(64)}', tests: ['make test', 'make slow']}
`;
test('test runs that contradict each other open a seat for a third person', async () => {
  const w = await World.create({ policy: policyText(PLAN) });
  const profiles = { profiles: ['custom'] };
  const [author, correct, secure, one, two, three] = await w.people('author', 'c', 's', 't1', 't2', 't3');
  await w.register(author!);
  const work = await w.mustClaim(author!, ['implementer'], { ...profiles, repositories: [REPO], issue: 1 });
  const uploaded = await w.submitCandidate(author!, work, undefined, {
    test_run: ranCommands(work.task.policy),
  });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  await w.submitReview(correct!, await w.mustClaim(correct!, ['correctness']));
  await w.submitReview(secure!, await w.mustClaim(secure!, ['security']));
  // The author saw both pass before the change. This person says that one failed even then.
  const first = await w.mustClaim(one!, ['test_run'], profiles);
  assert.equal(
    (
      await w.submitReview(one!, first, {
        test_run: ranCommands(work.task.policy, { 'make slow': ['fail', 'fail'] }),
      })
    ).status,
    200,
  );
  assert.equal(
    w.state(work.task_id),
    'independent_review',
    JSON.stringify(await w.status(author!, work.task_id)),
  );
  assert.equal((await w.claim(one!, ['test_run'], profiles)).work, null, 'not the same person again');
  assert.equal((await w.claim(two!, ['correctness', 'security'], profiles)).work, null, 'only this kind');
  const second = await w.mustClaim(two!, ['test_run'], profiles);
  assert.equal(second.task_id, work.task_id);
  await w.submitReview(two!, second, { test_run: ranCommands(work.task.policy) });
  assert.equal(w.state(work.task_id), 'qualified', 'two runs are enough for a decision');
  assert.equal((await w.claim(three!, ['test_run'], profiles)).work, null);
  assert.deepEqual(w.errors, []);
});

/** As if an update had changed what counts as a valid statement. */
const spoil = (w: World, by: Person): void => {
  w.driver.exec(
    `UPDATE attestations SET envelope = '{"payloadType":"older"}'
     WHERE device_id = ?`,
    by.key.deviceId,
  );
};

test('an approval that cannot be read any more is done again, and the evidence says so', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  spoil(w, correct);
  const last = await w.mustClaim(tester, ['test_run']);
  assert.equal((await w.submitReview(tester, last)).status, 200);
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await w.claim(correct, ['correctness'])).work, null, 'not by the same person');
  const again = await w.person('again');
  await w.submitReview(again, await w.mustClaim(again, ['correctness']));
  assert.equal(w.state(task), 'qualified');
  const { body } = await w.send(author.key, 'GET', `/v1/evidence/${digest}`);
  const evidence = EvidenceSchema.parse(body);
  assert.equal(evidence.attestations.length, 4, 'the unreadable one could not be checked by anybody');
  assert.equal((await decideAgain(body)).decision, 'qualified');
  assert.match(
    evidence.freshness.find(({ id }) => id === 'readable_statements')!.detail,
    /^1 signed statement \(correctness\) could not be read/,
  );
  assert.match(evidence.freshness.find(({ id }) => id === 'assignment')!.detail, /too few projects/);
});

test('an objection or the statement of the author that cannot be read stops the work and is never skipped', async () => {
  for (const lost of ['objection', 'author'] as const) {
    const w = await World.create();
    const { author, task } = await w.candidate();
    const { correct, secure, tester } = await w.reviewers();
    const read = w.github.read.bind(w.github);
    const works = [
      [correct, await w.mustClaim(correct, ['correctness'])],
      [secure, await w.mustClaim(secure, ['security'])],
      [tester, await w.mustClaim(tester, ['test_run'])],
    ] as const;
    // GitHub is down, so nothing is decided before the update.
    w.github.read = () => Promise.reject(new UpstreamError('down'));
    for (const [person, work] of works)
      await w.submitReview(
        person,
        work,
        person === secure && lost === 'objection' ? { verdict: 'fail' } : {},
      );
    spoil(w, lost === 'objection' ? secure : author);
    w.github.read = read;
    await w.service.maintain();
    assert.equal(w.state(task), 'cancelled', lost);
    const { checks } = await w.status(author, task);
    assert.match(checks.find(({ status }) => status === 'fail')!.detail, /could not be read/, lost);
    assert.ok(
      (await w.claim(await w.person('next'), ['implementer'], { repositories: [REPO], issue: 1 })).work,
    );
  }
});

test('a statement that becomes unreadable after the decision stops the release', async () => {
  const w = await World.create();
  const { author, task, people } = await w.qualified();
  spoil(w, people.secure);
  const answer = await w.release(author, task);
  assert.equal(answer.status, 409);
  assert.match(JSON.stringify(answer.body), /could not be read/);
  assert.equal(w.state(task), 'cancelled');
});
