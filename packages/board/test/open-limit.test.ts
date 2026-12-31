import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RepoEntry } from '@invitedhands/protocol';
import { DAY, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/** `submission.max_open_pull_requests`: how much may wait for the maintainer at the same time. */

const wide = (open: number, extra = ''): string =>
  policyText(extra).replace('per_week: 1', `per_week: 9, max_open_pull_requests: ${open}`);
const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const named = { repositories: [REPO] };
const entry = async (w: World): Promise<RepoEntry> =>
  (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories[0]!;
const close = (w: World, number: number, state = 'merged'): unknown =>
  Object.assign(w.github.repo(REPO).pulls.get(number)!, { state });

/** Pull request 7 of the first issue waits for the maintainer, and issues 2 to 4 for volunteers. */
async function waiting(policy: string, webhook_secret?: string): Promise<{ w: World; bob: Person }> {
  const w = await World.create({ policy, ...(webhook_secret ? { webhook_secret } : {}) });
  await w.submit(await w.qualified(), 7);
  for (const n of [2, 3, 4]) w.addIssue(n);
  return { w, bob: await w.person('bob') };
}

test('without a number in the policy, one open pull request is enough until it is decided', async () => {
  const policy = policyText().replace('per_week: 1', 'per_week: 9');
  const { w, bob } = await waiting(policy);
  for (const over of [named, { ...named, issue: 2 }]) {
    const { work, reasons } = await w.claim(bob, ['implementer'], over);
    assert.equal(work, null);
    assert.match(reasons.join(), /^This project takes nothing new for now/);
  }
  assert.equal((await entry(w)).implementations_wanted, 0);
  assert.deepEqual((await w.claim(bob, ['implementer'])).reasons, ['Nothing suitable is waiting right now.']);
  close(w, 7);
  w.now += 11 * MINUTE;
  assert.ok((await w.claim(bob, ['implementer'], named)).work, 'the next one who asks finds out');
});

test('a pull request that was closed makes room as well as one that was merged', async () => {
  const { w, bob } = await waiting(wide(1));
  close(w, 7, 'closed');
  w.now += 11 * MINUTE;
  // Nobody has to name the project.
  assert.ok((await w.claim(bob, ['implementer'])).work);
});

test('an event from GitHub makes room at once', async () => {
  const { w, bob } = await waiting(wide(1), 'webhook-secret');
  assert.equal((await w.claim(bob, ['implementer'])).work, null);
  close(w, 7);
  assert.deepEqual((await w.event(7)).body, { checked: 1 });
  assert.ok((await w.claim(bob, ['implementer'])).work);
});

test('work that runs may finish, and results wait for their turn without blocking each other', async () => {
  const w = await World.create({ policy: wide(1, 'tasks: {types: [documentation], max_active: 3}\n') });
  w.addIssue(2);
  w.addIssue(3);
  const [a, b] = [await w.candidate(1), await w.candidate(2)];
  for (const role of ['correctness', 'security', 'test_run'] as const)
    for (const n of [1, 2]) {
      const person = await w.person(`${role.replace('_', '-')}${n}`);
      await w.submitReview(person, await w.mustClaim(person, [role]));
    }
  assert.deepEqual([w.state(a.task), w.state(b.task)], ['qualified', 'qualified']);
  const bob = await w.person('bob');
  const { reasons } = await w.claim(bob, ['implementer'], named);
  assert.match(reasons.join(), /^This project takes nothing new for now/);

  assert.equal((await w.release(a.author, a.task)).status, 200);
  const second = await w.release(b.author, b.task);
  assert.equal(second.status, 409, 'the first may be opened at any moment');
  assert.match(
    message(second.body),
    /^This maintainer still has enough to look at\. The result is kept/,
    'here we ask GitHub first',
  );
  await w.submit(a, 7);
  assert.equal((await w.release(b.author, b.task)).status, 409);
  assert.equal(w.state(b.task), 'qualified');
  // Whoever wants to submit does not have to wait for the next round.
  close(w, 7);
  assert.equal((await w.release(b.author, b.task)).status, 200);
  assert.equal(w.state(a.task), 'merged');
});

test('a project that can look at more gets more', async () => {
  const { w, bob } = await waiting(wide(2));
  const { task } = await w.mustClaim(bob, ['implementer'], { ...named, issue: 2 });
  assert.equal(task.issue.number, 2);
});

test('GitHub is asked less often the longer a pull request waits', async () => {
  const { w, bob } = await waiting(wide(1));
  let asked = 0;
  const states = w.github.pullRequestStates.bind(w.github);
  w.github.pullRequestStates = (...args) => {
    asked++;
    return states(...args);
  };
  const during = async (time: number): Promise<number> => {
    asked = 0;
    for (const end = w.now + time; w.now < end; w.now += 11 * MINUTE) await w.claim(bob, ['implementer']);
    return asked;
  };
  assert.ok((await during(HOUR)) >= 4, 'often at first');
  w.now += 5 * DAY;
  await w.claim(bob, ['implementer']);
  const later = await during(DAY);
  assert.ok(later >= 2 && later <= 4, `${later} times on the sixth day`);
});

test('one request is enough for all pull requests of a project', async () => {
  const w = await World.create({ policy: wide(5, 'tasks: {types: [documentation], max_active: 3}\n') });
  w.addIssue(2);
  await w.submit(await w.qualified(1), 7);
  await w.submit(await w.qualified(2), 8);
  close(w, 7);
  close(w, 8, 'closed');
  for (const issue of [1, 2]) w.issue(issue).state = 'closed';
  const bob = await w.person('bob');
  w.now += 11 * MINUTE;
  const calls = w.github.calls;
  await w.claim(bob, ['implementer']);
  assert.equal(w.github.calls - calls, 1 + 2, 'both states; then the policy and the list of issues');
  const states = w.driver.exec('SELECT state FROM tasks ORDER BY issue').map((row) => row.state);
  assert.deepEqual(states, ['merged', 'closed']);
});
