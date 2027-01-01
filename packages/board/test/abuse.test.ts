import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { DAY, MINUTE, REPO, World } from './world.ts';

/** What somebody can try who holds a signature that was valid once, or who waits for a bad moment. */

const SECRET = 'webhook-secret-for-tests';
const deliver = (w: World, event: string, body: string) =>
  w.send<{ checked: number }>(null, 'POST', '/v1/webhooks/github', body, {
    'x-github-event': event,
    'x-github-delivery': randomUUID(),
    'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
  });
const repository = { name: REPO.name, owner: { login: REPO.owner }, default_branch: 'main' };
const blocked = (w: World) =>
  w.driver.exec('SELECT owner FROM blocked_owners ORDER BY owner').map(({ owner }) => String(owner));

test('while GitHub is away, a block by name alone is not reported as done', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const account = w.accountOf(alice)!;
  assert.equal((await w.send(alice.key, 'DELETE', '/v1/devices/me')).status, 200);
  const revoke = () =>
    w.send(w.keys.operator, 'POST', '/v1/admin', { action: 'revoke_owner', login: 'alice' });
  w.github.outage = 'rate limit';
  assert.equal((await revoke()).status, 409);
  assert.deepEqual(blocked(w), ['login:alice']);
  w.github.outage = null;
  assert.equal((await revoke()).status, 200);
  assert.deepEqual(blocked(w), [`github:${account}`, 'login:alice']);
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'alice' }), { unblocked_accounts: 2 });
  assert.deepEqual(blocked(w), []);
});

test('while GitHub is away, the name is blocked as well as the account that had it here', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const revoke = () =>
    w.send(w.keys.operator, 'POST', '/v1/admin', { action: 'revoke_owner', login: 'alice' });
  w.github.outage = 'rate limit';
  assert.equal((await revoke()).status, 409);
  assert.deepEqual(blocked(w), [`github:${w.accountOf(alice)}`, 'login:alice']);
  w.github.outage = null;
  assert.equal((await revoke()).status, 200);
});

test('a pause of all work holds for reviews, for giving back and for pull requests', async () => {
  const w = await World.create();
  await w.candidate();
  const { correct } = await w.reviewers();
  const review = await w.mustClaim(correct, ['correctness']);
  const other = await World.create();
  const done = await other.qualified();
  const pause = { action: 'kill_switch', work: false, releases: true };
  await w.admin(pause);
  await other.admin(pause);
  const { id, fence } = review.lease;
  assert.equal((await w.submitReview(correct, review)).status, 503);
  assert.equal((await w.send(correct.key, 'POST', `/v1/leases/${id}/release`, { fence })).status, 503);
  assert.equal(w.count('leases'), 1);
  assert.equal((await other.release(done.author, done.task)).status, 503);
  assert.equal(other.state(done.task), 'qualified');
});

test('nothing stays about numbers that anybody can name', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  for (const issue of [1001, 1002])
    assert.equal((await w.claim(alice, ['implementer'], { repositories: [REPO], issue })).work, null);
  assert.equal(w.count('issues'), 0);
  const add = (number: number) =>
    w.driver.exec(
      "INSERT INTO issues (repo, number, epoch, approval, abandoned, spent) VALUES ('acme/widgets', ?, 0, '', 0, 0)",
      number,
    );
  add(1003);
  w.now += 2 * DAY;
  await w.service.maintain();
  assert.equal(w.count('issues'), 0);
  add(1004);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal(w.count('issues'), 0);
});

test('the same body counts once, and only under the event that it has the form of', async () => {
  const w = await World.create({ webhook_secret: SECRET });
  await w.candidate();
  w.now += MINUTE;
  const push = JSON.stringify({ ref: 'refs/heads/feature', repository });
  for (const event of ['issues', 'pull_request', 'repository', 'public'])
    assert.deepEqual((await deliver(w, event, push)).body, { checked: 0 }, event);
  const issue = JSON.stringify({ action: 'closed', issue: { number: 1 }, repository });
  for (const event of ['pull_request', 'push', 'repository'])
    assert.deepEqual((await deliver(w, event, issue)).body, { checked: 0 }, event);
  assert.deepEqual((await deliver(w, 'issues', issue)).body, { checked: 1 });
  assert.deepEqual((await deliver(w, 'issues', issue)).body, { checked: 0 });
});

test('a renewal counts once', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  const { lease } = await w.mustClaim(alice, ['implementer']);
  for (const later of [0, 25 * MINUTE]) {
    w.now += later;
    const request = await w.sign(alice.key, 'POST', `/v1/leases/${lease.id}/renew`, { fence: lease.fence });
    assert.equal((await w.deliver(request.clone())).status, 200);
    assert.equal((await w.deliver(request)).status, 401);
  }
});
