import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  EvidenceSchema,
  NOT_SOLVED_YET,
  type Predicate,
  type RepoEntry,
  type ResultList,
  ResultListSchema,
  toldIn,
  type Unfinished,
  UnfinishedSchema,
  type WentBack,
} from '@invitedhands/protocol';
import { addPart, LARGE, POLICY, planned, start } from './planned.ts';
import { andQuality, DAY, HOUR, type Person, policyText, REPO, saysOf, serious, World } from './world.ts';

/**
 * A change that goes back: everybody looks first, whoever is there writes the next version, and when volunteers cannot
 * go on, the project is asked. The label in these tests comes from `maintainer`.
 */

const NAMED = { repositories: [REPO], issue: 1 };
const PLACE = '/v1/repos/acme/widgets';
const NEWER = 'c'.repeat(40);
const early = (setting = 'suggest_restart_after: 1'): string => andQuality(policyText(), setting);

const listOf = async (w: World): Promise<ResultList> =>
  ResultListSchema.parse((await w.send(null, 'GET', `${PLACE}/results`)).body);
const wentBack = async (w: World): Promise<WentBack[]> => (await listOf(w)).went_back!;
const answer = (w: World, by: Person, body: Record<string, unknown>) =>
  w.send(by.key, 'POST', `${PLACE}/answers`, { issue: 1, ...body });
const inFull = async (w: World, by: Person): Promise<Unfinished> => {
  const { status, body } = await w.send(by.key, 'GET', `${PLACE}/changes/1`);
  assert.equal(status, 200, JSON.stringify(body));
  return UnfinishedSchema.parse(body);
};
const wants = (step: 'start_over' | 'ask_project', reason: string): Partial<Predicate> => ({
  ...serious(`Not like this: ${reason}`),
  next_step: { step, why: step === 'ask_project' ? 'tests_do_not_fit' : null, reason },
});
const whyNot = async (w: World, by: Person): Promise<string> =>
  (await w.claim(by, ['implementer'], NAMED)).reasons.join();

/** The second version went back too, and both reviewers want the same. */
async function agreed(step: 'start_over' | 'ask_project', policy = early()) {
  const w = await World.create({ policy });
  const { author, task } = await w.candidate();
  await w.sendBack(task);
  const ben = await w.person('ben');
  await w.nextVersion(ben, 'Second');
  const wish = wants(step, 'The test wants the old words.');
  await w.sendBack(task, wish, { prefix: 'second', more: wish });
  return { w, author, ben, task };
}

test('everybody looks before a change goes back, and then anybody writes the next version', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']), serious('The word is wrong.'));
  assert.equal(w.state(task), 'independent_review', 'the others have not looked yet');
  assert.deepEqual((await w.status(author, task)).checks, [], 'and nobody hears about it');
  assert.deepEqual(await wentBack(w), []);
  await w.submitReview(secure, await w.mustClaim(secure, ['security']), serious('The word is dangerous.'));
  assert.equal(w.state(task), 'independent_review');
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'changes_requested');

  const [listed] = await wentBack(w);
  assert.deepEqual(
    [listed!.state, listed!.versions, listed!.review, listed!.points.map(({ state }) => state)],
    ['writing', 1, 2, ['open']],
  );
  assert.deepEqual(listed!.safety, { open: 1, solved: 0 });
  assert.doesNotMatch(JSON.stringify(listed), /dangerous/, 'everybody can read this list');

  const ben = await w.person('ben');
  const work = await w.mustClaim(ben, ['implementer']);
  assert.deepEqual([work.task_id, work.revision, work.start_over], [task, 1, undefined]);
  assert.deepEqual(work.candidate, { digest, changeset: await w.changeset() }, 'they go on from this one');
  const told = work.feedback.map(({ summary }) => summary).join();
  assert.match(told, /The word is wrong\..*The word is dangerous\./s, 'all of it at once');
  assert.ok(!JSON.stringify(work).includes(correct.login));
  assert.equal((await w.submitCandidate(ben, work)).status, 422, 'the same change again');
  const next = await w.submitCandidate(ben, work, await w.changeset('Second'));
  assert.equal(next.body.state, 'independent_review');
  assert.equal(w.count('attestations'), 1, 'an old approval does not carry over');
  assert.equal((await wentBack(w))[0]!.state, 'reviewing');

  for (const writer of [author, ben])
    for (const role of ['correctness', 'security', 'test_run'] as const)
      assert.equal((await w.claim(writer, [role])).work, null, 'nobody who wrote a version reviews one');
  const again = await w.mustClaim(correct, ['correctness']);
  assert.equal(again.candidate!.digest, next.body.candidate_digest);
  const { earlier } = again;
  assert.deepEqual(
    [earlier!.review, earlier!.points.length, earlier!.ask_next_step, earlier!.proposed],
    [2, 2, false, []],
  );
  assert.deepEqual(earlier!.changeset, await w.changeset(), 'so that they see what is different');
  assert.equal(
    (await w.submitReview(correct, again, { earlier: [] })).status,
    422,
    'it says nothing about them',
  );
  assert.equal((await w.submitReview(correct, again)).status, 200);
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  const last = await w.mustClaim(tester, ['test_run']);
  assert.equal(last.earlier, undefined, 'whoever runs the tests has nothing to say about it');
  await w.submitReview(tester, last);
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(await wentBack(w), []);

  assert.notEqual((await w.release(author, task)).status, 200, 'the last writer opens it');
  assert.equal((await w.release(ben, task)).status, 200);
  const { body } = await w.send(null, 'GET', `/v1/evidence/${next.body.candidate_digest}`);
  const evidence = EvidenceSchema.parse(body);
  assert.deepEqual(evidence.earlier, {
    versions: 1,
    writers: [{ owner: 'author1', part: true }],
    never_right: [],
  });
});

test('the public list says that a next version is wanted, or no computer in the background comes for it', async () => {
  const wanted = async (w: World): Promise<number> => {
    const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
    return body.repositories[0]!.implementations_wanted;
  };
  const w = await World.create();
  const { task } = await w.candidate();
  assert.equal(await wanted(w), 0, 'the only place is taken');
  await w.sendBack(task);
  assert.equal(await wanted(w), 1, 'it went back');
  const work = await w.mustClaim(await w.person('ben'), ['implementer']);
  assert.equal(await wanted(w), 0, 'somebody writes it');
  assert.equal(work.task_id, task);
  w.now += 2 * DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'changes_requested', 'they did not come back');
  assert.equal(await wanted(w), 1);

  const over = await agreed('start_over');
  assert.equal(await wanted(over.w), 1, 'it begins again');
  for (const body of [{ answer: 'explain', words: 'The new word is right.' }, { answer: 'start_over' }]) {
    const asked = await agreed('ask_project');
    assert.equal(await wanted(asked.w), 0, 'nobody can do anything before the project answers');
    const boss = await asked.w.person('maintainer');
    assert.equal((await answer(asked.w, boss, { version: 2, ...body })).status, 200);
    assert.equal(await wanted(asked.w), 1, body.answer);
  }
});

test('nobody approves a later version without a word about each earlier problem', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task);
  await w.nextVersion(await w.person('ben'), 'Second');
  for (const role of ['correctness', 'security'] as const) {
    const person = await w.person(`new-${role}`);
    const work = await w.mustClaim(person, [role]);
    const said = saysOf(work, 'solved');
    assert.ok(said.length > 0, role);
    for (const earlier of [undefined, [], [...said, ...said]]) {
      const { status, body } = await w.submitReview(person, work, { earlier });
      assert.equal(status, 422, role);
      assert.match(JSON.stringify(body), /something about each of the \d+ problems/);
    }
    assert.equal((await w.submitReview(person, work)).status, 200, role);
  }
  // Whoever runs the tests is not asked.
  const tester = await w.person('tester');
  const work = await w.mustClaim(tester, ['test_run']);
  assert.equal(work.earlier, undefined);
  assert.equal((await w.submitReview(tester, work)).status, 200);
  assert.equal(w.state(task), 'qualified');
});

test('after two days it goes back without the reviews that nobody wanted', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']), serious());
  w.now += 47 * HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'independent_review');
  w.now += 2 * HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'changes_requested');
});

test('tests that fail send it back at once, because it has to change anyway', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct, tester } = await w.reviewers();
  const running = await w.mustClaim(correct, ['correctness']);
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']), { verdict: 'fail' });
  assert.equal(w.state(task), 'changes_requested');
  assert.equal((await w.submitReview(correct, running)).status, 410);
});

test('one "not solved" keeps a problem open, and it goes along under the same words', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task, serious('The word is wrong.'));
  await w.nextVersion(await w.person('ben'), 'Second');
  const eve = await w.person('eve');
  const look = await w.mustClaim(eve, ['correctness']);
  const earlier = saysOf(look, 'not_solved');
  await w.submitReview(eve, look, { earlier });
  for (const [login, role] of [
    ['finn', 'security'],
    ['gina', 'test_run'],
  ] as const) {
    const person = await w.person(login);
    await w.submitReview(person, await w.mustClaim(person, [role]));
  }
  assert.equal(w.state(task), 'changes_requested', 'also when the verdict says "pass"');
  const [listed] = await wentBack(w);
  assert.deepEqual(
    listed!.points.map(({ state }) => state),
    ['not_solved'],
  );
  const next = await w.mustClaim(await w.person('hana'), ['implementer'], NAMED);
  const [first] = next.feedback;
  assert.ok(first!.summary.startsWith(NOT_SOLVED_YET) && first!.summary.endsWith('The word is wrong.'));
});

test('whoever calls something serious that all others call no problem does not look at this change again', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct: critic } = await w.sendBack(task, serious('I do not like the colour.'));
  await w.nextVersion(await w.person('ben'), 'Second');
  for (const [login, role] of [
    ['eve', 'correctness'],
    ['finn', 'security'],
  ] as const) {
    const person = await w.person(login);
    const work = await w.mustClaim(person, [role]);
    const over = login === 'finn' ? serious('Another thing.') : {};
    await w.submitReview(person, work, { ...over, earlier: saysOf(work, 'was_none') });
  }
  const gina = await w.person('gina');
  await w.submitReview(gina, await w.mustClaim(gina, ['test_run']));
  assert.equal(w.state(task), 'changes_requested');
  await w.nextVersion(await w.person('hana'), 'Third');
  assert.equal((await w.claim(critic, ['correctness', 'security'])).work, null);
  await w.mustClaim(await w.person('ivo'), ['correctness']);
});

test('whoever got it back twice lets others go first for a day', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  await w.sendBack(task);
  await w.nextVersion(author, 'Second');
  await w.sendBack(task, serious('Still wrong.'), { prefix: 'second' });
  assert.match(await whyNot(w, author), /^Two of your versions of this change came back\./);
  assert.equal((await w.claim(author, ['implementer'])).work, null, 'also when they name nothing');
  w.now += DAY + HOUR;
  const { work } = await w.nextVersion(author, 'Third');
  assert.equal(work.revision, 2);
});

test('when both reviewers want that, it begins again from the code of the project', async () => {
  const { w, author, ben, task } = await agreed('start_over');
  const cleo = await w.person('cleo');
  const { work, answer: handed } = await w.nextVersion(cleo, 'Third');
  assert.deepEqual([work.task_id, work.candidate], [task, null]);
  assert.deepEqual(work.start_over, Array(2).fill('The test wants the old words.'));
  assert.equal(handed.body.state, 'independent_review');
  const [listed] = await wentBack(w);
  assert.deepEqual([listed!.versions, listed!.review, listed!.points], [3, 1, []]);
  for (const writer of [author, ben])
    assert.equal((await w.claim(writer, ['correctness'])).work, null, 'they wrote for the same issue');

  const { given_up, change } = await inFull(w, await w.person('maintainer'));
  assert.deepEqual(given_up!.change, await w.changeset('Second'), 'nothing is thrown away');
  assert.deepEqual(change, await w.changeset('Third'));
  await w.approve(task);
  const { body } = await w.send(cleo.key, 'GET', `/v1/evidence/${handed.body.candidate_digest}`);
  assert.deepEqual(EvidenceSchema.parse(body).earlier!.writers, [
    { owner: 'author1', part: false },
    { owner: 'ben', part: false },
  ]);
});

test('the wish of one reviewer is not enough, and the next ones read it', async () => {
  const w = await World.create({ policy: early() });
  const { task } = await w.candidate();
  await w.sendBack(task);
  await w.nextVersion(await w.person('ben'), 'Second');
  await w.sendBack(task, wants('start_over', 'It is too long.'), { prefix: 'second' });
  const { work } = await w.nextVersion(await w.person('cleo'), 'Third');
  assert.notEqual(work.candidate, null);
  const { earlier } = await w.mustClaim(await w.person('eve'), ['correctness']);
  assert.equal(earlier!.ask_next_step, true);
  assert.deepEqual(earlier!.proposed, [{ step: 'start_over', why: null, reason: 'It is too long.' }]);
});

test('the project is asked, reads why, and "the test is right" goes along to everybody after it', async () => {
  const { w } = await agreed('ask_project');
  const [boss, cleo] = (await w.people('maintainer', 'cleo')) as [Person, Person];
  assert.match(await whyNot(w, cleo), /^Volunteers could not finish this change, so it waits for a word/);
  assert.equal((await w.claim(cleo, ['implementer'])).work, null);
  const [listed] = await wentBack(w);
  assert.deepEqual([listed!.state, listed!.put_aside_at! - w.now], ['asks_project', 14 * DAY]);
  assert.deepEqual(listed!.chosen, {
    reason: 'tests_do_not_fit',
    how_many: 2,
    of: 2,
    words: 'The test wants the old words.',
  });

  const right = { version: listed!.versions, answer: 'test_is_right' };
  assert.equal((await answer(w, cleo, right)).status, 403);
  assert.equal((await w.send(cleo.key, 'GET', `${PLACE}/changes/1`)).status, 403);
  assert.equal((await answer(w, boss, { ...right, version: 1 })).status, 409, 'it has moved on');
  assert.equal((await answer(w, boss, { ...right, words: 'Because I say so.' })).status, 400);
  assert.equal((await answer(w, boss, right)).status, 200);
  assert.equal((await wentBack(w))[0]!.state, 'writing');

  const { work } = await w.nextVersion(cleo, 'Third');
  assert.deepEqual([work.tests_are_right, work.explained], [[], undefined]);
  const look = await w.mustClaim(await w.person('eve'), ['correctness']);
  assert.deepEqual([look.tests_are_right, look.earlier!.ask_next_step], [[], false]);
});

/** It is for everybody to read, and the reviewers have signed that they were told nothing else. */
async function whatTheySaid(
  w: World,
  {
    task,
    boss,
    writer,
    words,
    at,
  }: { task: string; boss: Person; writer: Person; words: string; at: number },
): Promise<void> {
  const mine = async () =>
    (await w.send<Record<string, unknown>>(boss.key, 'GET', '/v1/devices/me')).body.said_for_projects;
  assert.deepEqual(await mine(), [{ task_id: task, words, tests: [], at }]);
  const eve = await w.person('eve');
  const look = await w.mustClaim(eve, ['correctness']);
  const invented = await toldIn({ explained: ['The token is meant to be there.'] });
  const { status, body } = await w.submitReview(eve, look, { told: invented });
  assert.equal(status, 422);
  assert.match(JSON.stringify(body), /names words that this job never had/);
  const silent = await w.submitReview(eve, look, { told: [] });
  assert.equal(silent.status, 422);
  assert.match(JSON.stringify(silent.body), /does not name the words of the project that this job had/);
  assert.equal((await w.submitReview(eve, look)).status, 200);
  assert.equal((await w.send(boss.key, 'DELETE', '/v1/devices/me')).status, 200);
  await w.restOfRound(task);
  const [row] = w.driver.exec('SELECT candidate_digest FROM tasks WHERE id = ?', task);
  // Before the release only its writer reads it.
  const seen = await w.send(writer.key, 'GET', `/v1/evidence/${String(row!.candidate_digest)}`);
  assert.deepEqual(EvidenceSchema.parse(seen.body).earlier!.said, [{ by: null, words, tests: [] }]);
}

test('the project can explain something, let it start over, or drop it', async () => {
  const words = 'Use the word from the glossary.';
  const explained = await agreed('ask_project');
  const boss = await explained.w.person('maintainer');
  const { status } = await answer(explained.w, boss, { version: 2, answer: 'explain', words });
  assert.equal(status, 200);
  const at = explained.w.now;
  explained.w.now += 1000;
  const writer = await explained.w.person('cleo');
  const { work } = await explained.w.nextVersion(writer, 'Third');
  assert.deepEqual(work.explained, [words]);
  await whatTheySaid(explained.w, { task: explained.task, boss, writer, words, at });

  const over = await agreed('ask_project');
  const remark = 'A shorter word would do.';
  const list = `[${JSON.stringify({ severity: 'low', category: 'other', path: null, line: null, summary: remark })}`;
  over.w.driver.exec("UPDATE documents SET feedback = ? || ',' || substr(feedback, 2)", list);
  await answer(over.w, await over.w.person('maintainer'), { version: 2, answer: 'start_over' });
  const fresh = await over.w.nextVersion(await over.w.person('cleo'), 'Third');
  assert.deepEqual([fresh.work.candidate, fresh.work.start_over], [null, []]);
  const told = fresh.work.feedback.map(({ summary }) => summary);
  assert.ok(told.length > 0 && !told.includes(remark), 'only what is serious goes along');

  const dropped = await agreed('ask_project');
  await answer(dropped.w, await dropped.w.person('maintainer'), { version: 2, answer: 'drop' });
  const { went_back, refused } = await listOf(dropped.w);
  assert.deepEqual([went_back, refused.map(({ reason }) => reason.says)], [[], ['dropped']]);
  assert.equal((await dropped.w.claim(await dropped.w.person('cleo'), ['implementer'], NAMED)).work, null);
});

test('somebody of the project can write the next version themselves, and that is an answer', async () => {
  const { w, task } = await agreed('ask_project');
  const boss = await w.person('maintainer');
  const { work } = await w.nextVersion(boss, 'Third');
  assert.equal(work.task_id, task);
  assert.equal((await wentBack(w))[0]!.state, 'reviewing');
});

test('without an answer it ends after 14 days and stays on the list until the label is new', async () => {
  const { w, task } = await agreed('ask_project');
  w.now += 14 * DAY + HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'expired');
  const { went_back, refused } = await listOf(w);
  assert.deepEqual(
    went_back!.map(({ state, put_aside_at }) => [state, put_aside_at]),
    [['put_aside', null]],
  );
  assert.deepEqual(refused, [], 'it stands on the list once');
  const cleo = await w.person('cleo');
  assert.equal((await w.claim(cleo, ['implementer'], NAMED)).work, null);
  w.reapprove(1);
  const work = await w.mustClaim(cleo, ['implementer'], NAMED);
  assert.deepEqual([work.revision, work.candidate], [0, null]);
  assert.deepEqual(await wentBack(w), []);
});

test('a new label begins anew, also when nobody saw that the old one was gone', async () => {
  const { w, task } = await agreed('ask_project');
  w.now += HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'changes_requested', 'nothing happened at GitHub');
  w.reapprove(1);
  w.now += 6 * HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'cancelled');
  const work = await w.mustClaim(await w.person('cleo'), ['implementer'], NAMED);
  assert.deepEqual([work.revision, work.candidate], [0, null]);
  assert.deepEqual(await wentBack(w), []);
});

test('after so many versions the project is asked, whatever the reviewers say', async () => {
  const w = await World.create({ policy: early('ask_me_after: 1') });
  const { task } = await w.candidate();
  await w.sendBack(task);
  const [listed] = await wentBack(w);
  assert.deepEqual([listed!.state, listed!.chosen], ['asks_project', null]);
  assert.deepEqual(listed!.counted, [{ says: 'many_versions', with: { number: 1 } }]);
});

test('a later version that breaks the rules of the project leaves the one before it as it was', async () => {
  const w = await World.create();
  const { task, digest } = await w.candidate();
  await w.sendBack(task, serious('The word is wrong.'));
  const workflow = await buildFileChange('.github/workflows/build.yml', null, 'on: push\n');
  const { answer: refused } = await w.nextVersion(await w.person('ben'), 'Second', { files: [workflow!] });
  assert.equal(refused.body.state, 'changes_requested');
  assert.ok(refused.body.checks.some(({ status }) => status === 'fail'));
  const work = await w.mustClaim(await w.person('cleo'), ['implementer'], NAMED);
  assert.equal(work.candidate!.digest, digest);
  const told = work.feedback.map(({ summary }) => summary);
  assert.ok(told.length > 1 && told.some((summary) => summary.includes('The word is wrong.')));
});

test('when a writer is blocked or leaves, it begins again without anything of theirs', async () => {
  for (const how of ['blocked', 'left']) {
    const w = await World.create();
    const { author, task } = await w.candidate();
    await w.sendBack(task);
    await w.nextVersion(await w.person('ben'), 'Second');
    await w.sendBack(task, serious('Still wrong.'), { prefix: 'second' });
    if (how === 'left') await w.send(author.key, 'DELETE', '/v1/devices/me');
    else await w.admin({ action: 'revoke_owner', login: author.login });
    const { work } = await w.nextVersion(await w.person('cleo'), 'Third');
    assert.deepEqual([work.task_id, work.candidate, work.start_over], [task, null, []], how);
    assert.equal((await inFull(w, await w.person('maintainer'))).given_up, null, how);
  }
});

test('whoever takes the name of a project gets no work that was begun for the one before', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task);
  w.github.repo(REPO).project_id += 1000;
  // What we know about a project is kept for a while.
  w.now += 2 * HOUR;
  await w.claim(await w.person('ben'), ['implementer'], NAMED);
  assert.equal(w.state(task), 'cancelled');
});

test('the next version is for the code that the project has now', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task);
  const repo = w.github.repo(REPO);
  repo.head = NEWER;
  repo.files['README.md'] = 'hello again\n';
  const ben = await w.person('ben');
  const work = await w.mustClaim(ben, ['implementer'], NAMED);
  assert.equal(work.task.baseline.commit, NEWER);
  assert.deepEqual(work.candidate!.changeset, await w.changeset('TWO', { baseline_commit: NEWER }));
  const same = await w.submitCandidate(ben, work, work.candidate!.changeset);
  assert.equal(same.body.state, 'independent_review', 'it can be right with the newer code');
  await w.approve(task);
});

test('nothing noted about a project stays when another one has its name', async () => {
  const w = await World.create();
  const maintainer = await w.person('maintainer');
  const { task } = await w.candidate();
  await w.register(maintainer);
  w.driver.exec(
    `UPDATE repositories SET asked_by = 'old-asker', helpers = '[1]', stopped_at = 1, states_at = 1, since = 1,
       standing = '{"next":5,"pulls":[{"number":9,"created_at":1,"head_commit":"a","author":"x"}]}'`,
  );
  w.driver.exec(`UPDATE issues SET spent = 1, plan_task = 'task_old', approval = 'old'`);
  w.github.repo(REPO).project_id += 1000;
  w.now += 2 * HOUR;
  await w.register(maintainer);
  const [row] = w.driver.exec(
    'SELECT asked_by, helpers, stopped_at, states_at, since, standing FROM repositories',
  );
  assert.deepEqual(
    { ...row },
    {
      asked_by: null,
      helpers: '[]',
      stopped_at: null,
      states_at: 0,
      since: w.now,
      standing: '{"next":null,"pulls":[]}',
    },
  );
  assert.deepEqual(w.driver.exec('SELECT number FROM issues WHERE spent = 1 OR plan_task IS NOT NULL'), []);
  assert.equal(w.state(task), 'cancelled');
});

test('a project that gets the name of another one starts without its pull requests and people', async () => {
  const w = await World.create();
  const maintainer = await w.person('maintainer');
  const { author, task } = await w.candidate();
  await w.approve(task);
  const key = 'acme/widgets';
  await w.submit({ author, task }, 17);
  assert.equal(w.state(task), 'submitted');
  assert.deepEqual(w.store.openPullRequests(key), [17]);
  w.driver.exec('INSERT INTO joined (repo, owner, at) VALUES (?, ?, ?)', key, 'someone', w.now);
  w.driver.exec(
    `INSERT INTO reports (repo, pull, head_commit, task_id, candidate_digest, listed, rank, decided_at, base_branch)
     VALUES (?, 9, 'a', 'task_old', 'b', 1, 0, ?, 'main')`,
    key,
    w.now,
  );
  const count = (table: string) =>
    w.driver.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE repo = ?`, key)[0]!.n;
  assert.deepEqual([count('joined'), count('reports'), count('releases')], [1, 1, 1]);

  w.github.repo(REPO).project_id += 1000;
  w.now += 2 * HOUR;
  await w.register(maintainer);
  assert.deepEqual([count('joined'), count('reports'), count('releases')], [0, 0, 0]);
  assert.equal(w.state(task), 'closed');
  assert.deepEqual(w.driver.exec('SELECT id FROM tasks WHERE open = 1'), []);
  assert.deepEqual(w.store.openPullRequests(key), []);
  // The same issue number can be worked on again.
  const work = await w.mustClaim(await w.person('ben'), ['implementer'], NAMED);
  assert.equal(work.task.issue.number, 1);
});

/** Another project gets the name, and somebody registers it. */
async function takeName(w: World): Promise<void> {
  w.github.repo(REPO).project_id += 1000;
  w.now += 2 * HOUR;
  await w.register(await w.person('newcomer-to-the-name'));
}

test('parts of the project before do not count for a plan of the one that has its name now', async () => {
  const w = await start(POLICY);
  await planned(w);
  addPart(w, 21);
  addPart(w, 22);
  const part = await w.candidate(21);
  await w.approve(part.task);
  await w.submit(part, 101);
  const key = 'acme/widgets';
  const before = w.store.goal(key, LARGE)!;
  assert.deepEqual([before.pulls, before.builders.length], [[101], 1]);

  await takeName(w);
  await planned(w, ['quinn', 'ria', 'sol']);
  const after = w.store.goal(key, LARGE)!;
  assert.deepEqual([after.begun, after.done, after.pulls, after.builders], [[], [], [], []]);
});

test('who worked on a number or read a plan before is free to do so in the project that has the name now', async () => {
  const w = await start(POLICY.replace('[documentation]', '[documentation], max_active: 5'));
  const { paula } = await planned(w);
  w.addIssue(1);
  const old = await w.candidate(1);

  await takeName(w);
  // Wrote issue 1 before.
  const again = await w.mustClaim(old.author, ['implementer'], { repositories: [REPO], issue: 1 });
  const answer = await w.submitCandidate(old.author, again, await w.changeset('AGAIN'));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  // Wrote the plan before, and that issue 1 was never theirs.
  addPart(w, 21);
  await w.candidate(21);
  const review = await w.mustClaim(paula, ['correctness'], { repositories: [REPO] });
  assert.ok([1, 21].includes(review.task.issue.number));
  await w.submitReview(paula, review);
  const next = await w.mustClaim(paula, ['correctness'], { repositories: [REPO] });
  assert.deepEqual(
    [review.task.issue.number, next.task.issue.number].sort((a, b) => a - b),
    [1, 21],
  );
});

test('reports about the project before do not stand in the way of reports about the one with its name', async () => {
  const w = await World.create({
    policy: policyText('tasks: {types: [documentation], max_active: 9}\n').replace(
      'per_week: 1',
      'per_week: 9',
    ),
  });
  w.addIssue(2);
  w.addIssue(3);
  await w.register(await w.person('founder'));
  const [ann, ben] = await w.experienced('ann', 'ben');
  const report = async (by: Person, issue: number): Promise<void> => {
    const { lease } = await w.mustClaim(by, ['implementer'], { repositories: [REPO], issue });
    const body = { fence: lease.fence, reason: 'provider_refused' };
    const answer = await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, body);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  };
  const stopped = () => w.driver.exec('SELECT stopped_at FROM repositories')[0]!.stopped_at;
  await report(ann!, 1);

  await takeName(w);
  await report(ann!, 2);
  assert.equal(stopped(), null);
  await report(ben!, 3);
  assert.notEqual(stopped(), null);
  const kept = w.driver.exec(
    "SELECT settled FROM given_back WHERE owner = (SELECT owner FROM devices WHERE login = 'ann')",
  );
  assert.equal(kept.length, 2, 'what ann reported before still counts for ann');
});
