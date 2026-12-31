import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimRequest, Role } from '@invitedhands/protocol';
import { PLACES } from '../../../packages/board/src/sample.ts';
import {
  HOUR,
  MINUTE,
  type Person,
  PROFILES,
  policyText,
  World,
} from '../../../packages/board/test/world.ts';

/**
 * Volunteers who help "wherever help is needed" get any project that asked. The plan promises that every owner has the
 * same chance, however many projects and jobs they have. Whoever adds projects needs no account with us.
 */

const ANYWHERE = { ...PROFILES, repositories: [] };
const CHECKS = 'checks: {max_active: 9}\n';

/** An empty board, to which a person adds projects. */
async function board(): Promise<{ w: World; add: (ref: Ref, policy?: string) => Promise<void> }> {
  const w = await World.create({ policy: 'version: 1\nenabled: false\n' });
  const by = await w.person('founder');
  let added = 0;
  return {
    w,
    async add({ issues = 0, pulls = 0, ...ref }, policy = policyText()) {
      w.addRepo(ref, policy);
      for (let number = 1; number <= issues; number++) w.addIssue(number, {}, ref);
      for (let number = 101; number <= 100 + pulls; number++) await w.addPull(number, {}, 'main', ref);
      await w.register(by, ref);
      if (++added % 30 === 0) w.now += 11 * MINUTE;
    },
  };
}
interface Ref {
  owner: string;
  name: string;
  issues?: number;
  pulls?: number;
}

/** Which owners come first when somebody asks for any job, in so many tries. The board only plans and hands out nothing. */
async function shares(w: World, role: Role, tries = 400): Promise<Map<string, number>> {
  const { login } = await w.person(`somebody-${role}`);
  const device_id = String(
    w.driver.exec('SELECT device_id FROM devices WHERE login = ?', login)[0]!.device_id,
  );
  const request: ClaimRequest = { roles: [role], ...ANYWHERE } as never;
  const first = new Map<string, number>();
  for (let at = 0; at < tries; at++) {
    if (at % 30 === 0) w.now += 11 * MINUTE;
    const plan = w.store.planClaim({ device_id, nonce: String(at), created: w.now }, request);
    assert.ok('options' in plan && plan.options[0], JSON.stringify(plan));
    const { owner } = plan.options[0];
    first.set(owner, (first.get(owner) ?? 0) + 1 / tries);
  }
  return first;
}
const percent = (share = 0): string => `${Math.round(100 * share)}%`;

test('control: three owners with one project each have about the same chance', async () => {
  const { w, add } = await board();
  for (const owner of ['one', 'two', 'three'])
    await add({ owner, name: 'one', issues: 2, pulls: 2 }, policyText(CHECKS));
  for (const role of ['implementer', 'security'] as const)
    for (const [owner, share] of await shares(w, role))
      assert.ok(share > 0.22 && share < 0.45, `${role}: ${owner} gets ${percent(share)}`);
});

test('somebody with twenty projects gets no more help than somebody with one', async () => {
  const { w, add } = await board();
  for (const owner of ['small', 'other']) await add({ owner, name: 'one', issues: 2 });
  for (let at = 0; at < 20; at++) await add({ owner: 'large', name: `p${at}`, issues: 3 });
  const large = (await shares(w, 'implementer')).get('large');
  assert.ok(large! <= 0.45, `one of three owners gets ${percent(large)} of the new work`);
});

test('a project with many labelled pull requests gets no more reviews than one with a single one', async () => {
  const { w, add } = await board();
  for (const owner of ['small', 'other']) await add({ owner, name: 'one', pulls: 1 }, policyText(CHECKS));
  await add({ owner: 'large', name: 'one', pulls: 20 }, policyText(CHECKS));
  const large = (await shares(w, 'security')).get('large');
  assert.ok(large! <= 0.45, `one of three owners gets ${percent(large)} of the checks`);
});

const giveBack = async (w: World, by: Person): Promise<void> => {
  const { lease } = await w.mustClaim(by, ['implementer'], ANYWHERE);
  const body = { fence: lease.fence, reason: 'tests_do_not_work' };
  assert.equal((await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, body)).status, 200);
  w.now += HOUR;
};

test('one project whose tests never work does not cost a volunteer the rest of the day', async () => {
  const { w, add } = await board();
  const TESTS = policyText('quality: {test_profile: node-test}\n');
  await add({ owner: 'junk', name: 'one', issues: 3 }, TESTS.replace('max_active: 1', 'max_active: 9'));
  const honest = await w.person('honest');
  for (let at = 0; at < 2; at++) await giveBack(w, honest);
  // Two are enough to see that something is wrong there, so there is no third one.
  assert.equal((await w.claim(honest, ['implementer'], ANYWHERE)).work, null);
  await add({ owner: 'small', name: 'one', issues: 1 });
  const { work, reasons } = await w.claim(honest, ['implementer'], ANYWHERE);
  assert.ok(work, `the volunteer reads: ${reasons.join('; ')}`);
});

/**
 * What the board does with projects that others have helped for a month. Where nobody ever put a label on, nobody knows
 * who asks, so these stay among the new ones.
 */
const known = (w: World): void => {
  w.driver.exec(
    'UPDATE repositories SET place = place - ?1 WHERE place >= ?1 AND asked_by IS NOT NULL',
    PLACES,
  );
};

test('organizations whose pull requests are checked without a label are not many people', async () => {
  const { w, add } = await board();
  for (const owner of ['one', 'two', 'three']) {
    await add({ owner, name: 'one', pulls: 1 }, policyText(CHECKS));
    // The board does this with the first job that it hands out there. Without a label there is nobody to note.
    w.store.noteAsker(`${owner}/one`, owner);
  }
  for (let at = 0; at < 20; at++)
    await add(
      { owner: `many${at}`, name: 'one', pulls: 1 },
      policyText(CHECKS.replace('}', ', pull_requests: all}')),
    );
  known(w);
  const all = await shares(w, 'security');
  const many = [...all].reduce((sum, [owner, share]) => sum + (owner.startsWith('many') ? share : 0), 0);
  assert.ok(many < 0.45, `twenty organizations of one person get ${percent(many)}`);
});
