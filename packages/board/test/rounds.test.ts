import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type EarlierAnswer,
  type Finding,
  type NextStep,
  NOT_SOLVED_YET,
  type Policy,
  type Predicate,
  parsePolicy,
  type Role,
  type TestRun,
} from '@invitedhands/protocol';
import {
  afterAnswer,
  afterStart,
  brokenTests,
  earlierIn,
  endOfRound,
  explainedIn,
  hasNewWriter,
  hasUnasked,
  listFor,
  mustAsk,
  NO_ROUNDS,
  openPoints,
  type Reviewed,
  type Rounds,
  rightTests,
  surelyShown,
  waitsToWrite,
  wentBack,
  withoutPerson,
  withWriter,
} from '../src/rounds.ts';
import type { Writer } from '../src/rows.ts';
import { DAY, START, testRun } from './world.ts';

/** What stays of a change from one version to the next. No board, only the rules. */

async function policyOf(quality = ''): Promise<Policy> {
  const parsed = await parsePolicy(`version: 1\nenabled: true\nquality: {${quality}}\n`);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed.policy;
}
const USUAL = await policyOf();
const wrong = (summary: string, over: Partial<Finding> = {}): Finding => ({
  ...{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2 },
  ...{ summary, ...over },
});
/** The rules read nothing else of a statement. */
const said = (person: string, role: Role, over: Partial<Predicate> = {}): Reviewed => ({
  ...{ person, role },
  predicate: { verdict: 'pass', findings: [], test_run: null, summary: '', ...over } as Predicate,
});
const no = (summary: string, over: Partial<Predicate> = {}): Partial<Predicate> => ({
  ...{ verdict: 'fail', findings: [wrong(summary)] },
  ...over,
});
const next = (step: NextStep['step'], reason: string, why: NextStep['why'] = null) => ({
  next_step: { step, why, reason },
});
const says = (...states: EarlierAnswer['state'][]): Pick<Predicate, 'earlier'> => ({
  earlier: states.map((state) => ({ state, note: 'Line 2 says it.' })),
});
const end = (before: Rounds, reviews: Reviewed[], policy = USUAL, isPlan = false) =>
  endOfRound(before, reviews, policy, isPlan ? null : ['docs/guide.md']);
const BOSS = { by: 'maintainer', person: 'github:1', at: 0 };
/** Somebody handed in the next version. */
const handedIn = (rounds: Rounds): Rounds => ({ ...rounds, versions: rounds.versions + 1 });
const states = ({ points }: Rounds): string[] => points.map(({ state }) => state);
const broke = (...failed_tests: string[]): TestRun => {
  const run = testRun();
  return { ...run, candidate: { ...run.candidate, exit_code: 1, failed: failed_tests.length, failed_tests } };
};

test('two reviewers who say the same leave one point, and small remarks leave none', () => {
  const small = wrong('A shorter word would do.', { severity: 'low' });
  const { rounds, next: step } = end(NO_ROUNDS, [
    said('ann', 'correctness', { findings: [wrong('The word is wrong.'), small], verdict: 'fail' }),
    said('bob', 'security', no('The word is wrong.')),
  ]);
  assert.deepEqual([step, rounds.review, states(rounds)], ['repair', 2, ['open']]);
  assert.deepEqual(
    listFor([wrong('A check failed.')], rounds, [small]).map(({ summary }) => summary),
    ['A check failed.', 'The word is wrong.', 'A shorter word would do.'],
  );
});

test('one "not solved" keeps a point open, and its words are not a second point', () => {
  const first = end(NO_ROUNDS, [said('ann', 'correctness', no('The word is wrong.'))]).rounds;
  const second = end(handedIn(first), [
    said('cleo', 'correctness', no(`${NOT_SOLVED_YET}The word is wrong.`, says('not_solved'))),
    said('dan', 'security', says('solved')),
  ]).rounds;
  assert.deepEqual([states(second), second.points[0]!.times], [['not_solved'], 2]);
  const third = end(handedIn(second), [
    said('eve', 'correctness', says('solved')),
    said('finn', 'security', no('Another one.', says('solved'))),
  ]).rounds;
  assert.deepEqual(states(third), ['solved', 'open']);
  assert.equal(third.points[1]!.safety, true, 'whatever the security review says is about safety');
});

test('with more problems than one round can ask about, everybody who found something gets places in turn', () => {
  const many = (who: string, category: Finding['category'] = 'correctness'): Finding[] =>
    Array.from({ length: 20 }, (_, index) => wrong(`${who} ${index}`, { category }));
  const objects = (findings: Finding[]): Partial<Predicate> => ({ verdict: 'fail', findings });
  const { rounds } = end(NO_ROUNDS, [
    said('ann', 'correctness', objects(many('ann', 'authorization'))),
    said(
      'ben',
      'correctness',
      objects([...many('ben').slice(0, 5), wrong('ben, safety', { category: 'injection' })]),
    ),
    said('cleo', 'security', no('The real one.')),
  ]);
  const asked = openPoints(rounds).map(({ finding }) => finding.summary);
  assert.equal(asked.length, 20);
  assert.ok(asked.includes('The real one.') && asked.includes('ben, safety'));
  assert.equal(asked.filter((one) => one.startsWith('ann')).length, 13);
  assert.ok(hasUnasked(rounds));
  const failed = [wrong('A check failed.')];
  assert.equal(
    listFor(failed, rounds, [wrong('Small.')]).length,
    21,
    'no problem is cut, and small remarks are',
  );
  // Whoever has a job already answers by the place of each problem.
  const without = withoutPerson(withoutPerson(rounds, 'ann'), 'ben');
  assert.deepEqual(
    openPoints(without).map(({ finding }) => finding.summary),
    asked,
  );
  // The others come with the next round.
  const solved = says(...asked.map(() => 'solved' as const));
  const after = end(handedIn(rounds), [
    said('dora', 'correctness', solved),
    said('emil', 'security', solved),
  ]);
  assert.equal(after.next, 'repair');
  assert.equal(openPoints(after.rounds).length, 7);
  assert.ok(!hasUnasked(after.rounds));
});

test('an answer counts only when it says something about each point', () => {
  const both = { findings: [wrong('One.'), wrong('Two.')], verdict: 'fail' as const };
  const first = end(NO_ROUNDS, [said('ann', 'correctness', both)]).rounds;
  const second = end(handedIn(first), [
    said('cleo', 'correctness', no('Three.', says('solved'))),
    said('dan', 'security', {}),
  ]).rounds;
  assert.deepEqual(states(second), ['open', 'open', 'open']);
});

test('whoever stands alone with a serious point is left out, and nobody when one other agrees', () => {
  const first = end(NO_ROUNDS, [said('ann', 'correctness', no('I do not like it.'))]).rounds;
  const alone = end(handedIn(first), [
    said('cleo', 'correctness', no('Real.', says('was_none'))),
    said('dan', 'security', says('was_none')),
  ]);
  assert.deepEqual([alone.left_out, states(alone.rounds)], [['ann'], ['was_none', 'open']]);
  const agrees = end(handedIn(first), [
    said('cleo', 'correctness', says('was_none')),
    said('dan', 'security', no('Real.', says('not_solved'))),
  ]);
  assert.deepEqual([agrees.left_out, agrees.rounds.disagreed], [[], true]);
});

test('one reviewer alone neither settles a point about safety nor keeps anybody out', () => {
  const first = end(NO_ROUNDS, [said('ann', 'security', no('It sends the token.'))]).rounds;
  for (const state of ['solved', 'was_none'] as const) {
    const friend = end(handedIn(first), [said('mallory', 'correctness', no('Another one.', says(state)))]);
    assert.deepEqual([friend.left_out, states(friend.rounds)], [[], ['open', 'open']], state);
    const alone = end(handedIn(first), [said('mallory', 'security', no('Another one.', says(state)))]);
    assert.deepEqual([alone.left_out, states(alone.rounds)], [[], [state, 'open']], state);
  }
});

test('a problem that could be in code that is merged already is only counted where everybody reads', () => {
  const about = { ...{ issue: 1, title: null, state: 'writing' as const, since: START }, put_aside_at: null };
  const found = [
    wrong('Accepts an empty password.', { path: 'src/auth.js' }),
    wrong('The same is in src/auth.js.'),
    wrong('The word is wrong.'),
    wrong('The word in guide.md is wrong, too.'),
  ];
  const { rounds } = end(NO_ROUNDS, [said('ann', 'correctness', { findings: found, verdict: 'fail' })]);
  const shown = wentBack(rounds, about);
  assert.deepEqual([shown.points.length, shown.safety], [2, { open: 2, solved: 0 }]);
  assert.doesNotMatch(JSON.stringify(shown), /auth/);
  assert.equal(openPoints(rounds).length, 4, 'whoever repairs it reads all of them');
});

test('reviewers say how to go on only after as many reviews as the policy says', async () => {
  const wish = no('Wrong.', next('start_over', 'It is too long.'));
  const reviews = [said('ann', 'correctness', wish), said('bob', 'security', wish)];
  const once = end(NO_ROUNDS, reviews);
  assert.deepEqual([once.next, once.rounds.may_suggest], ['repair', false], 'nobody asked them');
  const twice = end(handedIn(once.rounds), reviews);
  assert.deepEqual([twice.next, twice.rounds.may_suggest], ['repair', true]);
  const third = end(handedIn(twice.rounds), reviews);
  assert.deepEqual([third.next, third.rounds.why], ['start_over', ['It is too long.', 'It is too long.']]);

  const never = await policyOf('suggest_restart_after: never');
  let rounds: Rounds = NO_ROUNDS;
  for (let review = 0; review < 5; review++) {
    const after = end(handedIn(rounds), reviews, never);
    assert.equal(after.next, 'repair');
    rounds = after.rounds;
  }
});

test('it needs more than half and two accounts, or two different people one after the other', () => {
  const ready: Rounds = { ...NO_ROUNDS, review: 3, versions: 3, may_suggest: true };
  const wish = no('Wrong.', next('start_over', 'It is too long.'));
  const other = no('Wrong.', next('repair', 'It is nearly right.'));
  const one = [said('ann', 'correctness', wish), said('bob', 'security', other)];
  assert.equal(end(ready, one).next, 'repair');
  const same = [said('ann', 'correctness', wish), said('ann', 'security', wish)];
  assert.equal(end(ready, same).next, 'repair', 'one account in both seats is one account');

  const first = end(ready, [said('ann', 'correctness', wish)]);
  assert.equal(first.next, 'repair');
  assert.equal(end(first.rounds, [said('ann', 'correctness', wish)]).next, 'repair');
  assert.equal(end(first.rounds, [said('bob', 'correctness', wish)]).next, 'start_over');
  const approves = said('cleo', 'security', next('start_over', 'I would do it differently.'));
  assert.equal(end(ready, [said('ann', 'correctness', wish), approves]).next, 'repair', 'no objection');
});

test('after an answer it takes as many reviews again, and "the test is right" ends that question', () => {
  const wish = no('Wrong.', next('ask_project', 'It wants the old words.', 'tests_do_not_fit'));
  const reviews = [said('ann', 'correctness', wish), said('bob', 'security', wish)];
  const ready: Rounds = { ...NO_ROUNDS, review: 3, versions: 3, may_suggest: true };
  const asked = end(ready, [...reviews, said('cem', 'test_run', { test_run: broke('old words') })]);
  assert.equal(asked.next, 'ask_project');
  const { chosen } = asked.rounds.asks!;
  assert.deepEqual([chosen!.reason, chosen!.how_many, chosen!.of], ['tests_do_not_fit', 2, 2]);

  const right = afterAnswer(asked.rounds, { answer: 'test_is_right' }, BOSS);
  assert.deepEqual([right.asks, right.may_suggest, rightTests(right)], [null, false, []]);
  const later = end(handedIn(right), reviews);
  assert.deepEqual([later.next, later.rounds.may_suggest], ['repair', false]);
  const again = end(handedIn(later.rounds), reviews);
  assert.deepEqual([again.next, again.rounds.may_suggest], ['repair', true]);
  assert.equal(end(handedIn(again.rounds), reviews).next, 'repair', 'the project has answered that');
  const unclear = no('Wrong.', next('ask_project', 'Nobody knows what it wants.', 'unclear_issue'));
  const another = [said('ann', 'correctness', unclear), said('bob', 'security', unclear)];
  assert.equal(end(handedIn(again.rounds), another).next, 'ask_project', 'and not everything else');
});

test('the test that failed again and again is named, unless the project calls it right', async () => {
  const policy = await policyOf('ask_me_after: 2');
  const failed = [said('cem', 'test_run', { verdict: 'fail', test_run: broke('old words', 'other') })];
  const first = end(NO_ROUNDS, failed, policy);
  assert.equal(first.next, 'repair');
  const again = [said('cem', 'test_run', { verdict: 'fail', test_run: broke('old words') })];
  const { rounds, next: step } = end(handedIn(first.rounds), again, policy);
  assert.equal(step, 'ask_project');
  assert.deepEqual(rounds.asks!.test, { name: 'old words', path: null });
  assert.deepEqual(rounds.asks!.counted, [
    { says: 'same_test_failed', with: { number: 2, of: 2 } },
    { says: 'many_versions', with: { number: 2 } },
  ]);
  const right = afterAnswer(rounds, { answer: 'test_is_right' }, BOSS);
  assert.deepEqual(rightTests(right), ['old words']);
  assert.equal(mustAsk(right, policy), false, 'the versions count again from here');
  const once_more = end(handedIn(handedIn(right)), again, policy);
  assert.deepEqual([once_more.next, once_more.rounds.asks!.test], ['ask_project', null]);
});

test('a statement has to name what its job showed in any case, and not what the project said later', () => {
  let rounds: Rounds = { ...NO_ROUNDS, versions: 2 };
  const say = (at: number, words?: string) => {
    const answer = words === undefined ? 'test_is_right' : 'explain';
    rounds = afterAnswer(rounds, { answer, words }, { ...BOSS, at });
  };
  say(10, 'First.');
  say(20);
  assert.deepEqual(surelyShown(rounds, 5), { explained: [] });
  assert.deepEqual(surelyShown(rounds, 15), { explained: ['First.'] });
  assert.deepEqual(surelyShown(rounds, 30), { explained: ['First.'], tests_are_right: [] });
  for (const number of [2, 3, 4, 5]) say(40, `Word ${number}.`);
  assert.deepEqual(surelyShown(rounds, 30).explained, ['First.']);
  // Now a program that asks again reads five others.
  say(50, 'Word 6.');
  assert.deepEqual(surelyShown(rounds, 30).explained, []);
});

test('everybody reads the last five explanations, and the evidence keeps all, without whoever has left', () => {
  let rounds: Rounds = { ...NO_ROUNDS, versions: 2 };
  for (const number of [1, 2, 3, 4, 5, 6])
    rounds = afterAnswer(rounds, { answer: 'explain', words: `Explanation ${number}.` }, BOSS);
  rounds = afterAnswer(rounds, { answer: 'go_on' }, BOSS);
  assert.deepEqual([explainedIn(rounds).length, explainedIn(rounds)[0]], [5, 'Explanation 2.']);
  assert.equal(rightTests(rounds), null);
  const { said: all } = earlierIn(rounds, [], [])!;
  assert.deepEqual(all![0], { by: 'maintainer', words: 'Explanation 1.', tests: [] });
  assert.equal(all!.length, 6);
  const gone = earlierIn(withoutPerson(rounds, BOSS.person), [], [])!;
  assert.deepEqual(gone.said![0], { by: null, words: 'Explanation 1.', tests: [] });
});

test('what failed before the change is no fault of it', () => {
  const run = broke('old', 'new');
  const before = { ...run.baseline!, failed: 1, failed_tests: ['old'] };
  assert.deepEqual(brokenTests({ ...run, baseline: before }), ['new']);
  assert.deepEqual(brokenTests({ ...run, baseline: null }), []);
  // A stranger chose this name, and everybody after them can get to read it.
  assert.deepEqual(brokenTests(broke('x'.repeat(300))), ['x'.repeat(200)]);
});

test('nobody asks about a plan, because the maintainer reads all of it', async () => {
  const wish = no('Wrong.', next('ask_project', 'Too large.', 'too_large'));
  const ready: Rounds = { ...NO_ROUNDS, review: 3, versions: 30, may_suggest: true };
  const reviews = [said('ann', 'correctness', wish), said('bob', 'security', wish)];
  assert.equal(end(ready, reviews, USUAL, true).next, 'repair');
});

test('after a new start the count of reviews begins again, and the versions go on', () => {
  const { rounds } = end(NO_ROUNDS, [said('ann', 'correctness', no('Wrong.'))]);
  const fresh = afterStart(rounds, 'sha256:old', ['It is too long.']);
  assert.deepEqual([fresh.review, fresh.versions, fresh.points, fresh.why], [1, 1, [], ['It is too long.']]);
  assert.deepEqual([fresh.given_up!.digest, fresh.given_up!.points.length], ['sha256:old', 1]);
  assert.equal(afterStart(rounds, null, []).given_up, null);
});

test('what everybody reads holds no name and not a word about safety', () => {
  const { rounds } = end(NO_ROUNDS, [
    said('ann', 'correctness', no('The word is wrong.')),
    said('bob', 'security', no('Anybody can log in.')),
  ]);
  const shown = wentBack(rounds, {
    ...{ issue: 1, title: null, state: 'writing', since: START, put_aside_at: null },
  });
  assert.deepEqual([shown.points.length, shown.safety], [1, { open: 1, solved: 0 }]);
  assert.doesNotMatch(JSON.stringify(shown), /ann|bob|log in/);
  assert.doesNotMatch(JSON.stringify(withoutPerson(rounds, 'ann')), /"ann"/);
  assert.equal(openPoints(withoutPerson(rounds, 'ann')).length, 2, 'the problem stays');
});

const wrote = (owner: string, over: Partial<Writer> = {}): Writer => ({
  ...{ owner, device: `dev_${owner}`, part: true, familiar: 'known', back_at: null },
  ...over,
});

test('after two versions that came back somebody lets others go first for a day', () => {
  const rule = { backOften: 2, againMs: DAY };
  const back = (at: number): Writer => wrote('ann', { back_at: at });
  assert.equal(waitsToWrite([back(START)], 'ann', rule, START), false);
  const twice = [back(START - 5 * DAY), back(START), wrote('bob')];
  assert.equal(waitsToWrite(twice, 'ann', rule, START + DAY - 1), true);
  assert.equal(waitsToWrite(twice, 'ann', rule, START + DAY), false);
  assert.equal(waitsToWrite(twice, 'bob', rule, START), false);
});

test('the list of writers stays short and forgets nobody', () => {
  let writers: Writer[] = [];
  for (let version = 0; version < 20; version++)
    writers = withWriter(writers, wrote('ann', { familiar: version === 0 ? 'new' : 'known' }), 2);
  writers = withWriter(writers, wrote('bob', { part: false }), 2);
  assert.deepEqual(
    writers.map(({ owner, part }) => [owner, part]),
    [
      ['ann', true],
      ['ann', true],
      ['bob', false],
    ],
  );
  assert.equal(hasNewWriter(writers), true, 'they were new when they wrote a part of it');
  assert.equal(hasNewWriter([wrote('cleo', { part: false, familiar: 'new' })]), false);
});
