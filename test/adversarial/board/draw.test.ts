import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimRequest, ReviewRole } from '@invitedhands/protocol';
import { DAY, HOUR, MINUTE, type Person, policyText, World } from '../../../packages/board/test/world.ts';

/**
 * Reviewers are drawn among all who asked in the last day. Here one person with many accounts tries to be drawn more
 * often than the others: by asking all the time, by changing what they ask for, and by using up everybody else first.
 */

const SEATS = { correctness: 1, security: 2 } as const;
const BOTH: ReviewRole[] = ['correctness', 'security'];

/** Four owners take part. One change waits for its reviews, written by somebody who is known. */
async function waiting(): Promise<{ w: World; task: string; author: string }> {
  const w = await World.create({ policy: policyText() });
  const adds = await w.person('adds');
  await w.register(adds);
  for (const owner of ['beta', 'gamma', 'delta']) {
    const ref = { owner, name: 'app' };
    w.addRepo(ref, policyText());
    await w.register(adds, ref);
  }
  const { task } = await w.candidate();
  const [row] = w.driver.exec('SELECT implementer_owner AS owner FROM tasks WHERE id = ?', task);
  return { w, task, author: String(row!.owner) };
}

/** Says what this account would like, as its program does. Nothing is handed out. */
function asks(w: World, { key }: Person, over: Partial<ClaimRequest> = {}): void {
  const caller = { device_id: key.deviceId, nonce: `n${Math.random()}`, created: w.now / 1000 };
  w.store.planClaim(caller, { roles: BOTH, repositories: [], profiles: ['node-test'], ...over });
}

const ownerOf = (w: World, { login }: Person): string =>
  String(w.driver.exec('SELECT owner FROM devices WHERE login = ?', login)[0]!.owner);

const drawnFor = (w: World, task: string, seat: number): string[] =>
  w.driver
    .exec('SELECT owner FROM drawn WHERE task_id = ? AND seat = ? ORDER BY at', task, seat)
    .map(({ owner }) => String(owner));

/** In how many of so many draws one of these accounts gets the seat. Each draw begins anew. */
function wins(w: World, task: string, seat: number, theirs: readonly Person[], tries: number): number {
  const owners = new Set(theirs.map((person) => ownerOf(w, person)));
  let won = 0;
  for (let time = 0; time < tries; time++) {
    // The limit for questions belongs to an account, and it is not what this is about.
    if (time % 30 === 29) w.now += 11 * MINUTE;
    w.driver.exec('DELETE FROM drawn');
    w.driver.exec('UPDATE tasks SET draw_at = 0 WHERE id = ?', task);
    asks(w, theirs[time % theirs.length]!);
    const [first] = drawnFor(w, task, seat);
    assert.ok(first, 'somebody is drawn');
    if (owners.has(first)) won++;
  }
  return won;
}

/** Whoever reviewed another change of this author some days ago. */
function usedUp(w: World, people: readonly Person[], author: string): void {
  const [row] = w.driver.exec('SELECT * FROM participation LIMIT 1');
  const { id: _, ...same } = row!;
  const at = w.now - 5 * DAY;
  for (const [index, person] of people.entries()) {
    const old = {
      ...same,
      task_id: `task_old_${index}`,
      owner: ownerOf(w, person),
      role: 'security',
      author,
    };
    const values = { ...old, outcome: null, granted_at: at, ended_at: at };
    const names = Object.keys(values);
    w.driver.exec(
      `INSERT INTO participation (${names.join()}) VALUES (${names.map(() => '?').join()})`,
      ...(Object.values(values) as never[]),
    );
  }
}

test('an account that asks all day, each time for something else, is drawn as often as any other', async () => {
  const { w, task } = await waiting();
  const honest = await w.people('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9');
  const greedy = await w.person('greedy');
  for (const person of honest) asks(w, person);
  const wishes: Partial<ClaimRequest>[] = [
    { roles: ['security'] },
    { roles: ['correctness'], profiles: ['docs-only'] },
    { repositories: [{ owner: 'acme', name: 'widgets' }] },
    {},
  ];
  for (let time = 0; time < 24; time++) {
    asks(w, greedy, wishes[time % wishes.length]);
    w.now += 15 * MINUTE;
  }
  // One of ten people, so about 20 of 200. More than 45 would happen by chance once in a hundred million times.
  const won = wins(w, task, SEATS.security, [greedy], 200);
  assert.ok(won > 3 && won < 45, `${won} of 200`);
});

test('changing the question does not bring another draw before its time', async () => {
  const { w, task } = await waiting();
  const honest = await w.people('a1', 'a2', 'a3', 'a4', 'a5', 'a6');
  const greedy = await w.people('g1', 'g2', 'g3');
  for (const person of [...honest, ...greedy]) asks(w, person);
  const first = [1, 2].map((seat) => drawnFor(w, task, seat).join());
  assert.ok(first.every(Boolean), 'control: both seats are drawn');
  const theirs = new Set(greedy.map((person) => ownerOf(w, person)));
  for (let time = 0; time < 44; time++) {
    w.now += 15 * MINUTE;
    for (const person of greedy)
      asks(w, person, time % 2 ? { roles: ['security'] } : { profiles: ['docs-only'] });
    for (const [index, seat] of [1, 2].entries()) {
      // Whoever cannot take it any more is replaced. That can only be one of those who changed their wishes.
      const before = first[index]!.split(',').filter((owner) => !theirs.has(owner));
      const honestNow = drawnFor(w, task, seat).filter((owner) => !theirs.has(owner));
      if (before.length > 0) assert.deepEqual(drawnFor(w, task, seat), before, `after ${time} questions`);
      assert.ok(honestNow.length <= 1, 'never two in eleven hours');
    }
  }
});

test('reviewers who know this author already are drawn as well, or one account is left alone with the change', async () => {
  const { w, task, author } = await waiting();
  const honest = await w.people('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9');
  const waits = await w.person('waits');
  for (const person of [...honest, waits]) asks(w, person);
  usedUp(w, honest.slice(1), author);
  // One of ten people. With eight of them used up it is one of two.
  const won = wins(w, task, SEATS.security, [waits], 100);
  assert.ok(won < 30, `${won} of 100`);
});

test('a crowd of new accounts gets at most as many places as are free for new people', async () => {
  const { w, task } = await waiting();
  const honest = await w.people('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'a12');
  const crowd: Person[] = [];
  for (let number = 0; number < 40; number++) crowd.push(await w.stranger(`crowd${number}`));
  for (const person of [...honest, ...crowd]) asks(w, person);
  assert.equal(wins(w, task, SEATS.security, crowd, 60), 0, 'never for safety');
  // Four new ones for twelve that are known, of whom one is drawn for safety: 4 of 15, so about 40 of 150.
  const won = wins(w, task, SEATS.correctness, crowd, 150);
  assert.ok(won > 15 && won < 70, `${won} of 150`);
});

test('whoever asked is in the draw until the next day, and not longer', async () => {
  const { w, task } = await waiting();
  const [once, other, third] = (await w.people('once', 'other', 'third')) as [Person, Person, Person];
  asks(w, once);
  w.now += 27 * HOUR;
  for (const person of [other, third]) asks(w, person);
  assert.equal(wins(w, task, SEATS.security, [other, third], 40), 40);
  assert.ok(!drawnFor(w, task, SEATS.security).includes(ownerOf(w, once)));
});
