import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PLAN_LABEL,
  digestOf,
  type Evidence,
  EvidenceSchema,
  type IssueSnapshot,
  openPlanReport,
  type PlanAnswer,
  PlanAnswerSchema,
  planChangeset,
  planDigest,
  type RepoEntry,
  type Said,
  URI,
} from '@invitedhands/protocol';
import {
  addPart,
  asked,
  change,
  hand,
  LARGE,
  large,
  message,
  named,
  objection,
  PATH,
  PLANS,
  POLICY,
  planFor,
  planned,
  QUEUE,
  review,
  start,
} from './planned.ts';
import {
  type Answer,
  andQuality,
  DAY,
  decideAgain,
  HEAD,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  SPONSOR,
  START,
  World,
} from './world.ts';

/** Volunteers suggest how to split large work. */

const ask = (w: World, issue = LARGE): Promise<Answer> => w.send(null, 'GET', `${PATH}/${issue}`);
async function answerOf(w: World, issue = LARGE): Promise<PlanAnswer> {
  const answer = await ask(w, issue);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return PlanAnswerSchema.parse(answer.body);
}
const report = async (w: World, evidence: Evidence | null) => {
  const opened = await openPlanReport(evidence!.certificate, w.config.key.publicKey);
  assert.ok(opened, 'signed by this board');
  return opened;
};

// ---------------------------------------------------------------- who gets it

test('an issue that waits for a plan goes only to people who agreed to write plans, and never as ordinary work', async () => {
  const w = await start(POLICY);
  const [ann, paula] = await w.people('ann', 'paula');
  // Both labels: the maintainer once wanted it done, and now wants it split first.
  large(w, LARGE, {
    labels: ['ai-contribution-welcome', 'documentation', DEFAULT_PLAN_LABEL.toUpperCase()],
    label_events: [
      { label: 'ai-contribution-welcome', actor: 'maintainer', at: START - DAY },
      ...asked(START - HOUR),
    ],
  });
  assert.equal((await w.claim(ann!, ['implementer'], { profiles: ['node-test'] })).work, null);
  const refused = await w.claim(ann!, ['implementer'], named(LARGE, { profiles: ['node-test'] }));
  assert.equal(refused.work, null);
  assert.match(refused.reasons.join(), /asked for a suggestion how to split this issue/);
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  assert.equal(body.repositories[0]!.implementations_wanted, 0);

  // Nothing is run for a plan, so it needs no tests on this computer.
  const { task, lease, candidate } = await w.mustClaim(paula!, ['implementer'], { ...PLANS, profiles: [] });
  assert.deepEqual(
    [task.type, task.issue.number, lease.role, candidate],
    ['plan', LARGE, 'implementer', null],
  );
  assert.deepEqual(task.acceptance_criteria, ['The second line is correct'], 'what the whole has to achieve');
  assert.equal((await w.claim(ann!, ['implementer'], named(LARGE, PLANS))).work, null, 'one at a time');
});

test('a label for plans that nobody with the right to put it on is no request, and says why', async () => {
  const w = await start();
  const ann = await w.person('ann');
  const ordinary = { label: 'ai-contribution-welcome', actor: 'maintainer', at: START - DAY };
  large(w, LARGE, {
    labels: ['ai-contribution-welcome', 'documentation', DEFAULT_PLAN_LABEL],
    label_events: [ordinary, { label: DEFAULT_PLAN_LABEL, actor: null, at: START - HOUR }],
  });
  const { work, reasons } = await w.claim(ann, ['implementer'], named(LARGE, PLANS));
  assert.equal(work, null);
  assert.match(reasons.join(), /^Volunteers cannot take this issue now/);
  const { body } = await w.send<{ refused: { reason: Said }[] }>(
    null,
    'GET',
    '/v1/repos/acme/widgets/results',
  );
  assert.deepEqual(
    body.refused.map(({ reason }) => reason.says),
    ['label_by_program'],
  );
  // Without that label it is ordinary work again.
  large(w, LARGE, { labels: ['ai-contribution-welcome', 'documentation'], label_events: [ordinary] });
  assert.equal((await w.mustClaim(ann, ['implementer'], named(LARGE))).task.type, 'documentation');
});

test('plans have a limit of their own, and the limits for changes and pull requests do not count for them', async () => {
  const w = await start(POLICY.replace('[documentation]', '[documentation], max_active: 1'));
  large(w, 11);
  w.addIssue(1);
  w.addIssue(2);
  const [ann, paula, quinn, bob] = await w.people('ann', 'paula', 'quinn', 'bob');
  await w.mustClaim(ann!, ['implementer'], named(1));
  assert.equal((await w.mustClaim(paula!, ['implementer'], named(LARGE, PLANS))).task.type, 'plan');
  const second = await w.claim(quinn!, ['implementer'], named(11, PLANS));
  assert.match(second.reasons.join(), /^This project takes nothing new for now/);
  assert.equal((await w.claim(quinn!, ['implementer'], PLANS)).work, null);
  const { calls } = w.github;
  await w.claim(quinn!, ['implementer'], PLANS);
  assert.equal(w.github.calls, calls, 'nothing is read on GitHub for a plan that cannot start');
  const change = await w.claim(bob!, ['implementer'], named(2));
  assert.match(change.reasons.join(), /^This project takes nothing new for now/);
});

test('whoever writes plans gets one before ordinary work, and ordinary work when none waits', async () => {
  const w = await start(policyText('plans: {max_active: 5}\n'));
  for (let issue = 1; issue <= 9; issue++) w.addIssue(issue);
  for (let issue = 11; issue <= 14; issue++) large(w, issue);
  w.now += 11 * MINUTE;
  // More than one, because by chance the first could be a plan anyway.
  for (const login of ['paula', 'pia', 'petra', 'pavel', 'paco'])
    assert.equal((await w.mustClaim(await w.person(login), ['implementer'], PLANS)).task.type, 'plan', login);
  assert.equal(
    (await w.mustClaim(await w.person('quinn'), ['implementer'], PLANS)).task.type,
    'documentation',
  );
});

test('a plan is read by two people, and there is nothing to run', async () => {
  const w = await start(
    andQuality(
      `${POLICY}review_checklist: {correctness: [Every page has a title.]}\n`,
      'independent_reviews: 4',
    ),
  );
  const [paula, tess, rhea] = await w.people('paula', 'tess', 'rhea');
  await hand(w, paula!, await w.mustClaim(paula!, ['implementer'], PLANS));
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  assert.equal(body.repositories[0]!.reviews_wanted, 2);
  assert.equal((await w.claim(tess!, ['test_run'])).work, null);
  assert.equal((await w.claim(paula!, ['correctness', 'security'])).work, null, 'not by its author');
  // The maintainer's checklist is about changes, so nobody has to answer it here.
  const work = await w.mustClaim(rhea!, ['correctness', 'security', 'test_run']);
  assert.deepEqual(work.candidate!.changeset, await change());
  assert.equal((await w.submitReview(rhea!, work)).status, 200);
});

test('a plan has no last look, and whoever is trusted may write or read one like everybody else', async () => {
  const w = await start(andQuality(POLICY, 'trusted_reviewers: [Mona, Rhea], independent_reviews: 1'));
  const [mona, rhea] = await w.people('mona', 'rhea');
  const work = await w.mustClaim(mona!, ['implementer'], named(LARGE, PLANS));
  await hand(w, mona!, work);
  await w.submitReview(rhea!, await w.mustClaim(rhea!, ['correctness']));
  assert.equal(
    w.state(work.task_id),
    'independent_review',
    'two people read a plan, whatever the policy says',
  );
  await review(w, 'silas', 'security');
  assert.equal(w.state(work.task_id), 'checked');
});

test('rules of the project about people hold for plans, and rules about changes do not', async () => {
  const w = await start();
  const paula = await w.person('paula');
  const rules = (extra: string): void => {
    w.github.repo(REPO).files['AGENTS-CONTRIBUTING.md'] =
      `---\nversion: 1\nhelp_docs: {enabled: true, scope: "label:documentation", output: pr}\n${extra}---\n`;
  };
  // This one opens only issues with another label, and only for pull requests.
  rules('limits: {max_open_agent_contributions: 1, max_per_contributor_per_week: 1, cooldown_hours: 24}\n');
  const work = await w.mustClaim(paula, ['implementer'], named(LARGE, PLANS));
  assert.equal(work.task.type, 'plan');

  const x = await start();
  x.github.repo(REPO).files['.github/VOUCHED.td'] = 'github:somebody\n-github:paula\n';
  const blocked = await x.claim(await x.person('paula'), ['implementer'], named(LARGE, PLANS));
  assert.equal(blocked.work, null);
  assert.match(blocked.reasons.join(), /this account is not among them/);
});

test('whoever took the whole issue on another platform does not stop a plan the maintainer asked for', async () => {
  const w = await start();
  w.addIssue(1);
  const request = {
    number: 50,
    title: '[request] acme/widgets',
    author: 'maintainer',
    labels: ['open'],
    updated_at: START,
    body: '### Repository\n\nacme/widgets\n\n### What do you need?\n\nFix the guide',
  };
  w.lists.issues.set(QUEUE, { items: [request], complete: true });
  const [paula, olga] = await w.people('paula', 'olga');
  assert.match(
    (await w.claim(olga!, ['implementer'], named(1))).reasons.join(),
    /^Somebody is already working on this issue/,
  );
  assert.equal((await w.mustClaim(paula!, ['implementer'], named(LARGE, PLANS))).task.type, 'plan');
});

// ---------------------------------------------------------------- objections and the report

test('without an objection the plan is reported at once, and anybody can check the report', async () => {
  const w = await start();
  const { work } = await planned(w);
  assert.equal(w.state(work.task_id), 'checked');
  const { state, evidence } = await answerOf(w);
  assert.equal(state, 'ready');
  const { certificate, ...bundle } = EvidenceSchema.parse(evidence);
  assert.deepEqual(await report(w, evidence), {
    schema: URI.planReport,
    repository: REPO,
    issue: LARGE,
    result: 'no_objection',
    issue_digest: work.task.issue.content_digest,
    baseline_commit: HEAD,
    written_by: 'Paula',
    read_by: ['rhea', 'silas'],
    plan_digest: await planDigest(planFor('The guide uses the new words.')),
    candidate_digest: bundle.candidate_digest,
    task_digest: work.task_digest,
    policy_digest: work.task.policy_digest,
    evidence_digest: await digestOf(bundle),
    issued_at: w.now,
  });
  const again = await decideAgain(evidence);
  assert.deepEqual([again.decision, again.checks], ['qualified', bundle.gate.checks]);
  assert.ok(certificate);
});

test('an objection sends the plan back, and whoever is there gets the earlier one and the reasons', async () => {
  const w = await start();
  const [paula, quinn] = (await w.people('paula', 'quinn')) as [Person, Person];
  const first = await w.mustClaim(paula, ['implementer'], PLANS);
  await hand(w, paula, first);
  await review(w, 'rhea', 'correctness', objection());
  assert.equal(w.state(first.task_id), 'independent_review', 'the other one looks first');
  await review(w, 'silas', 'security');
  assert.equal(w.state(first.task_id), 'changes_requested');
  assert.equal((await answerOf(w)).state, 'in_work');
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  assert.equal(body.repositories[0]!.implementations_wanted, 1, 'computers in the background come for it');

  assert.equal((await w.claim(paula, ['implementer'])).work, null, 'they changed their mind about plans');
  const back = await w.mustClaim(paula, ['implementer'], PLANS);
  assert.deepEqual([back.task_id, back.revision], [first.task_id, 1]);
  assert.deepEqual(back.candidate!.changeset, await change());
  assert.match(back.feedback[0]!.summary, /Nobody updates the index/);
  // The answer got lost.
  assert.deepEqual((await w.mustClaim(paula, ['implementer'], PLANS)).candidate, back.candidate);
  const { lease } = back;
  await w.send(paula.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  assert.equal((await w.claim(paula, ['implementer'], PLANS)).work, null, 'others go first now');
  const later = await w.mustClaim(quinn, ['implementer'], named(LARGE, PLANS));
  assert.deepEqual([later.task_id, later.revision, later.candidate], [first.task_id, 2, back.candidate]);
});

test('after the last attempt the plan is reported with the objections instead of being thrown away', async () => {
  const w = await start();
  const [paula, quinn] = (await w.people('paula', 'quinn')) as [Person, Person];
  let task = '';
  for (const [index, goal] of ['First goal.', 'Second goal.', 'Third goal.'].entries()) {
    // Whoever got two versions back lets others go first.
    const writer = index === 2 ? quinn : paula;
    const work = await w.mustClaim(writer, ['implementer'], PLANS);
    task = work.task_id;
    assert.equal(work.revision, index);
    await hand(w, writer, work, goal);
    await review(w, `silas-${index}`, 'security');
    await review(w, `rhea-${index}`, 'correctness', objection());
  }
  assert.equal(w.state(task), 'checked');
  const { state, evidence } = await answerOf(w);
  assert.equal(state, 'ready');
  assert.equal(evidence!.gate.decision, 'changes_requested');
  const { result, read_by, plan_digest } = await report(w, evidence);
  assert.deepEqual([result, read_by.toSorted()], ['objections', ['rhea-2', 'silas-2']]);
  assert.equal(plan_digest, await planDigest(planFor('Third goal.')));
  assert.equal(evidence!.attestations.length, 3);
  assert.equal((await w.claim(await w.person('olga'), ['implementer'], named(LARGE, PLANS))).work, null);
});

test('something else than a plan, or one that cannot be carried out, never reaches a reader', async () => {
  const w = await start();
  const [paula, quinn] = await w.people('paula', 'quinn');
  const wrong = await w.submitCandidate(paula!, await w.mustClaim(paula!, ['implementer'], PLANS));
  assert.equal(wrong.body.state, 'rejected');
  assert.equal(wrong.body.checks.find(({ id }) => id === 'plan_format')!.status, 'fail');
  const loop = planFor('A goal.');
  loop.parts[0]!.after = ['writing'];
  loop.parts[1]!.after = ['reading'];
  const work = await w.mustClaim(quinn!, ['implementer'], PLANS);
  const answer = await w.submitCandidate(quinn!, work, await planChangeset(loop, HEAD));
  assert.match(JSON.stringify(answer.body.checks), /some parts wait for each other/);

  const gone = await ask(w);
  assert.equal(gone.status, 410);
  assert.match(message(gone.body), /nobody managed to write one.*take the label off and put it on again/);
  large(w, LARGE, { label_events: asked(w.now) });
  assert.equal((await w.mustClaim(await w.person('rob'), ['implementer'], PLANS)).task.epoch, 2);
});

test('a plan never becomes a pull request, and its code looks like nobody’s finished change', async () => {
  const w = await start();
  const { paula, work } = await planned(w);
  const { candidate_digest } = await w.status(paula, work.task_id);
  const release = await w.release(paula, work.task_id, SPONSOR);
  assert.equal(release.status, 409);
  assert.match(message(release.body), /^This work cannot be sent now/);
  const submitted = { pull_request: 7 };
  assert.equal(
    (await w.send(paula.key, 'POST', `/v1/tasks/${work.task_id}/submitted`, submitted)).status,
    409,
  );
  for (const key of [null, paula.key])
    assert.equal((await w.send(key, 'GET', `/v1/evidence/${candidate_digest}`)).status, 404);
  assert.equal(w.count('releases'), 0);
  const list = await w.send<{ results: unknown[] }>(null, 'GET', '/v1/repos/acme/widgets/results');
  assert.deepEqual(list.body.results, []);
});

test('real maintainers get no plan that a simulated agent wrote or read', async () => {
  const w = await start();
  const paula = await w.person('paula');
  const work = await w.mustClaim(paula, ['implementer'], PLANS);
  const refused = await w.submitCandidate(paula, work, await change(), { mode: 'simulated' });
  assert.equal(refused.status, 422);
  await hand(w, paula, work);
  const rhea = await w.person('rhea');
  const seat = await w.mustClaim(rhea, ['correctness']);
  assert.equal((await w.submitReview(rhea, seat, { mode: 'simulated' })).status, 422);
});

test('work on a plan stops when the maintainer changes their mind or the text changes', async () => {
  const changes: Partial<IssueSnapshot>[] = [
    { labels: [] },
    { body: 'Do something else.' },
    { parts: { total: 3, completed: 0 } },
  ];
  for (const change of changes) {
    const w = await start();
    const paula = await w.person('paula');
    const work = await w.mustClaim(paula, ['implementer'], PLANS);
    await hand(w, paula, work);
    Object.assign(w.issue(LARGE), change);
    assert.equal((await w.claim(await w.person('rhea'), ['correctness'])).work, null);
    assert.equal(w.state(work.task_id), 'cancelled');
  }
  // The project itself may go on in the meantime. A maintainer may also have taken the issue on.
  const w = await start();
  const paula = await w.person('paula');
  await hand(w, paula, await w.mustClaim(paula, ['implementer'], PLANS));
  w.github.repo(REPO).head = 'c'.repeat(40);
  w.issue(LARGE).assignees = ['maintainer'];
  await review(w, 'rhea', 'correctness');
  await review(w, 'silas', 'security');
  assert.equal((await answerOf(w)).state, 'ready');
});

// ---------------------------------------------------------------- the public answer

test('the answer says how far the plan is, and a new request replaces an older plan', async () => {
  const w = await start();
  const [paula, quinn] = await w.people('paula', 'quinn');
  assert.equal((await ask(w, 99)).status, 404);
  assert.equal((await w.send(null, 'GET', '/v1/repos/acme/others/plans/10')).status, 404);
  const waiting = await ask(w);
  assert.deepEqual(waiting.body, { state: 'waiting', evidence: null });
  assert.equal(waiting.headers.get('access-control-allow-origin'), '*');
  assert.equal(waiting.headers.get('cache-control'), 'public, max-age=60');

  const work = await w.mustClaim(paula!, ['implementer'], PLANS);
  assert.deepEqual((await ask(w)).body, { state: 'in_work', evidence: null });
  await w.send(paula!.key, 'POST', `/v1/leases/${work.lease.id}/release`, { fence: work.lease.fence });
  assert.equal((await answerOf(w)).state, 'waiting', 'they gave it back');
  await hand(w, quinn!, await w.mustClaim(quinn!, ['implementer'], PLANS));
  await review(w, 'rhea', 'correctness');
  assert.equal((await answerOf(w)).state, 'in_work');
  await review(w, 'silas', 'security');
  assert.equal((await answerOf(w)).state, 'ready');

  w.now += HOUR;
  large(w, LARGE, { label_events: asked(w.now - MINUTE) });
  assert.equal((await answerOf(w)).state, 'ready', 'until somebody begins');
  const rob = await w.person('rob');
  const again = await w.mustClaim(rob, ['implementer'], PLANS);
  assert.deepEqual(await answerOf(w), { state: 'in_work', evidence: null });
  await w.send(rob.key, 'POST', `/v1/leases/${again.lease.id}/release`, { fence: again.lease.fence });
  assert.equal((await answerOf(w)).state, 'waiting', 'the older plan does not come back');
});

test('a maintainer who has just put the label on gets an answer without waiting for a volunteer', async () => {
  const w = await World.create({ policy: POLICY });
  await w.register(await w.person('founder'));
  assert.equal((await ask(w)).status, 404);
  w.now += 11 * MINUTE;
  large(w);
  assert.equal((await answerOf(w)).state, 'waiting');
  const { calls } = w.github;
  for (let i = 0; i < 20; i++) assert.equal((await ask(w, 77)).status, 404);
  assert.equal(w.github.calls, calls, 'the list is read once in ten minutes, however often somebody asks');
  const gears = { owner: 'acme', name: 'gears' };
  w.addRepo(gears, POLICY);
  await w.register(await w.person('second'), gears);
  w.now += MINUTE;
  w.addIssue(3, { labels: [DEFAULT_PLAN_LABEL], label_events: asked(START - DAY) }, gears);
  const other = await w.send(null, 'GET', '/v1/repos/acme/gears/plans/3');
  assert.equal(other.body.state, 'waiting', 'and all those questions take nothing away from other projects');
  w.now += 11 * MINUTE;
  w.github.outage = 'down';
  assert.equal((await ask(w, 77)).status, 404, 'without GitHub the last known list has to do');
});

test('when somebody who took part is revoked or leaves, their plan does not count any longer', async () => {
  const w = await start();
  await planned(w);
  await w.admin({ action: 'revoke_owner', login: 'rhea' });
  const gone = await ask(w);
  assert.equal(gone.status, 410);
  assert.match(message(gone.body), /The operator revoked a participant/);

  const x = await start();
  const { paula } = await planned(x);
  assert.equal((await x.send(paula.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal((await ask(x)).status, 410);
  const text = JSON.stringify(
    ['tasks', 'evidence', 'candidates', 'attestations', 'participation', 'issues'].map((table) =>
      x.driver.exec(`SELECT * FROM ${table}`),
    ),
  );
  assert.ok(!/paula/i.test(text), 'nothing about them is left');
});

// ---------------------------------------------------------------- the parts

test('whoever wrote or read a plan reviews none of its parts, but may do one', async () => {
  const w = await start(POLICY.replace('[documentation]', '[documentation], max_active: 5'));
  const [paula, gus, olga] = await w.people('paula', 'gus', 'olga');
  // Before anybody asked for a plan, somebody tried to do the whole. They do not know the plan.
  w.addIssue(LARGE);
  const whole = (await w.mustClaim(olga!, ['implementer'], named(LARGE))).lease;
  await w.send(olga!.key, 'POST', `/v1/leases/${whole.id}/release`, { fence: whole.fence });
  large(w);
  await hand(w, paula!, await w.mustClaim(paula!, ['implementer'], PLANS));
  // Whoever only looked at it and gave it back knows it as well.
  const { lease } = await w.mustClaim(gus!, ['security']);
  await w.send(gus!.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  const rhea = await review(w, 'rhea', 'correctness');
  const silas = await review(w, 'silas', 'security');
  addPart(w, 21);
  addPart(w, 22, null);
  await w.candidate(21);
  const roles = ['correctness', 'security', 'test_run'] as const;
  for (const person of [paula!, gus!, rhea, silas]) {
    const { work, reasons } = await w.claim(person, [...roles], { repositories: [REPO] });
    assert.equal(work, null, person.login);
    assert.ok(!/plan|part/.test(reasons.join()), 'without a word about whose part it is');
  }
  assert.equal((await w.mustClaim(olga!, ['correctness'])).task.issue.number, 21);

  await w.candidate(22);
  assert.equal((await w.mustClaim(rhea, ['correctness'])).task.issue.number, 22, 'other work is theirs');
  addPart(w, 23);
  addPart(w, 24);
  assert.equal((await w.mustClaim(paula!, ['implementer'], named(23))).task.issue.number, 23);
});

test('knowing the plan is no obstacle for the last look, which comes on top of the other reviews', async () => {
  const w = await start(POLICY.replace('[documentation]', '[documentation], max_active: 5'));
  const { rhea } = await planned(w);
  const settings = w.github.repo(REPO).files;
  settings['.github/ai-contributions.yml'] = andQuality(
    POLICY.replace('[documentation]', '[documentation], max_active: 5'),
    'trusted_reviewers: [rhea]',
  );
  addPart(w, 21);
  addPart(w, 22);
  const { task } = await w.candidate(21);
  const pick = { repositories: [REPO] };
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    assert.equal((await w.claim(rhea, [role, 'final'], pick)).work, null);
    const other = await w.person(`other-${role.replace('_', '-')}`);
    await w.submitReview(other, await w.mustClaim(other, [role]));
  }
  await w.submitReview(rhea, await w.mustClaim(rhea, ['final'], pick));
  assert.equal(w.state(task), 'qualified');
});

test('they stay away from the parts for a year, however long the plan itself is kept', async () => {
  const w = await start(POLICY.replace('[documentation]', '[documentation], max_active: 5'));
  const { rhea, work } = await planned(w);
  const pass = (days: number): void => {
    w.now += days * DAY;
    w.store.cleanup();
  };
  pass(89);
  assert.equal((await answerOf(w)).state, 'ready');
  pass(2);
  const gone = await ask(w);
  assert.equal(gone.status, 410);
  assert.match(message(gone.body), /deleted after 90 days/);
  assert.equal(w.state(work.task_id), 'undefined');
  const rows = () =>
    w.driver.exec('SELECT author FROM participation WHERE issue = ?', LARGE).map(({ author }) => author);
  assert.deepEqual(rows(), [null, null, null], 'not whose plan it was');
  addPart(w, 21);
  await w.candidate(21);
  assert.equal((await w.claim(rhea, ['correctness'])).work, null);
  pass(273);
  assert.equal(rows().length, 3);
  pass(2);
  assert.equal(rows().length, 0);
});
