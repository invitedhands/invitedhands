import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Envelope,
  EvidenceSchema,
  evidenceDigest,
  evidenceUrl,
  openRelease,
  type Predicate,
  ResultListSchema,
  type ReviewRole,
  renderPullRequest,
} from '@invitedhands/protocol';
import { andQuality, DAY, decideAgain, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/**
 * When no volunteer comes, people of the project finish the checks themselves. They can merge anything anyway, so most of
 * this is about saying so. The label in these tests comes from `maintainer`, and the project belongs to `acme`.
 */

const ALL: ReviewRole[] = ['correctness', 'security', 'test_run', 'final'];
const NO: Partial<Predicate> = {
  verdict: 'fail',
  findings: [
    ...[{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2, summary: 'Wrong now.' }],
  ] as Predicate['findings'],
};
const mine = (issue?: number) => ({ repositories: [REPO], finish: issue === undefined ? {} : { issue } });
const later = (w: World, days = 7): void => {
  w.now += days * DAY + 2 * HOUR;
};
/** What the maintainer reads in the pull request. The program sends it only when it makes the same from the evidence. */
const textFor = async (w: World, by: Person, task: string): Promise<string> => {
  const { status, body } = await w.release<{ authorization: Envelope }>(by, task);
  assert.equal(status, 200, JSON.stringify(body));
  const release = (await openRelease(body.authorization, w.keys.board.publicKey, w.now))!;
  const found = await w.send(null, 'GET', `/v1/evidence/${release.candidate_digest}`);
  const evidence = EvidenceSchema.parse(found.body);
  const said = evidence.attestations.map(({ envelope, assigned_role }) => ({
    role: assigned_role,
    predicate: (JSON.parse(atob(envelope.payload)) as { predicate: Predicate }).predicate,
  }));
  const own = said.find(({ role }) => role === 'implementer')!.predicate;
  const rendered = renderPullRequest({
    ...evidence,
    gate: await decideAgain(evidence),
    implementer_summary: own.summary,
    author: { owner: by.login, agent: own.agent },
    test_run: said.find(({ role }) => role === 'test_run')!.predicate.test_run,
    evidence_url: evidenceUrl(w.config.origin, release.candidate_digest, REPO),
    evidence_digest: await evidenceDigest(evidence),
  });
  assert.equal(rendered.body, release.body);
  return release.body;
};

/** One check after the other until nothing is left, as the program does it. */
async function finishAll(w: World, person: Person, over: Partial<Predicate> = {}): Promise<string[]> {
  const done: string[] = [];
  for (let round = 0; round < 6; round++) {
    const { work } = await w.claim(person, ALL, mine(1));
    if (!work) return done;
    done.push(work.lease.role);
    const answer = await w.submitReview(person, work, over);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  return done;
}
const openChecks = async (w: World) =>
  ResultListSchema.parse((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).body).open_checks!;
const why = async (w: World, person: Person): Promise<string> =>
  (await w.claim(person, ALL, mine())).reasons.join();

test('after a week whoever put the label on finishes all checks, and everything says who it was', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const boss = await w.stranger('maintainer');
  assert.match(await why(w, boss), /^Volunteers come first\. From .* on you can do the checks/);
  const [open] = await openChecks(w);
  assert.deepEqual([open!.number, open!.missing], [1, ['correctness', 'security', 'test_run']]);
  assert.ok(open!.yours_from! >= w.now + 7 * DAY && open!.yours_from! <= w.now + 7 * DAY + HOUR);

  later(w);
  assert.match(await why(w, await w.person('neighbour')), /^This account may not finish the checks here/);
  assert.deepEqual(await finishAll(w, boss), ['correctness', 'security', 'test_run']);
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(await openChecks(w), []);

  const text = await textFor(w, author, task);
  assert.match(text, /Checked by the project itself\.\*\* No volunteer came within 7 days\./);
  assert.match(text, /one account of this project did 3 checks, and none of them is an independent review/);
  assert.doesNotMatch(text, /other volunteers/);

  const { gate, freshness } = EvidenceSchema.parse(
    (await w.send(null, 'GET', `/v1/evidence/${digest}`)).body,
  );
  const ids = gate.checks.map(({ id }) => id);
  assert.ok(ids.includes('own_checks') && ids.includes('own_test_run'));
  assert.ok(!ids.includes('independent_test_run'), 'other programs read this name');
  assert.ok(freshness.some(({ detail }) => /^this version waited 1[67]\d hours for volunteers/.test(detail)));
});

test('a check that they got like a volunteer is still named as one by the project', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const [boss, bob, cleo] = (await w.people('maintainer', 'bob', 'cleo')) as [Person, Person, Person];
  await w.submitReview(boss, await w.mustClaim(boss, ['correctness']));
  await w.submitReview(bob, await w.mustClaim(bob, ['security']));
  await w.submitReview(cleo, await w.mustClaim(cleo, ['test_run']));
  assert.equal(w.state(task), 'qualified');
  const text = await textFor(w, author, task);
  assert.match(
    text,
    /Somebody of this project also helps as a volunteer and got a check of it like everybody else\./,
  );
  assert.match(text, /one account of this project did one check, and that is no independent review/);
  assert.doesNotMatch(text, /No volunteer/);
});

test('nobody writes a time into a check that is older than its job', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const boss = await w.person('maintainer');
  later(w);
  const work = await w.mustClaim(boss, ['correctness'], mine(1));
  const ago = (minutes: number): Partial<Predicate> => ({
    started_at: w.now - (minutes + 1) * MINUTE,
    finished_at: w.now - minutes * MINUTE,
  });
  const { status, body } = await w.submitReview(boss, work, ago(8 * 24 * 60));
  assert.equal(status, 422);
  assert.match(JSON.stringify(body), /was finished before this job was given out/);
  assert.equal((await w.submitReview(boss, work, ago(3))).status, 200, 'a clock can be a little slow');
  assert.deepEqual(await finishAll(w, boss), ['security', 'test_run']);
  assert.equal(w.state(task), 'qualified');
});

test('a job that begins and ends within one hour fits, although only the hour is signed', async () => {
  const w = await World.create();
  const hour = Math.ceil(w.now / HOUR) * HOUR;
  const at = (minute: number): void => {
    w.now = hour + minute * MINUTE;
  };
  at(46);
  const { author, task } = await w.candidate();
  const signed: Partial<Predicate> = { started_at: hour, finished_at: hour };
  const bob = await w.person('bob');
  const work = await w.mustClaim(bob, ['correctness']);
  at(50);
  const { status, body } = await w.submitReview(bob, work, signed);
  assert.equal(status, 200, JSON.stringify(body));

  // The same for the project itself, in the first hour that is theirs.
  const boss = await w.person('maintainer');
  const [open] = await openChecks(w);
  w.now = open!.yours_from! - MINUTE;
  assert.match(await why(w, boss), /^Volunteers come first\./);
  w.now = open!.yours_from! + 46 * MINUTE;
  const mine_from: Partial<Predicate> = { started_at: open!.yours_from!, finished_at: open!.yours_from! };
  assert.deepEqual(await finishAll(w, boss, mine_from), ['security', 'test_run']);
  assert.equal(w.state(task), 'qualified');
  assert.match(await textFor(w, author, task), /No volunteer did the rest within 7 days\./);
});

test('volunteers can still come, and the project only does what is left', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const [ann, bob, boss] = (await w.people('ann', 'bob', 'maintainer')) as [Person, Person, Person];
  const { lease } = await w.mustClaim(bob, ['security']);
  await w.send(bob.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  later(w);
  await w.submitReview(ann, await w.mustClaim(ann, ['correctness']));
  assert.deepEqual(await finishAll(w, boss), ['security', 'test_run']);
  assert.equal(w.state(task), 'qualified');
  const text = await textFor(w, author, task);
  assert.match(text, /assistants of other volunteers did some of the checks/);
  assert.match(text, /No volunteer did the rest within 7 days\./);
  assert.match(text, /One volunteer took a check of it and did not finish it, which can be a warning\./);
});

test('the policy says after how many days, right away or never', async () => {
  const right_away = await World.create({ policy: andQuality(policyText(), 'own_checks_after_days: 0') });
  const { task } = await right_away.candidate();
  assert.equal((await finishAll(right_away, await right_away.person('maintainer'))).length, 3);
  assert.equal(right_away.state(task), 'qualified');

  const never = await World.create({ policy: andQuality(policyText(), 'own_checks_after_days: never') });
  await never.candidate();
  later(never, 10);
  assert.match(await why(never, await never.person('maintainer')), /leaves the checks to volunteers/);
  assert.equal((await openChecks(never))[0]!.yours_from, null);

  // Like a volunteer they still can, and the pull request says whose it was.
  const other = await World.create({ policy: andQuality(policyText(), 'own_checks_after_days: never') });
  const { author, task: change } = await other.candidate();
  const boss = await other.person('maintainer');
  await other.submitReview(boss, await other.mustClaim(boss, ['correctness']));
  await other.restOfRound(change);
  assert.equal(other.state(change), 'qualified');
  const text = await textFor(other, author, change);
  assert.match(text, /Somebody of this project also helps as a volunteer/);
});

test('volunteers get two days for a corrected version, or less when the policy says so', async () => {
  for (const [quality, days] of [
    ['', 2],
    ['own_checks_after_days: 1', 1],
  ] as const) {
    const w = await World.create(quality === '' ? {} : { policy: andQuality(policyText(), quality) });
    const { author, task } = await w.candidate();
    const { secure } = await w.reviewers();
    w.now += (quality === '' ? 6 : 0) * DAY + 20 * HOUR;
    await w.submitReview(secure, await w.mustClaim(secure, ['security']), NO);
    await w.restOfRound(task);
    assert.equal(w.state(task), 'changes_requested');
    const again = await w.mustClaim(author, ['implementer']);
    assert.equal((await w.submitCandidate(author, again, await w.changeset('THREE'))).status, 200);

    const boss = await w.person('maintainer');
    w.now += days * DAY - 2 * HOUR;
    assert.match(
      await why(w, boss),
      /^Volunteers come first\./,
      'the first day is over, and this one is not',
    );
    w.now += 4 * HOUR;
    assert.equal((await finishAll(w, boss)).length, 3);
    assert.equal(w.state(task), 'qualified');
    if (quality !== '') continue;
    const text = await textFor(w, author, task);
    assert.match(
      text,
      /No volunteer came for this version, which waited 2 days\. The work on it began more than 7 days ago\./,
    );
  }
});

test('also what their own AI wrote, but never an objection to it', async () => {
  for (const objects of [false, true]) {
    const w = await World.create();
    const { author: boss, task } = await w.candidate(1, 'maintainer');
    if (objects) {
      const nina = await w.stranger('nina');
      await w.submitReview(nina, await w.mustClaim(nina, ['correctness']), NO);
    }
    later(w);
    const done = await finishAll(w, boss);
    if (!objects) {
      assert.equal(w.state(task), 'qualified');
      assert.match(await textFor(w, boss, task), /whose account also made the change, did/);
      continue;
    }
    assert.ok(!done.includes('correctness'), 'whether it counts is nothing for its author');
    assert.notEqual(w.state(task), 'qualified');
    // The owner is somebody else, and may look again. Then the maintainer reads who decided it.
    w.github.repo(REPO).owned_by_person = true;
    await finishAll(w, await w.person('acme'));
    assert.equal(w.state(task), 'qualified');
    const text = await textFor(w, boss, task);
    assert.match(text, /One objection by somebody who is new here did not count, because the/);
    assert.match(text, /project itself, for the account acme, looked at the same after that/);
  }
});

test('an objection by the project stops the change like any other', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  later(w);
  await finishAll(w, await w.person('maintainer'), NO);
  assert.equal(w.state(task), 'changes_requested');
});

test('GitHub is asked whether they have a say, for the job and again for the permission', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const boss = await w.person('maintainer');
  later(w);
  w.github.repo(REPO).collaborators = [];
  assert.match(await why(w, boss), /as long as they have rights in the project/);
  w.github.repo(REPO).collaborators = ['maintainer'];
  await finishAll(w, boss);
  assert.equal(w.state(task), 'qualified');
  w.github.repo(REPO).collaborators = [];
  const late = await w.release(author, task);
  assert.equal(late.status, 409, JSON.stringify(late.body));
  assert.match(JSON.stringify(late.body), /has no say in it any more/);
});

test('a trusted reviewer who did a review has had the last look, and not with a test run alone', async () => {
  const policy = andQuality(policyText(), 'trusted_reviewers: [Tess]');
  const both = await World.create({ policy });
  const { task } = await both.candidate();
  const tess = await both.person('tess');
  assert.equal((await both.claim(tess, ['correctness', 'security'])).work, null, 'not before that');
  later(both);
  assert.deepEqual(await finishAll(both, tess), ['correctness', 'security', 'test_run']);
  assert.equal(both.state(task), 'qualified');

  const tests = await World.create({ policy });
  const other = await tests.candidate();
  const [ann, bob, again] = (await tests.people('ann', 'bob', 'tess')) as [Person, Person, Person];
  await tests.submitReview(ann, await tests.mustClaim(ann, ['correctness']));
  await tests.submitReview(bob, await tests.mustClaim(bob, ['security']));
  later(tests);
  assert.deepEqual(await finishAll(tests, again), ['test_run', 'final']);
  assert.equal(tests.state(other.task), 'qualified');
});

test('where one review is enough, a look for safety is no look at whether the change is right', async () => {
  const quality = 'trusted_reviewers: [Tess], independent_reviews: 1';
  const w = await World.create({ policy: andQuality(policyText(), quality) });
  const { task } = await w.candidate();
  later(w);
  assert.deepEqual(await finishAll(w, await w.person('tess')), ['security', 'test_run', 'final']);
  assert.equal(w.state(task), 'qualified');
});

test('own checks have a limit of their own and take nothing from the work for others', async () => {
  const w = await World.create();
  await w.candidate();
  const boss = await w.person('maintainer');
  later(w);
  await finishAll(w, boss);
  const rows = w.driver.exec(
    `SELECT apart FROM participation WHERE outcome IS NULL AND role <> 'implementer'`,
  );
  assert.deepEqual(
    rows.map(({ apart }) => apart),
    [2, 2, 2],
  );
});

/** The owner makes the final check, as our setup suggests, and Tess is on the same list. */
const LISTED = andQuality(policyText(), 'trusted_reviewers: [acme, Tess]');
const REVIEWS: ReviewRole[] = ['correctness', 'security'];
const offered = async (w: World, person: Person, roles = ALL): Promise<string | null> =>
  (await w.claim(person, roles, { repositories: [REPO] })).work?.lease.role ?? null;
const twoDays = (w: World): void => {
  w.now += 2 * DAY;
};

test('the owner does the review that nobody known took for two days, and still has the last look after it', async () => {
  const w = await World.create({ policy: LISTED });
  const { author, task, digest } = await w.candidate();
  const [owner, tess, ann, cleo] = (await w.people('acme', 'tess', 'ann', 'cleo')) as [
    ...[Person, Person, Person, Person],
  ];
  const begun = await w.mustClaim(ann, ['correctness']);
  await w.submitReview(ann, begun);
  assert.equal(await offered(w, owner), null, 'volunteers have two days');
  twoDays(w);
  assert.equal(await offered(w, tess), null, 'a name on the list is not enough');
  const work = await w.mustClaim(owner, ALL, { repositories: [REPO] });
  assert.equal(work.lease.role, 'security');
  assert.equal((await w.submitReview(owner, work)).status, 200);
  assert.equal(await offered(w, owner), null, 'one review, and neither the tests nor the last look');
  await w.review(cleo, 'test_run');
  assert.equal(w.state(task), 'independent_review', 'the review was no last look');
  await w.review(owner, 'final');
  assert.equal(w.state(task), 'qualified');

  const text = await textFor(w, author, task);
  assert.match(
    text,
    /\*\*Checked by the project itself\.\*\* The account `?acme`? of this project did the security review and the final check, so only one independent account reviewed this change\.\n/,
  );
  assert.match(text, /- Security review: done .* for the account `?acme`? of this project\./);
  const { gate } = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
  const threshold = gate.checks.find(({ id }) => id === 'review_threshold')!;
  assert.equal(threshold.detail, '2 reviews by 2 accounts, 1 of them by the project itself');
  assert.deepEqual(w.errors, []);
});

test('without a finished review by a volunteer it stays at seven days, also for the owner', async () => {
  const w = await World.create({ policy: LISTED });
  const { task } = await w.candidate();
  const [owner, ann] = (await w.people('acme', 'ann')) as [Person, Person];
  twoDays(w);
  assert.equal(await offered(w, owner), null, 'nobody reviewed it');
  const begun = await w.mustClaim(ann, ['correctness']);
  assert.equal(await offered(w, owner), null, 'ann has only begun');
  await w.send(ann.key, 'POST', `/v1/leases/${begun.lease.id}/release`, { fence: begun.lease.fence });
  assert.equal(await offered(w, owner), null, 'and gave it back');
  later(w, 5);
  assert.deepEqual(await finishAll(w, owner), ['correctness', 'security', 'test_run']);
  assert.equal(w.state(task), 'qualified');
});

test('where the project leaves all checks to volunteers, the owner does not step in either', async () => {
  const w = await World.create({
    policy: LISTED.replace('quality: {', 'quality: {own_checks_after_days: never, '),
  });
  await w.candidate();
  await w.review(await w.person('ann'), 'correctness');
  twoDays(w);
  assert.equal(await offered(w, await w.person('acme'), REVIEWS), null);
  assert.equal(await offered(w, await w.person('bob'), REVIEWS), 'security');
});

test('what the owner wrote is never theirs to review, and somebody new who objects is no other review', async () => {
  const own = await World.create({ policy: LISTED });
  const { author: owner } = await own.candidate(1, 'acme');
  await own.review(await own.person('ann'), 'correctness');
  twoDays(own);
  assert.equal(await offered(own, owner, REVIEWS), null);

  const w = await World.create({ policy: LISTED });
  await w.candidate();
  await w.review(await w.stranger('nina'), 'correctness', NO);
  twoDays(w);
  assert.equal(await offered(w, await w.person('acme'), REVIEWS), null);
});

test('whoever put the label on has to have a say at GitHub, and gets other work without one', async () => {
  const policy = andQuality(policyText(), 'trusted_reviewers: [maintainer]');
  const w = await World.create({ policy });
  const { task } = await w.candidate();
  const [boss, ann] = (await w.people('maintainer', 'ann')) as [Person, Person];
  await w.review(ann, 'correctness');
  twoDays(w);
  w.github.repo(REPO).collaborators = [];
  const none = await w.claim(boss, REVIEWS, { repositories: [REPO] });
  assert.equal(none.work, null);
  assert.doesNotMatch(none.reasons.join(), /may not finish the checks/, 'it asked for any work');
  w.github.repo(REPO).collaborators = ['maintainer'];
  await w.review(boss, 'security');
  await w.review(await w.person('cleo'), 'test_run');
  await w.review(boss, 'final');
  assert.equal(w.state(task), 'qualified');
});

test('when the volunteer is blocked after that, the review of the owner counts only with another one', async () => {
  const w = await World.create({ policy: LISTED });
  const { task } = await w.candidate();
  const [owner, ann, bob, cleo, dora] = (await w.people('acme', 'ann', 'bob', 'cleo', 'dora')) as [
    ...[Person, Person, Person, Person, Person],
  ];
  await w.review(ann, 'correctness');
  twoDays(w);
  await w.review(owner, 'security');
  await w.review(cleo, 'test_run');
  await w.admin({ action: 'revoke_owner', login: 'ann' });
  assert.equal(await offered(w, owner), null);
  await w.review(bob, 'correctness');
  assert.equal(await offered(w, dora, ['security']), null, 'nobody has to do that one again');
  await w.review(owner, 'final');
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(w.errors, []);
});

test('where reviewers are drawn, the owner steps in after two days without a draw', async () => {
  const w = await World.create({ policy: LISTED });
  for (const owner of ['beta', 'gamma']) {
    w.addRepo({ owner, name: 'gears' }, LISTED);
    await w.register(await w.person(`other-${owner}`), { owner, name: 'gears' });
  }
  const { author, task } = await w.candidate();
  const [owner, tess, ann, cleo] = (await w.people('acme', 'tess', 'ann', 'cleo')) as [
    Person,
    Person,
    Person,
    Person,
  ];
  const reviewer = async (person: Person, role: ReviewRole): Promise<void> => {
    const { work } = await w.claim(person, [role], { repositories: [REPO] });
    assert.equal(work?.lease.role, role);
    await w.submitReview(person, work!);
  };
  await reviewer(ann, 'correctness');
  assert.equal(await offered(w, owner), null);
  twoDays(w);
  await reviewer(owner, 'security');
  const [row] = w.driver.exec(
    `SELECT assigned FROM attestations WHERE task_id = ? AND role = 'security'`,
    task,
  );
  assert.equal(row!.assigned, 'steps_in');
  await reviewer(cleo, 'test_run');
  await reviewer(tess, 'final');
  assert.equal(w.state(task), 'qualified');

  const text = await textFor(w, author, task);
  assert.match(
    text,
    /\*\*Checked by the project itself\.\*\* Nobody took this review for two days\. So one account of this project did one check, and that is no independent review:/,
  );
  assert.doesNotMatch(text, /Somebody of this project also helps as a volunteer/);
});

test('a new version keeps own_checks.from in sync so steps_in cannot skip the final check', async () => {
  const w = await World.create({ policy: LISTED });
  // Start on a full hour so the window between the old and new `own_checks.from` is exact.
  const t0 = Math.ceil(w.now / HOUR) * HOUR;
  w.now = t0;
  const { author, task } = await w.candidate();
  const [owner, ann, cleo] = (await w.people('acme', 'ann', 'cleo')) as [Person, Person, Person];
  await w.review(ann, 'correctness', NO);
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');

  w.now = t0 + 5 * DAY + HOUR;
  const again = await w.mustClaim(author, ['implementer']);
  assert.equal((await w.submitCandidate(author, again, await w.changeset('THREE'))).status, 200);

  w.now = t0 + 7 * DAY + 1.5 * HOUR;
  await w.review(ann, 'correctness');
  await w.review(cleo, 'test_run');
  const work = await w.mustClaim(owner, ALL, { repositories: [REPO] });
  assert.equal(work.lease.role, 'security');
  assert.equal((await w.submitReview(owner, work)).status, 200);
  assert.equal(w.state(task), 'independent_review', 'steps_in must not count as the final check');
  assert.equal(await offered(w, owner), 'final');

  await w.review(owner, 'final');
  assert.equal(w.state(task), 'qualified');
  const text = await textFor(w, author, task);
  assert.match(
    text,
    /\*\*Checked by the project itself\.\*\* The account `?acme`? of this project did the security review and the final check, so only one independent account reviewed this change\.\n/,
  );
  assert.deepEqual(w.errors, []);
});
