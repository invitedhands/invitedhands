import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAIM_WORDS } from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import { DAY, HOUR, MINUTE, policyText, REPO, World } from './world.ts';

/** Whoever writes under an issue that they want to do it themselves gets it, and volunteers' assistants leave it alone. */

const MANY = policyText('tasks: {types: [documentation], max_active: 9}\n').replace(
  'per_week: 1',
  'per_week: 9',
);

async function start(issues = 4): Promise<World> {
  const w = await World.create({ policy: MANY });
  for (let number = 2; number <= issues; number++) w.addIssue(number);
  await w.register(await w.person('founder'));
  return w;
}
const comment = (w: World, number: number, login: string, text = `${CLAIM_WORDS}.`): void =>
  w.github.addComment(REPO, number, { login, text, at: w.now });
/** Somebody new asks for exactly this issue. */
const isFree = async (w: World, issue: number): Promise<boolean> => {
  const person = await w.person(`asks-${w.now}`);
  const { work, reasons } = await w.claim(person, ['implementer'], { repositories: [REPO], issue });
  if (!work) assert.match(reasons.join(), /^Somebody is already working on this issue, or wants to\./);
  w.now += 1;
  return work !== null;
};

test('one person keeps at most two issues of a project with a comment, the oldest ones', async () => {
  const w = await start();
  for (const number of [1, 2, 3]) {
    comment(w, number, number === 2 ? 'Greedy' : 'greedy');
    w.now += HOUR;
  }
  comment(w, 4, 'modest');
  assert.deepEqual([await isFree(w, 1), await isFree(w, 2), await isFree(w, 4)], [false, false, false]);
  assert.equal(await isFree(w, 3), true, 'the third one is for everybody');
});

test('whoever gives one back can keep another one', async () => {
  const w = await start(3);
  for (const number of [1, 2, 3]) {
    comment(w, number, 'ann');
    w.now += HOUR;
  }
  for (const number of [1, 2]) assert.equal(await isFree(w, number), false);
  comment(w, 1, 'ann', "I can't continue with this.");
  assert.equal(await isFree(w, 1), true);
  assert.equal(await isFree(w, 3), false);
});

test('an issue that is not on the list any more, or an old comment, takes nobody a place', async () => {
  const w = await start(4);
  for (const number of [1, 2, 3, 4]) {
    comment(w, number, 'ann');
    w.now += HOUR;
  }
  for (const number of [1, 2]) assert.equal(await isFree(w, number), false);
  w.issue(1).state = 'closed';
  w.now += 11 * MINUTE;
  await w.register(await w.person('looks'));
  assert.equal(await isFree(w, 3), false);
  assert.equal(await isFree(w, 4), true, 'control: this would be the third');
  assert.equal(w.driver.exec('SELECT DISTINCT login FROM spoken_for').length, 1);
  w.now += 29 * DAY;
  await w.service.maintain();
  assert.deepEqual(w.driver.exec('SELECT * FROM spoken_for'), []);
});

test('a label from after the comment says that volunteers are wanted, and then the comment counts nowhere', async () => {
  const w = await start(3);
  for (const number of [1, 2, 3]) comment(w, number, 'ann');
  w.now += HOUR;
  w.reapprove(1);
  assert.equal(await isFree(w, 1), true);
  for (const number of [2, 3]) assert.equal(await isFree(w, number), false);
});

test('a job that has begun ends when a person wants to do the issue, and the volunteer hears why', async () => {
  const w = await start(1);
  const ben = await w.person('ben');
  const { task_id, lease } = await w.mustClaim(ben, ['implementer'], { repositories: [REPO], issue: 1 });
  w.now += 10 * MINUTE;
  comment(w, 1, 'ann');
  const renew = () => w.send(ben.key, 'POST', `/v1/leases/${lease.id}/renew`, { fence: lease.fence });
  const looks = w.github.calls;
  assert.equal((await renew()).status, 200);
  assert.equal(w.github.calls, looks, 'a job asks every five minutes, and we look every twenty');
  w.now += 11 * MINUTE;
  const { status, body } = await renew();
  assert.equal(status, 410);
  assert.match(
    (body.error as { message: string }).message,
    /^Somebody wrote under this issue that they want/,
  );
  assert.equal(w.state(task_id), 'cancelled');
  assert.match((await w.status(ben, task_id)).checks[0]!.detail, /People go first/);
  assert.equal(await isFree(w, 1), false);
  // It is no job that Ben gave back, and the next one is there at once.
  w.addIssue(2);
  await w.register(ben);
  w.now += 11 * MINUTE;
  await w.mustClaim(ben, ['implementer'], { repositories: [REPO], issue: 2 });
});

test('a change that was handed in goes on, and so does a job when a third wish does not count', async () => {
  const w = await start(3);
  const { task } = await w.candidate(1);
  comment(w, 1, 'ann');
  const ben = await w.person('ben');
  w.addIssue(4);
  for (const number of [2, 3]) {
    w.now += MINUTE;
    comment(w, number, 'ann');
    assert.equal(await isFree(w, number), false);
  }
  await w.register(ben);
  const third = await w.mustClaim(ben, ['implementer'], { repositories: [REPO], issue: 4 });
  w.now += MINUTE;
  comment(w, 4, 'ann');
  w.now += 25 * MINUTE;
  const renewed = await w.send(ben.key, 'POST', `/v1/leases/${third!.lease.id}/renew`, { fence: 1 });
  assert.equal(renewed.status, 200);
  w.now += LIMITS.recheckOpenMs;
  await w.service.maintain();
  assert.equal(w.state(task), 'independent_review');
});

/** Ben's assistant starts, somebody comments five minutes later, and the next look comes after twenty. */
async function draft(w: World, issue: number, by: string, wants: string[]): Promise<string> {
  const person = await w.person(by);
  const { task_id, lease } = await w.mustClaim(person, ['implementer'], { repositories: [REPO], issue });
  w.now += 5 * MINUTE;
  for (const login of wants) comment(w, issue, login);
  w.now += 21 * MINUTE;
  await w.send(person.key, 'POST', `/v1/leases/${lease.id}/renew`, { fence: lease.fence });
  return w.state(task_id);
}

test('one account ends one draft in four weeks, also under a new name', async () => {
  const w = await start(4);
  w.github.numbers.set('mallory', 77).set('mallory-two', 77);
  assert.equal(await draft(w, 1, 'v1', ['mallory']), 'cancelled');
  assert.equal(await draft(w, 2, 'v2', ['mallory']), 'implementing');
  assert.equal(await draft(w, 3, 'v3', ['mallory-two']), 'implementing');
  // Whoever has not ended one yet still goes first, whoever else writes there.
  assert.equal(await draft(w, 4, 'v4', ['mallory-two', 'ann']), 'cancelled');
  assert.equal(await isFree(w, 4), false, 'and the comment keeps new ones away');
  w.now += 29 * DAY;
  await w.service.maintain();
  assert.deepEqual(w.driver.exec('SELECT * FROM gave_way'), []);
});

test('an issue loses one draft like this, whoever asks for it next', async () => {
  const w = await start(1);
  w.github.now = () => w.now;
  assert.equal(await draft(w, 1, 'v1', ['one']), 'cancelled');
  w.now += 8 * DAY;
  assert.equal(await draft(w, 1, 'v2', ['two']), 'implementing');
});

test('whoever writes that they are on it can use their own assistant, and still goes after others', async () => {
  const w = await start(3);
  assert.equal(await draft(w, 1, 'Ben', ['ben']), 'implementing');
  comment(w, 2, 'ann');
  w.now += MINUTE;
  assert.equal(await draft(w, 2, 'ann', []), 'implementing');
  comment(w, 3, 'zoe');
  w.now += MINUTE;
  comment(w, 3, 'cat');
  const { work } = await w.claim(await w.person('cat'), ['implementer'], { repositories: [REPO], issue: 3 });
  assert.equal(work, null);
});
