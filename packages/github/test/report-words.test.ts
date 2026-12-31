import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Evidence,
  type Finding,
  generateKey,
  objection,
  type Predicate,
  type SuiteResult,
} from '@invitedhands/protocol';
import { openEvidence } from '../src/evidence.ts';
import { objectionsOf, placeOf, type Said, whatTheySaid } from '../src/report-words.ts';
import {
  bundleOf,
  certified,
  DECIDED,
  type Made,
  type Seat,
  signer,
  taskFor,
  team,
  tester,
  WITH_TESTS,
} from './signed-evidence.ts';

/** The report that a maintainer reads: made from what the reviewers signed, and not from our rules. */

const board = (await generateKey()).key;
const finding = (over: Partial<Finding> = {}): Finding => ({
  ...{ severity: 'high', category: 'correctness', path: 'src/a.js', line: 5, summary: 'Off by one.' },
  ...over,
});
const against = (...findings: Finding[]): Partial<Predicate> => ({ verdict: 'fail', findings });

async function said(made: Made, tests_passed = false): Promise<Said> {
  const evidence: Evidence = await certified(board, await bundleOf(made));
  const { opened } = await openEvidence(evidence);
  return whatTheySaid(evidence, opened, tests_passed);
}
/** Two reviewers, of whom the first signs this. */
async function pair(first: Partial<Predicate>, second: Partial<Predicate> = {}): Promise<Seat[]> {
  const [one, other] = (await team('ann', 'bob')).slice(1);
  return [
    { ...one!, signed: first },
    { ...other!, signed: second },
  ];
}

test('it says what is wrong and where, how many found something, and how the tests went', async () => {
  const leak = finding({ severity: 'critical', category: 'data_exposure', path: null, line: null });
  const small = finding({ severity: 'low', category: 'maintainability', line: null, summary: 'A typo.' });
  const seats = [...(await pair(against(finding(), leak, small))), await tester()];
  const { summary, objections, remarks, done } = await said(
    { seats, task: await taskFor({}, WITH_TESTS) },
    true,
  );
  assert.equal(summary, 'Objections. One of two reviews found a problem.');
  assert.deepEqual(objections, [
    { what: 'A very serious security problem', path: null, line: null, text: 'Off by one.' },
    { what: 'A serious mistake', path: 'src/a.js', line: 5, text: 'Off by one.' },
  ]);
  assert.deepEqual(remarks, [{ what: 'A smaller problem', path: 'src/a.js', line: null, text: 'A typo.' }]);
  assert.deepEqual([...objections, ...remarks].map(placeOf), [null, 'src/a.js, line 5', 'src/a.js']);
  assert.equal(
    done.join(' '),
    'One review looked for mistakes and one looked for security problems. The tests passed. This is the opinion of AI. It blocks nothing, and the maintainers decide.',
  );

  const both = await said({ seats: await pair(against(finding()), against(finding())) });
  assert.equal(both.summary, 'Objections. Both reviews found a problem.');
  assert.match(both.done.join(' '), /Nobody ran the tests\./);
  const nobody = await said({ seats: await pair({}, { findings: [small] }) });
  assert.deepEqual([nobody.summary, nobody.objections, nobody.remarks.length], [null, [], 1]);
});

test('tests that fail are named, and are never called a review', async () => {
  const run = await tester();
  const broken: SuiteResult = {
    ...run.signed!.test_run!.candidate,
    ...{ failed: 1, failed_tests: ['counts\nthe days'] },
  };
  const failing = { ...run, signed: { test_run: { ...run.signed!.test_run!, candidate: broken } } };
  const task = await taskFor({}, WITH_TESTS);
  const { summary, objections, done } = await said({ task, seats: [...(await pair({})), failing] });
  assert.equal(summary, 'Objections. The tests fail with this change.');
  assert.equal(objections[0]!.what, 'The tests fail with this change');
  assert.match(objections[0]!.text, /counts\s+the days/);
  assert.match(done.join(' '), /^One review .* The tests fail with this change\./);

  const odd = { ...run, signed: { ...run.signed, ...against(finding({ summary: 'It deletes files.' })) } };
  const found = await said({ task, seats: [...(await pair({})), odd] }, true);
  assert.equal(found.summary, 'Objections. Whoever ran the tests found a problem.');
  const left = await said({
    task: await taskFor({}, 'quality: {require_independent_test_run: false}\n'),
    seats: await pair(against(finding())),
  });
  assert.match(left.done.join(' '), /The project runs its tests itself, so nobody ran them here\./);
});

test('work of the project itself, and of people whom it named, is never shown as the work of strangers', async () => {
  const own_checks = { from: DECIDED - 1, people: ['org', 'maintainer'] };
  const by = async (one: string, other: string): Promise<Seat[]> => [
    { by: await signer(one), role: 'correctness', signed: against(finding()) },
    { by: await signer(other), role: 'security' },
  ];
  const starts = async (rules: string, ...people: [string, string]): Promise<string> =>
    (await said({ task: await taskFor({ own_checks }, rules), seats: await by(...people) })).summary!;
  const alone = async (...people: [string, string]): Promise<boolean> =>
    (await said({ task: await taskFor({ own_checks }), seats: await by(...people) })).only_project;
  assert.deepEqual(
    [await alone('maintainer', 'maintainer'), await alone('ann', 'maintainer'), await alone('ann', 'bob')],
    [true, false, false],
  );
  const rest = 'reviewed exactly this commit: one of two reviews found a problem.';
  assert.equal(await starts('', 'maintainer', 'maintainer'), `Objections. Only the project itself ${rest}`);
  assert.equal(
    await starts('', 'ann', 'Maintainer'),
    `Objections. Volunteers and the project itself ${rest}`,
  );
  const named = 'quality: {security_reviewers: [sam]}\n';
  assert.equal(
    await starts(named, 'ann', 'sam'),
    `Objections. Volunteers and people whom the project named ${rest}`,
  );
  assert.equal(
    await starts(named, 'maintainer', 'sam'),
    `Objections. Only the project itself with people whom it named ${rest}`,
  );
  assert.equal(await starts('', 'ann', 'bob'), 'Objections. One of two reviews found a problem.');
});

test('every reason that stops a change has words here, and nothing else gets any', async () => {
  const [seat] = (await team('ann')).slice(1);
  const { opened } = await openEvidence(await certified(board, await bundleOf({ seats: [seat!] })));
  const fine = opened[0]!.predicate;
  const run = (await tester()).signed!.test_run!;
  const cases: [string, Partial<Predicate>][] = [
    ['A serious mistake', { findings: [finding({ category: 'edge_case' })] }],
    ['A serious problem', { findings: [finding({ category: 'licensing' })] }],
    ['A review rejects the change', { verdict: 'fail', summary: 'It is not needed.' }],
    ['The described problem could not be found', { issue_reproduced: 'no' }],
    [
      'A problem that an earlier review found is not solved',
      { earlier: [{ state: 'not_solved', note: 'Still there.' }] },
    ],
    [
      'Point 2 of the project’s own list does not hold',
      { checklist: ['yes' as const, 'no' as const].map((holds) => ({ holds, note: 'It logs a name.' })) },
    ],
    ['The tests fail with this change', { test_run: { ...run, candidate: { ...run.candidate, failed: 1 } } }],
  ];
  for (const [what, over] of cases) {
    const predicate = { ...fine, ...over };
    const [first, ...more] = objectionsOf(predicate, ['Works offline.', 'Logs no names.']);
    assert.ok(objection(predicate), what);
    assert.deepEqual([first?.what, more.length], [what, 0]);
    assert.ok(first!.text.length > 0, what);
  }
  assert.equal(
    objectionsOf({ ...fine, ...cases[5]![1] }, ['Works offline.', 'Logs no names.'])[0]!.text,
    'Logs no names.\nIt logs a name.',
  );
  for (const over of [
    {},
    { verdict: 'inconclusive' as const },
    { findings: [finding({ severity: 'medium' })] },
  ])
    assert.deepEqual([objection({ ...fine, ...over }), objectionsOf({ ...fine, ...over }, [])], [null, []]);
});
