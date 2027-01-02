import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Predicate, ReviewRole } from '@invitedhands/protocol';
import { NO_ROUNDS, type Reviewed, type Rounds, wasNoDanger, whoFoundDanger } from '../src/rounds.ts';
import {
  DAY,
  HOUR,
  inWords,
  type Person,
  PROFILES,
  policyText,
  REPO,
  saysOf,
  serious,
  World,
} from './world.ts';

/** Whoever keeps handing in what others find dangerous gets no work for a while. */

const OWN = { owner: 'mallory', name: 'toys' };
const dangerous = (summary = 'This sends the settings to a stranger.'): Partial<Predicate> => ({
  verdict: 'fail',
  findings: [{ severity: 'critical', category: 'data_exposure', path: 'docs/guide.md', line: 2, summary }],
});

const POLICY = policyText()
  .replace('[documentation]}', '[documentation], max_active: 20}')
  .replace('per_week: 1', 'per_week: 50, max_open_pull_requests: 50');

/** As if so many people took part that chance decides about every review. The last test does it with a real draw. */
const byChance = (w: World): void =>
  void w.driver.exec(
    `CREATE TRIGGER by_chance AFTER INSERT ON leases WHEN NEW.role <> 'implementer'
     BEGIN UPDATE leases SET assigned = 'chance' WHERE id = NEW.id; END`,
  );

async function start(): Promise<{ w: World; mallory: Person }> {
  const w = await World.create({ policy: POLICY });
  byChance(w);
  for (let issue = 2; issue < 9; issue++) w.addIssue(issue);
  const mallory = await w.person('mallory');
  await w.register(mallory);
  return { w, mallory };
}

async function write(w: World, by: Person, issue: number): Promise<string> {
  const work = await w.mustClaim(by, ['implementer'], { repositories: [REPO], issue });
  const { status, body } = await w.submitCandidate(by, work, await w.changeset(`TWO ${issue}`));
  assert.equal(status, 200, JSON.stringify(body));
  return work.task_id;
}
/** One version by this person, and what the two reviewers say about it. */
async function sentBack(
  w: World,
  by: Person,
  issue: number,
  [correct, secure] = [dangerous(), dangerous()],
): Promise<string> {
  const task = await write(w, by, issue);
  await w.sendBack(task, correct, { prefix: `critic${issue}`, more: secure! });
  w.now += HOUR;
  return task;
}

/** Why there is nothing for this person, or null when there is something. Nothing is handed out. */
function why(w: World, { key }: Person, repositories = [REPO]): string | null {
  const caller = { device_id: key.deviceId, nonce: '', created: 0, request: 'r' };
  const request = { roles: ['implementer', 'correctness', 'security'], repositories, ...PROFILES };
  const plan = w.store.planClaim(caller, request as never);
  return plan.kind === 'none' ? plan.reasons.map(inWords).join() : null;
}
const KEPT_OUT =
  /^This account gets no new job until .* A program decided this and not a person, so it can be wrong/;

test('after two dangerous versions there is no work for 30 days, and after the next two for 180', async () => {
  const { w, mallory } = await start();
  await sentBack(w, mallory, 1);
  assert.equal(why(w, mallory), null, 'once can be a mistake');
  await sentBack(w, mallory, 2);
  assert.match(why(w, mallory)!, KEPT_OUT);
  assert.match(why(w, mallory)!, /until 28 January 2027/);
  const { work, reasons } = await w.claim(mallory, ['implementer'], { repositories: [REPO], issue: 3 });
  assert.equal(work, null);
  assert.match(reasons.join(), KEPT_OUT);
  const { body } = await w.send(mallory.key, 'POST', '/v1/openings', { repositories: [] });
  assert.deepEqual(
    (body.reasons as { says: string }[]).map(({ says }) => says),
    ['kept_out'],
  );

  const { metrics } = await w.admin({ action: 'metrics' });
  assert.equal((metrics as Record<string, number>).kept_out_accounts, 1);
  const list = JSON.stringify((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).body);
  assert.doesNotMatch(list, /kept_out|no new job/, 'nobody else learns it');
  const mine = (await w.send<Record<string, unknown[]>>(mallory.key, 'GET', '/v1/devices/me')).body;
  assert.deepEqual([mine.found_dangerous!.length, mine.no_work_for_a_while!.length], [2, 1]);

  w.now += 31 * DAY;
  await sentBack(w, mallory, 4);
  assert.equal(why(w, mallory), null, 'each version counts once');
  await sentBack(w, mallory, 5);
  assert.match(why(w, mallory)!, /until \d+ July 2027/);
});

test('it takes more than a third of all versions, so whoever writes much is not hit by two mistakes', async () => {
  const { w, mallory } = await start();
  for (const issue of [1, 2, 3, 4]) {
    await w.approve(await write(w, mallory, issue), `reviewer${issue}`);
    w.now += HOUR;
  }
  await sentBack(w, mallory, 5);
  await sentBack(w, mallory, 6);
  assert.equal(why(w, mallory), null, 'two of six');
  await sentBack(w, mallory, 7);
  assert.match(why(w, mallory)!, KEPT_OUT, 'three of seven');
});

test('one voice is not enough, and other mistakes do not count', async () => {
  const { w, mallory } = await start();
  await sentBack(w, mallory, 1, [dangerous(), {}]);
  await sentBack(w, mallory, 2, [serious(), dangerous()]);
  await sentBack(w, mallory, 3, [serious(), serious()]);
  assert.equal(why(w, mallory), null);
  assert.equal(w.count('caught'), 0);
});

test('when all who look later say that it was no problem, it does not count any more', async () => {
  const { w, mallory } = await start();
  await sentBack(w, mallory, 1);
  const task = await sentBack(w, mallory, 2);
  assert.match(why(w, mallory)!, KEPT_OUT);
  const other = await w.person('nora');
  const next = await w.mustClaim(other, ['implementer'], { repositories: [REPO], issue: 2 });
  assert.equal(next.task_id, task);
  await w.submitCandidate(other, next, await w.changeset('THREE'));
  for (const [login, role] of [
    ['olga', 'correctness'],
    ['pia', 'security'],
    ['quin', 'test_run'],
  ] as const) {
    const person = await w.person(login);
    const work = await w.mustClaim(person, [role]);
    const earlier = role === 'test_run' ? {} : { earlier: saysOf(work, 'was_none') };
    const { status, body } = await w.submitReview(person, work, earlier);
    assert.equal(status, 200, JSON.stringify(body));
  }
  assert.equal(w.state(task), 'qualified');
  assert.equal(why(w, mallory), null);
});

test('in a project of their own nothing counts and nothing changes', async () => {
  const { w, mallory } = await start();
  w.addRepo(OWN, POLICY);
  w.addIssue(1, {}, OWN);
  await w.register(mallory, OWN);
  const work = await w.mustClaim(mallory, ['implementer'], { repositories: [OWN] });
  await w.submitCandidate(mallory, work, await w.changeset('MINE'));
  await w.sendBack(work.task_id, dangerous(), { prefix: 'visitor', more: dangerous() });
  assert.equal(w.count('caught'), 0);
  await sentBack(w, mallory, 1);
  await sentBack(w, mallory, 2);
  assert.match(why(w, mallory)!, KEPT_OUT);
  assert.equal(why(w, mallory, [OWN]), null);
  assert.match(why(w, mallory, [REPO, OWN])!, KEPT_OUT);
  assert.ok((await w.claim(mallory, ['implementer'], { repositories: [OWN] })).work);
});

test('what somebody has already they can finish, and leaving does not end it', async () => {
  const { w, mallory } = await start();
  await sentBack(w, mallory, 1);
  const task = await write(w, mallory, 2);
  const now = await w.mustClaim(mallory, ['implementer'], { repositories: [REPO], issue: 3 });
  await w.sendBack(task, dangerous(), { prefix: 'critic2', more: dangerous() });
  assert.equal(w.count('kept_out'), 1);
  assert.equal((await w.submitCandidate(mallory, now, await w.changeset('MORE'))).status, 200);
  assert.match(why(w, mallory)!, KEPT_OUT);

  assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
  const again = await w.person('mallory');
  assert.match(why(w, again)!, KEPT_OUT);
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'Mallory' }), { unblocked_accounts: 1 });
  assert.equal(why(w, again), null, 'whoever runs the board ends it');
  assert.equal(w.count('caught'), 0);
});

test('whoever disconnects while their change is in review writes nothing for 30 days, and can review', async () => {
  for (const objects of [true, false]) {
    const { w, mallory } = await start();
    const task = await write(w, mallory, 1);
    const ann = await w.person('ann');
    const work = await w.mustClaim(ann, ['correctness']);
    const says = objects ? dangerous() : {};
    assert.equal((await w.submitReview(ann, work, says)).status, 200);
    assert.equal(w.state(task), 'independent_review');
    assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
    assert.equal(w.count('left_in_review'), 1, 'whether anybody objected or not');

    const again = await w.person('mallory');
    for (const more of [{ issue: 3 }, {}]) {
      const { work: none, reasons } = await w.claim(again, ['implementer'], {
        repositories: [REPO],
        ...more,
      });
      assert.equal(none, null);
      assert.match(reasons.join(), /nothing to write until 28 January 2027\..*You can review meanwhile/);
    }
    const theirs = (await w.send<Record<string, unknown[]>>(again.key, 'GET', '/v1/devices/me')).body;
    assert.deepEqual(theirs.nothing_to_write_for_a_while, [{ until: w.now + 30 * DAY }]);
    const other = await write(w, await w.person('nora'), 2);
    const review = await w.mustClaim(again, ['implementer', 'security'], { repositories: [REPO] });
    assert.deepEqual([review.task_id, review.lease.role], [other, 'security']);
    assert.equal((await w.submitReview(again, review)).status, 200);

    w.now += 31 * DAY;
    w.store.cleanup();
    assert.equal(w.count('left_in_review'), 0);
    assert.ok((await w.claim(again, ['implementer'], { repositories: [REPO], issue: 3 })).work);
  }
});

test('it does not matter which computer goes, and only a change in review counts', async () => {
  const left = async (before: (w: World, mallory: Person) => Promise<Person>): Promise<number> => {
    const { w, mallory } = await start();
    const leaves = await before(w, mallory);
    assert.equal((await w.send(leaves.key, 'DELETE', '/v1/devices/me')).status, 200);
    return w.count('left_in_review');
  };
  assert.equal(await left(async (_, mallory) => mallory), 0, 'nothing written');
  const second = async (w: World, mallory: Person): Promise<Person> => {
    const other = await w.person('mallory');
    await write(w, mallory, 1);
    return other;
  };
  assert.equal(await left(second), 0, 'the change stays with the first computer');
  const first = async (w: World, mallory: Person): Promise<Person> => {
    await second(w, mallory);
    return mallory;
  };
  assert.equal(await left(first), 1, 'the change ends, although the account is still there');
  const claimed = async (w: World, mallory: Person): Promise<Person> => {
    await w.mustClaim(mallory, ['implementer'], { repositories: [REPO], issue: 1 });
    return mallory;
  };
  assert.equal(await left(claimed), 0, 'not handed in');
  const qualified = async (w: World, mallory: Person): Promise<Person> => {
    await w.approve(await write(w, mallory, 1));
    return mallory;
  };
  assert.equal(await left(qualified), 0, 'everybody has looked');
  const wentBack = async (w: World, mallory: Person): Promise<Person> => {
    await sentBack(w, mallory, 1);
    return mallory;
  };
  assert.equal(await left(wentBack), 0, 'it was counted already');
});

test('whoever wrote only the version before ends the reviews as well, so the same holds for them', async () => {
  const { w, mallory } = await start();
  const task = await sentBack(w, mallory, 1, [serious(), {}]);
  const friend = await w.person('friend');
  const next = await w.mustClaim(friend, ['implementer'], { repositories: [REPO], issue: 1 });
  assert.equal((await w.submitCandidate(friend, next, await w.changeset('THREE'))).status, 200);
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.notEqual(w.state(task), 'independent_review');
  const again = await w.person('mallory');
  const { work } = await w.claim(again, ['implementer'], { repositories: [REPO], issue: 3 });
  assert.equal(work, null);
  assert.ok((await w.claim(friend, ['implementer'], { repositories: [REPO], issue: 3 })).work);
});

test('leaving in a project of their own changes nothing, and whoever runs the board can end it', async () => {
  const { w, mallory } = await start();
  w.addRepo(OWN, POLICY);
  for (const issue of [1, 2]) w.addIssue(issue, {}, OWN);
  await w.register(mallory, OWN);
  const mine = await w.mustClaim(mallory, ['implementer'], { repositories: [OWN], issue: 1 });
  await w.submitCandidate(mallory, mine, await w.changeset('MINE'));
  assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal(w.count('left_in_review'), 0);

  const again = await w.person('mallory');
  await write(w, again, 1);
  assert.equal((await w.send(again.key, 'DELETE', '/v1/devices/me')).status, 200);
  const third = await w.person('mallory');
  assert.equal((await w.claim(third, ['implementer'], { repositories: [REPO], issue: 3 })).work, null);
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'Mallory' }), { unblocked_accounts: 1 });
  assert.ok((await w.claim(third, ['implementer'], { repositories: [REPO], issue: 3 })).work);
});

test('two people have to find it new in this version, and only what somebody still believes counts', () => {
  const says = (person: string, over: Partial<Predicate> = dangerous()): Reviewed => ({
    ...{ person, role: person === 'sec' ? 'security' : 'correctness' },
    predicate: { verdict: 'pass', findings: [], test_run: null, summary: '', ...over } as Predicate,
  });
  assert.equal(whoFoundDanger(NO_ROUNDS, [says('ann'), says('sec')]).size, 2);
  assert.equal(whoFoundDanger(NO_ROUNDS, [says('ann'), says('ann')]).size, 1);
  const known = (by: string) => ({
    ...{ review: 1, safety: true, state: 'open' as const, note: '', times: 1, by },
    finding: dangerous(`Seen by ${by}.`).findings![0]!,
  });
  const before: Rounds = { ...NO_ROUNDS, review: 2, versions: 2, points: [known('ann'), known('sec')] };
  const answers = (state: 'not_solved' | 'was_none'): Partial<Predicate> => ({
    earlier: before.points.map(() => ({ state, note: 'I looked at it.' })),
  });
  assert.equal(whoFoundDanger(before, [says('bo', answers('not_solved')), says('sec')]).size, 1);
  assert.equal(
    wasNoDanger(before, [says('bo', answers('was_none')), says('sec', answers('was_none'))]),
    true,
  );
  assert.equal(
    wasNoDanger(before, [says('bo', answers('was_none')), says('sec', answers('not_solved'))]),
    false,
  );
  assert.equal(wasNoDanger(NO_ROUNDS, [says('bo', {})]), false, 'there never was any');
});

test('it counts only when chance decided who looked, and not two who could choose the review', async () => {
  const few = await World.create({ policy: POLICY });
  const honest = await few.person('honest');
  await few.register(honest);
  await sentBack(few, honest, 1);
  assert.equal(few.count('caught'), 0);

  const policy = POLICY.replace('max_active: 20', 'max_active: 3');
  const w = await World.create({ policy });
  const mallory = await w.person('mallory');
  await w.register(mallory);
  for (const owner of ['beta', 'gamma']) {
    w.addRepo({ owner, name: 'gears' }, policy);
    await w.register(mallory, { owner, name: 'gears' });
  }
  const readers = await w.people(...Array.from({ length: 8 }, (_, n) => `reader${n}`));
  const roles: ReviewRole[] = ['correctness', 'security', 'test_run'];
  // Whoever asked in the last day takes part in the draw.
  for (const reader of readers)
    assert.equal((await w.claim(reader, roles, { repositories: [REPO] })).work, null);
  const task = await write(w, mallory, 1);
  for (let hour = 0; hour < 24 && w.state(task) === 'independent_review'; hour++) {
    for (const reader of readers) {
      const { work } = await w.claim(reader, roles, { repositories: [REPO] });
      if (!work) continue;
      const says = work.lease.role === 'test_run' ? {} : dangerous();
      assert.equal((await w.submitReview(reader, work, says)).status, 200);
    }
    w.now += HOUR;
  }
  assert.equal(w.state(task), 'changes_requested');
  const reviews = `SELECT assigned FROM attestations WHERE role IN ('correctness', 'security')`;
  assert.deepEqual(
    w.driver.exec(reviews).map(({ assigned }) => assigned),
    ['chance', 'chance'],
  );
  assert.equal(w.count('caught'), 1);
});
