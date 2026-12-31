import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CountedAttestation,
  evaluateGate,
  type GateCheck,
  type GateInput,
  type TestRun,
} from '@invitedhands/protocol';
import { disputed, provesFix } from '../../../packages/protocol/src/test-results.ts';
import { BASE, BLOB, CODE_POLICY, digest, goodRun, scene, suite } from './fixtures.ts';

/**
 * One fault each, and exactly the one check that has to find it. The other tests of the gate have scenes in which
 * two rules say no at once, so one of the two could disappear without a sign. Found by leaving out each rule in turn.
 */

const s = await scene();
const honest = (): Record<'ian' | 'cora' | 'sam' | 'tess', CountedAttestation> => {
  const [ian, cora, sam, tess] = s.honest() as [
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
  ];
  return { ian, cora, sam, tess };
};
const people = (over: Partial<ReturnType<typeof honest>> = {}, ...more: CountedAttestation[]) => [
  ...Object.values({ ...honest(), ...over }),
  ...more,
];
function gate(attestations: CountedAttestation[], over: Partial<GateInput> = {}) {
  const { decision, simulated, checks } = evaluateGate({ ...s.input(attestations), ...over });
  const about = (id: string): string => {
    const { status, detail } = checks.find((check: GateCheck) => check.id === id)!;
    return `${status}: ${detail}`;
  };
  return { decision, simulated, about };
}
const tested = (run: Partial<TestRun>): CountedAttestation =>
  s.attest('tess', 'test_run', { test_run: goodRun(run) });
const blocked = { by: { revoked: true } };

test('what the author signed has to come from the computer that wrote the change, with a published setup', () => {
  const other = s.attest('ian', 'implementer', {}, { by: { device_id: 'dev_other' } });
  assert.match(gate(people({ ian: other })).about('implementer_statement'), /^missing/);
  const own = gate(people({ ian: s.attest('ian', 'implementer', { recipe_digest: digest }) }));
  assert.match(own.about('standard_setup'), /^fail/);
  assert.equal(own.decision, 'changes_requested');
});

test('a change for another commit, a blocked author and a made-up one are each named', () => {
  const moved = gate(people(), { changeset: { ...s.changeset, baseline_commit: BLOB } });
  assert.match(moved.about('baseline_binding'), /^fail/);
  assert.notEqual(BASE, BLOB, 'control');
  const { implementer } = s.input([]);
  const stopped = gate(people(), { implementer: { ...implementer, revoked: true } });
  assert.match(stopped.about('implementer_not_blocked'), /^fail/);
  assert.equal(stopped.decision, 'rejected', 'there is nothing that they could change about it');
  assert.equal(gate(people(), { implementer: { ...implementer, standing: 'simulated' } }).simulated, true);
});

test('for the objection of somebody who was blocked, one more review of both kinds is needed that it names', () => {
  const said = { role: 'security', verdict: 'fail' } as const;
  const gone = s.attest('mara', 'correctness', said, blocked);
  const now = gate(people({}, gone));
  assert.match(now.about('no_objection'), /^pass/);
  const why = '1 more than usual, because somebody who objected has left or was blocked';
  assert.equal(now.about('correctness_review'), `missing: 1 of 2 passed; ${why}`);
  assert.equal(now.about('security_review'), `missing: 1 of 2 passed; ${why}`);
  const more = [s.attest('dora', 'correctness'), s.attest('saul', 'security')];
  assert.equal(gate(people({}, gone, ...more)).decision, 'qualified');

  const tester = s.attest('mara', 'test_run', { verdict: 'fail' }, blocked);
  assert.match(gate(people({}, tester)).about('independent_test_run'), /^missing: 1 of 2/);
  assert.equal(gate(people({}, tester, s.attest('theo', 'test_run'))).decision, 'qualified');
});

test('two people for the same question do not replace the other one, and the seats are given as well as possible', () => {
  const { ian, cora, sam, tess } = honest();
  const twice = gate([ian, cora, s.attest('dora', 'correctness'), tess]);
  assert.equal(twice.about('review_threshold'), 'missing: 2 of 2 distinct reviewers');
  // The first one who fits also ran the tests. With the second one all three are different people.
  const late = gate([ian, s.attest('tess', 'correctness'), cora, sam, tess]);
  assert.equal(late.decision, 'qualified', late.about('independent_test_run'));
});

test('of a whole, only what nobody read is left out, and every number is right', async () => {
  const files = ['src/a.js', 'x.js', 'y.js', 'z.js', 'v.js', 'w.js'];
  const task = { ...s.task, part: { goal: 3, since: BASE, last: { files, more: 0 } } };
  const read = (owner: string, unread: string[]) => s.attest(owner, 'security', { unread });
  const { ian, cora, tess } = honest();
  const both = gate([ian, cora, read('sam', ['x.js', 'y.js']), read('saul', ['y.js', 'z.js']), tess], {
    task,
  });
  assert.match(both.about('whole_review'), /^note: .*left out 1 of the changed files: y\.js$/);
  const all = gate([ian, cora, read('sam', ['x.js']), read('saul', ['z.js']), tess], { task });
  assert.match(all.about('whole_review'), /^pass/);
});

test('each thing that can be wrong with a test run is found by itself', () => {
  const old = { exit_code: 1, failed: 2, failed_tests: ['old one'] };
  const cases: [string, Partial<TestRun>, RegExp][] = [
    ['a network', { sandbox: { ...goodRun().sandbox, network: 'bridge' as never } }, /network access/],
    [
      'failures without a name',
      { baseline: suite(old), candidate: suite({ ...old, passed: 11 }) },
      /unnamed/,
    ],
    [
      'success with failures',
      {
        baseline: suite({ failed: 1, failed_tests: ['old one'] }),
        candidate: suite({ failed: 1, failed_tests: ['old one'], passed: 11 }),
      },
      /reports success with failing tests/,
    ],
    ['nothing passed', { baseline: suite({ passed: 0 }), candidate: suite({ passed: 0 }) }, /no test passed/],
    ['one test less', { candidate: suite({ passed: 9 }) }, /fewer tests pass/],
  ];
  for (const [name, run, said] of cases) {
    const { about, decision } = gate(people({ tess: tested(run) }));
    assert.match(about('test_results'), /^fail/, name);
    assert.match(about('test_results'), said, name);
    assert.equal(decision, 'changes_requested', name);
  }
});

test('a failure that the author did not see before the change needs a third run', () => {
  const failing = suite({ exit_code: 1, failed: 1, failed_tests: ['old one'], passed: 10 });
  const run = goodRun({ baseline: failing, candidate: { ...failing, passed: 11 } });
  assert.equal(disputed(run, goodRun()), true);
  assert.equal(disputed(run, goodRun({ baseline: failing })), false, 'control');
  const ian = s.attest('ian', 'implementer', { test_run: goodRun() });
  const { about } = gate(people({ ian, tess: tested(run) }));
  assert.match(about('independent_test_run'), /^missing: 1 of 2 .*the author saw something pass/);
});

test('a test proves a fix only when nothing else explains that it passes now', () => {
  assert.equal(provesFix(goodRun()), true, 'control');
  const without = goodRun().tests_only!;
  assert.equal(provesFix(goodRun({ tests_only: { ...without, timed_out: true } })), false, 'broke off');
  const still = suite({ exit_code: 1, passed: 11, failed: 1, failed_tests: ['new test'] });
  assert.equal(provesFix(goodRun({ candidate: still })), false, 'still fails');
  const command = { kind: 'test', run: 'make test', tests_only: 'fail', candidate: 'pass' } as const;
  const custom = (baseline: 'pass' | 'fail') =>
    goodRun({ profile: 'custom', commands: [{ ...command, baseline }] } as Partial<TestRun>);
  assert.deepEqual([provesFix(custom('pass')), provesFix(custom('fail'))], [true, false]);
  assert.match(CODE_POLICY, /bugfix/, 'control: such a proof is asked for');
});
