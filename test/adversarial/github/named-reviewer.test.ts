import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKey } from '@invitedhands/protocol';
import { type Confirmation, confirmSigners } from '../../../packages/github/src/confirm.ts';
import {
  BOARD,
  bundleOf,
  certified,
  DECIDED,
  pages,
  type Seat,
  signer,
  taskFor,
} from '../../../packages/github/test/signed-evidence.ts';

/**
 * A maintainer can name the accounts whose AI does the security review, their own for example. Our check at GitHub must
 * not let that look like the work of strangers. `org` owns the made-up project, `helper` is somebody they trust.
 */

const DAY = 24 * 60 * 60_000;
const ISSUE = '/repos/org/project/issues/7';
const board = (await generateKey()).key;

/** What the check finds out at GitHub. The label is there for longer than the 7 days. */
async function confirmed(
  quality: string,
  checks: readonly (readonly [who: string, role: Seat['role']])[],
): Promise<Confirmation> {
  const own_checks = { from: DECIDED - DAY, people: ['org'] };
  const task = await taskFor({ own_checks }, `quality: {${quality}}\n`);
  const seats: Seat[] = [{ by: await signer('dana'), role: 'implementer' }];
  for (const [who, role] of checks) seats.push({ by: await signer(who), role });
  const evidence = await certified(board, await bundleOf({ task, seats }));
  const github = pages();
  const at = (days: number): string => new Date(DECIDED - days * DAY).toISOString();
  const person = (login: string): object => ({ login, type: 'User' });
  github.set(ISSUE, { created_at: at(30), user: person('reporter') });
  github.set(`${ISSUE}/events?per_page=100&page=1`, [
    {
      ...{ event: 'labeled', created_at: at(8), actor: person('org'), performed_via_github_app: null },
      label: { name: task.policy.tasks.eligible_labels[0] },
    },
  ]);
  const ask = async (path: string): Promise<unknown> => github.get(path) ?? null;
  const found = await confirmSigners(evidence, { board: BOARD, gone_counts: false, until: DECIDED, ask });
  assert.deepEqual([found.result, found.problems], ['confirmed', []], 'control');
  return found;
}

test('the check at GitHub says that the project chose who did the security review', async () => {
  const { signers } = await confirmed('security_reviewers: [org]', [
    ['ann', 'correctness'],
    ['org', 'security'],
  ]);
  assert.match(signers!, /named/);
});

test('the check at GitHub never says that volunteers helped when none did', async () => {
  const named = await confirmed('security_reviewers: [org]', [
    ['org', 'correctness'],
    ['org', 'security'],
  ]);
  assert.equal(named.own.all, true, 'named for the security review');
  const trusted = await confirmed('trusted_reviewers: [helper]', [
    ['org', 'correctness'],
    ['org', 'security'],
    ['helper', 'final'],
  ]);
  assert.equal(trusted.own.all, true, 'trusted with the last look');
});
