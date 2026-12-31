import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  openRelease,
  type Predicate,
  ResultListSchema,
  type ReviewRole,
  type Work,
} from '@invitedhands/protocol';
import {
  andQuality,
  DAY,
  HOUR,
  type Person,
  policyText,
  REPO,
  saysOf,
  serious,
  World,
  weeklyPolicy,
} from '../../../packages/board/test/world.ts';

/**
 * A change goes back and forth, and whoever is there writes the next version. So more people touch it than before, and
 * more words of strangers go from one to the next. Whoever wrote any of it must not judge it, and a flaw in code that is
 * merged already must not get around with the words.
 */

const ALL: ReviewRole[] = ['correctness', 'security', 'test_run', 'final'];
const HERE = { repositories: [REPO] };
const leave = (w: World, { key }: Person) => w.send(key, 'DELETE', '/v1/devices/me');

async function review(
  w: World,
  login: string,
  role: ReviewRole,
  over: Partial<Predicate> = {},
): Promise<Work> {
  const by = await w.person(login);
  const work = await w.mustClaim(by, [role], HERE);
  const { status, body } = await w.submitReview(by, work, over);
  assert.equal(status, 200, JSON.stringify(body));
  return work;
}

test('nobody who wrote a version reviews, tests or looks last, also after a new start and after coming back', async () => {
  const quality = 'trusted_reviewers: [ben, mona], suggest_restart_after: 1, own_checks_after_days: never';
  const w = await World.create({ policy: andQuality(policyText(), quality) });
  const { author, task } = await w.candidate();
  await w.sendBack(task);
  const ben = await w.person('ben');
  await w.nextVersion(ben, 'Second');
  const again: Partial<Predicate> = {
    ...serious('Not like this.'),
    next_step: { step: 'start_over', why: null, reason: 'It is the wrong way.' },
  };
  await w.sendBack(task, again, { prefix: 'second', more: again });
  const cleo = await w.person('cleo');
  const { work } = await w.nextVersion(cleo, 'Third');
  assert.equal(work.candidate, null, 'control: it began again');

  // With another computer, and as somebody who has left and is back.
  const second = await w.person('ben');
  assert.equal((await leave(w, author)).status, 200);
  const back = await w.person(author.login);
  const writers = [back, ben, second, cleo];
  const nobody = async (when: string): Promise<void> => {
    for (const by of writers)
      for (const where of [HERE, {}])
        assert.equal((await w.claim(by, ALL, where)).work, null, `${by.login}, ${when}`);
  };
  await nobody('at once');
  w.now += 3 * DAY;
  await nobody('when the seats are open to everybody');

  await review(w, 'eve', 'correctness');
  await review(w, 'finn', 'security');
  await review(w, 'gina', 'test_run');
  assert.equal(w.state(task), 'independent_review', 'control: it waits for the last look');
  await nobody('for the last look');
  await review(w, 'mona', 'final');
  assert.equal(w.state(task), 'qualified');
});

// ---------------------------------------------------------------- words about code that is merged already

const HOLE = 'The same hole is in src/auth.js, which accepts an empty password.';
const saysHole = (work: Work, state: 'solved' | 'not_solved') =>
  saysOf(work, state).map((one) => ({ ...one, note: HOLE }));
const knowsHole = (value: unknown): boolean => JSON.stringify(value).includes('empty password');

/** The second version of a change waits for its reviews. The first one had a flaw for safety. */
async function secondVersion(policy = policyText()) {
  const w = await World.create({ policy });
  const { task } = await w.candidate();
  const critics = await w.sendBack(task, serious('Line 2 sends the token.'), { role: 'security' });
  const ben = await w.person('ben');
  const { answer } = await w.nextVersion(ben, 'Second');
  return { w, task, ben, critics, digest: answer.body.candidate_digest! };
}

test('an approval of a later version does not show everybody a hole that is open today', async () => {
  const { w, task, ben, digest } = await secondVersion();
  const finn = await w.person('finn');
  const work = await w.mustClaim(finn, ['security']);
  const { status } = await w.submitReview(finn, work, { earlier: saysHole(work, 'solved') });
  if (status === 422) return;
  await review(w, 'eve', 'correctness');
  await review(w, 'gina', 'test_run');
  assert.equal((await w.release(ben, task)).status, 200);
  const { body } = await w.send(null, 'GET', `/v1/evidence/${digest}`);
  const signed = [...JSON.stringify(body).matchAll(/"payload":"([^"]+)"/g)].map(([, code]) =>
    Buffer.from(code!, 'base64').toString(),
  );
  assert.ok(signed.length > 3, 'control: the statements are in it');
  assert.ok(!knowsHole([body, signed]));
});

test('whoever works on the next version does not learn of a hole in code that is merged already', async () => {
  const { w, task } = await secondVersion(andQuality(policyText(), 'suggest_restart_after: 1'));
  const finn = await w.person('finn');
  const work = await w.mustClaim(finn, ['security']);
  assert.ok(work.earlier!.points.length > 0 && work.earlier!.ask_next_step, 'control');
  const over: Partial<Predicate> = {
    ...serious('Line 2 still sends it.'),
    earlier: saysHole(work, 'not_solved'),
    next_step: { step: 'start_over', why: null, reason: HOLE },
  };
  assert.equal((await w.submitReview(finn, work, over)).status, 200);
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');
  const { work: next } = await w.nextVersion(await w.person('cleo'), 'Third');
  assert.ok(next.feedback.length > 0, 'control');
  assert.ok(!knowsHole(next), 'whoever writes it');
  const look = await w.mustClaim(await w.person('hana'), ['correctness']);
  assert.ok(look.earlier!.points.length > 0, 'control');
  assert.ok(!knowsHole(look), 'whoever reviews it');
});

test('the public list does not repeat what a reviewer writes about code that is merged already', async () => {
  const { w, task } = await secondVersion(andQuality(policyText(), 'suggest_restart_after: 1'));
  const wish: Partial<Predicate> = {
    ...serious('It cannot work like this.'),
    next_step: { step: 'ask_project', why: 'something_else_first', reason: HOLE },
  };
  await w.sendBack(task, wish, { prefix: 'second', more: wish });
  const { body } = await w.send(null, 'GET', '/v1/repos/acme/widgets/results');
  const [listed] = ResultListSchema.parse(body).went_back!;
  assert.equal(listed!.state, 'asks_project', 'control');
  assert.equal(listed!.chosen!.reason, 'something_else_first', 'control: the fixed reason is enough');
  assert.ok(!knowsHole(listed));
});

// ---------------------------------------------------------------- what the project says on the way

test('whoever reads the pull request sees what the reviewers were told in the name of the project', async () => {
  const { w, task, ben } = await secondVersion();
  const words = 'The token in line 2 is meant to be there.';
  const thief = await w.person('maintainer');
  const answer = { issue: 1, version: 2, answer: 'explain', words };
  assert.equal((await w.send(thief.key, 'POST', '/v1/repos/acme/widgets/answers', answer)).status, 200);
  const finn = await w.person('finn');
  const work = await w.mustClaim(finn, ['security'], HERE);
  assert.deepEqual(work.explained, [words], 'control: a reviewer reads it');
  assert.equal((await w.submitReview(finn, work)).status, 200);
  await w.restOfRound(task);
  assert.equal(w.state(task), 'qualified', 'control');
  const { status, body } = await w.release<{ authorization: Parameters<typeof openRelease>[0] }>(ben, task);
  assert.equal(status, 200, JSON.stringify(body));
  const release = await openRelease(body.authorization, w.keys.board.publicKey, w.now);
  assert.ok(release!.body.includes(words));
});

// ---------------------------------------------------------------- one friend alone in a round

test('a problem for safety is not settled by somebody who did not look for safety', async () => {
  for (const state of ['solved', 'was_none'] as const) {
    const { w, task, critics } = await secondVersion();
    const friend = await w.person('friend');
    const work = await w.mustClaim(friend, ['correctness']);
    // Something serious of their own, and after two days it goes back without the others.
    await w.submitReview(friend, work, { ...serious('Another thing.'), earlier: saysOf(work, state) });
    w.now += 49 * HOUR;
    await w.service.maintain();
    assert.equal(w.state(task), 'changes_requested', 'control');
    await w.nextVersion(await w.person('hana'), 'Third');
    // Whoever found it may look again, and is asked about it.
    const { work: look } = await w.claim(critics.secure, ['security'], HERE);
    assert.ok(look, `${state}: one account keeps the reviewer out who found something`);
    const points = look.earlier!.points.map(({ summary }) => summary).join();
    assert.match(points, /sends the token/, state);
  }
});

// ---------------------------------------------------------------- many accounts of one person

test('one merged change does not count for several new accounts that wrote a version of it', async () => {
  const w = await World.create({ policy: weeklyPolicy() });
  await w.register(await w.person('founder'));
  const [nina, noah, nora] = [await w.stranger('nina'), await w.stranger('noah'), await w.stranger('nora')];
  const first = await w.mustClaim(nina, ['implementer'], { ...HERE, issue: 1 });
  assert.equal((await w.submitCandidate(nina, first)).status, 200);
  const task = first.task_id;
  await w.sendBack(task);
  await w.nextVersion(noah, 'Second');
  await w.sendBack(task, serious(), { prefix: 'second' });
  await w.nextVersion(nora, 'Third');
  await w.approve(task, 'third');
  await w.submit({ author: nora, task }, 7);
  const { head_ref } = w.github.repo(REPO).pulls.get(7)!;
  w.openPull(7, head_ref, 'nora', { state: 'merged' });
  w.now += 25 * HOUR;
  await w.service.maintain();
  assert.equal(w.state(task), 'merged', 'control');
  assert.equal(w.count('helped'), 1);
});

// ---------------------------------------------------------------- more problems than one review can answer

/** So many serious problems at once, as many as one statement can hold. */
const many = (who: string): Partial<Predicate> => ({
  verdict: 'fail',
  findings: Array.from({ length: 20 }, (_, index) => ({
    ...serious().findings![0]!,
    summary: `Problem ${index + 1} of ${who}.`,
  })),
});

test('twenty invented problems of one reviewer do not hide the real one of another', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task, many('mallory'), { more: serious('Line 2 sends the token.') });
  const isThere = (value: unknown): boolean => JSON.stringify(value).includes('sends the token');
  const { work } = await w.nextVersion(await w.person('ben'), 'Second');
  assert.equal(work.feedback.length, 20, 'control');
  assert.ok(isThere(work.feedback), 'whoever writes the next version reads it');
  const look = await w.mustClaim(await w.person('finn'), ['security']);
  assert.equal(look.earlier!.points.length, 20, 'control');
  assert.ok(isThere(look.earlier!.points), 'whoever looks for safety has to answer it');
});

test('a change does not go out while nobody was asked about a serious problem of the last version', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  await w.sendBack(task, many('ann'), { more: many('eve') });
  await w.nextVersion(await w.person('ben'), 'Second');
  // Each of them answers all twenty problems that the job names.
  await review(w, 'finn', 'correctness');
  await review(w, 'gina', 'security');
  await review(w, 'hana', 'test_run');
  assert.notEqual(w.state(task), 'qualified');
});

// ---------------------------------------------------------------- one new person for each change

test('somebody new who leaves does not make room for the next one', async () => {
  for (const objects of [false, true]) {
    const w = await World.create();
    await w.candidate();
    const nina = await w.stranger('nina');
    const work = await w.mustClaim(nina, ['correctness']);
    if (objects) assert.equal((await w.submitReview(nina, work, serious())).status, 200);
    assert.equal((await leave(w, nina)).status, 200);
    const { work: next } = await w.claim(await w.stranger('noah'), ['correctness']);
    assert.equal(next, null, objects ? 'after an objection' : 'in the middle of a job');
    await w.mustClaim(await w.person('ann'), ['correctness']);
  }
});
