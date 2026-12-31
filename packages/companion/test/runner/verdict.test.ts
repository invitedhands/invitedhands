import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@invitedhands/protocol';
import type { ReviewAnswer } from '../../src/contracts.ts';
import type { Remark } from '../../src/runner/aside.ts';
import { decide } from '../../src/runner/verdict.ts';
import { sharedRepo } from './helpers.ts';
import { changeOf } from './job-helpers.ts';

/** What a review comes to, for every way in which its parts can disagree. */

const remark = (severity: Finding['severity'], place: Partial<Omit<Remark, 'item'>> = {}): Remark => ({
  item: { severity, category: 'correctness', path: 'src/sum.js', line: 1, summary: 'x' },
  ...{ said_old: false, old: false, ...place },
});
const HIGH = remark('high');
const LOW = remark('low');
const HIGH_BEFORE = remark('high', { said_old: true, old: true });
/** Said to be old, and its place does not fit to that. */
const HIGH_CLAIMED_OLD = remark('high', { said_old: true });
const COMPLETE = { objects: false, missing: [] };
const ONE_OPEN = { objects: false, missing: [2] };
const ONE_DENIED = { objects: true, missing: [] };

async function changeset() {
  const files = { 'src/sum.js': 'a\n' };
  return changeOf(sharedRepo(files).commit, { 'src/sum.js': 'b\n' }, files);
}

test('a review comes to what its parts say, and the stricter part counts', async () => {
  type Said = ReviewAnswer['verdict'];
  const cases: [name: string, Said, Remark[], typeof COMPLETE | typeof ONE_OPEN, Said, objects: boolean][] = [
    ['nothing against it', 'pass', [], COMPLETE, 'pass', false],
    ['only something small', 'pass', [LOW], COMPLETE, 'pass', false],
    ['an approval next to a serious finding', 'pass', [HIGH], COMPLETE, 'fail', true],
    ['an approval next to a "no" of the list', 'pass', [], ONE_DENIED, 'fail', true],
    ['an approval with a statement left out', 'pass', [], ONE_OPEN, 'inconclusive', false],
    ['an approval next to a flaw from before', 'pass', [HIGH_BEFORE], COMPLETE, 'pass', false],
    ['a flaw that is only called old', 'pass', [HIGH_CLAIMED_OLD], COMPLETE, 'fail', true],
    ['undecided, and a serious finding', 'inconclusive', [HIGH], COMPLETE, 'fail', true],
    ['undecided, and a "no" of the list', 'inconclusive', [], ONE_DENIED, 'fail', true],
    ['undecided', 'inconclusive', [LOW], COMPLETE, 'inconclusive', false],
    ['an objection with its reason', 'fail', [HIGH], COMPLETE, 'fail', true],
    ['an objection without a reason', 'fail', [], COMPLETE, 'inconclusive', false],
    ['an objection with only something small', 'fail', [LOW], COMPLETE, 'inconclusive', false],
    ['an objection only to a flaw from before', 'fail', [HIGH_BEFORE], COMPLETE, 'inconclusive', false],
    [
      'one to a flaw from before and to something small',
      'fail',
      [HIGH_BEFORE, LOW],
      COMPLETE,
      'inconclusive',
      false,
    ],
    ['an objection with a statement left out', 'fail', [HIGH], ONE_OPEN, 'fail', true],
  ];
  const change = { type: 'bugfix' as const, changeset: await changeset() };
  for (const [name, verdict, remarks, answers, expected, objects] of cases) {
    const decided = decide({ verdict, issue_reproduced: 'not_attempted' }, remarks, answers, change);
    assert.deepEqual([decided.verdict, decided.objects], [expected, objects], name);
  }
});

test('whoever could not see the bug objects, whatever else they answer', async () => {
  const change = { type: 'bugfix' as const, changeset: await changeset() };
  for (const verdict of ['pass', 'fail', 'inconclusive'] as const) {
    const decided = decide({ verdict, issue_reproduced: 'no' }, [HIGH_BEFORE], COMPLETE, change);
    assert.equal(decided.objects, true, verdict);
    assert.equal(decided.verdict, verdict);
    assert.deepEqual(decided.hidden, [HIGH_BEFORE], 'the flaw from before stays with the maintainer');
  }
});
