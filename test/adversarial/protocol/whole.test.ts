import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CountedAttestation,
  evaluateGate,
  type GateResult,
  renderPullRequest,
  type TaskEnvelope,
  TaskEnvelopeSchema,
} from '@invitedhands/protocol';
import { digest, goodRun, scene } from './fixtures.ts';

/**
 * The last part of split work: the only review that sees all parts together. The change itself has two files, and the
 * list of what the other parts changed comes from the board.
 */

const s = await scene();
const OTHERS = ['one.js', 'two.js', 'three.js', 'four.js', 'five.js', 'six.js'];

const lastPart = (files: string[] = OTHERS, more = 0): TaskEnvelope => ({
  ...s.task,
  part: { goal: 3, since: 'c'.repeat(40), last: { files, more } },
});

/** One security review for each list of unread files. The gate compares the digest of the task and does not compute it. */
function decide(task: TaskEnvelope, ...reviews: (string[] | undefined)[]): GateResult {
  const people = ['sam', 'sue', 'sid'];
  const security: CountedAttestation[] = reviews.map((unread, index) =>
    s.attest(people[index]!, 'security', unread ? { unread } : {}),
  );
  const others = s.honest().filter(({ assigned_role }) => assigned_role !== 'security');
  return evaluateGate({ ...s.input([...others, ...security]), task });
}
const whole = ({ checks }: GateResult) => checks.find(({ id }) => id === 'whole_review');

test('control: a complete reading passes, a gap is a note with the name, and silence does not count', () => {
  assert.ok(TaskEnvelopeSchema.safeParse(lastPart()).success);
  const [all, some, none] = [[], ['two.js'], undefined].map((unread) => decide(lastPart(), unread)) as [
    GateResult,
    GateResult,
    GateResult,
  ];
  assert.deepEqual([all.decision, whole(all)?.status], ['qualified', 'pass'], JSON.stringify(all.checks));
  assert.deepEqual([some.decision, whole(some)?.status], ['qualified', 'note']);
  assert.match(whole(some)!.detail, /two\.js/);
  assert.deepEqual([none.decision, whole(none)?.status], ['pending', 'missing']);
});

test('a reviewer cannot make the whole look smaller, or call nothing a review', () => {
  assert.equal(decide(lastPart(), OTHERS).decision, 'pending', 'nothing but the change itself');
  assert.equal(decide(lastPart(), OTHERS.slice(0, 5)).decision, 'pending', 'more than half');
  assert.equal(decide(lastPart(), ['src/a.js']).decision, 'pending', 'a file of the change itself');
  // What did not fit on the list was read by nobody, whatever a reviewer says.
  assert.equal(whole(decide(lastPart(OTHERS, 9), []))?.status, 'note');
  // One review that does not count adds nothing to another one.
  const both = decide(lastPart(), ['two.js'], OTHERS);
  assert.deepEqual([both.decision, whole(both)?.status], ['qualified', 'note']);
  // Neither does an objection disappear because somebody else read more.
  const objects = s.attest('sue', 'security', { verdict: 'fail', unread: OTHERS });
  const result = evaluateGate({
    ...s.input([...s.honest().filter(({ assigned_role }) => assigned_role !== 'security'), objects]),
    task: lastPart(),
  });
  assert.equal(result.decision, 'changes_requested');
});

test('somebody who read nothing of the other parts has not reviewed the whole', () => {
  // The change has two files. With two others, reading only the change is half of all.
  for (const others of [
    ['one.js'],
    ['one.js', 'two.js'],
    ['one.js', 'src/a.js', 'test/a.test.js'],
    ['one.js', 'one.js'],
  ]) {
    const names = others.filter((name) => name === 'one.js' || name === 'two.js');
    const result = decide(lastPart(others), names);
    assert.notEqual(result.decision, 'qualified', `${others}: ${whole(result)?.detail}`);
  }
});

test('an unread file that is written a little differently does not count as read', () => {
  for (const name of ['./two.js', 'two.js ', 'Two.js', 'b/two.js', '', 'constructor', 'src//a.js'])
    assert.notEqual(whole(decide(lastPart(), [name]))?.status, 'pass', name);
});

test('the maintainer sees how many files nobody read, however long their names are', () => {
  const files = Array.from({ length: 600 }, (_, n) => `${'x'.repeat(230)}${n}.js`);
  const task = lastPart(files, 1000);
  const gate = decide(task, files.slice(0, 300));
  assert.equal(gate.decision, 'qualified');
  const { body } = renderPullRequest({
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
    author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    ...{ task, gate, changeset: s.changeset, candidate_digest: digest, test_run: goodRun() },
    ...{ implementer_summary: 'Joins the parts.', evidence_url: 'https://verify.example/x' },
  });
  assert.match(body, /left out 1300 of the changed files/);
  // GitHub refuses longer descriptions.
  assert.ok(body.length < 65_536);
});
