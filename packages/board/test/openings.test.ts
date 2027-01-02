import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalJson,
  type Envelope,
  type Evidence,
  type OpeningAnswer,
  openCertificate,
  openRelease,
  type Release,
  sha256,
  type TaskStatus,
} from '@invitedhands/protocol';
import { addPart, POLICY as PLANNED, planned, start } from './planned.ts';
import { andQuality, DAY, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/** A finished change whose writer does not open the pull request. Somebody else does it after a day. */

const refusal = ({ body }: { body: Record<string, unknown> }): string | undefined =>
  (body.error as { says: string } | undefined)?.says;
const NOTHING = { sponsor: null, confirmed: [] };
const ask = async (w: World, by: Person, repositories: object[] = []): Promise<OpeningAnswer> => {
  const { status, body } = await w.send<OpeningAnswer>(by.key, 'POST', '/v1/openings', { repositories });
  assert.equal(status, 200, JSON.stringify(body));
  return body;
};
const says = async (w: World, by: Person): Promise<string[]> => {
  const { opening, reasons } = await ask(w, by);
  assert.equal(opening, null);
  return reasons.map((reason) => reason.says);
};
const allowed = async (w: World, by: Person, task: string): Promise<Release> => {
  const { status, body } = await w.release(by, task, NOTHING);
  assert.equal(status, 200, JSON.stringify(body));
  return (await openRelease(body.authorization as Envelope, w.keys.board.publicKey, w.now))!;
};
const report = (w: World, by: Person, task: string, pull_request: number) =>
  w.send<TaskStatus>(by.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request });
const notSent = (w: World, by: Person, task: string) =>
  w.send<TaskStatus>(by.key, 'POST', `/v1/tasks/${task}/not-sent`, {});
const evidenceOf = async (w: World, digest: string, by: Person | null = null) =>
  w.send<Evidence>(by?.key ?? null, 'GET', `/v1/evidence/${digest}`);
const certificateIn = async (w: World, digest: string) =>
  (await openCertificate((await evidenceOf(w, digest)).body.certificate, w.keys.board.publicKey))!;

async function aDayLater(policy = policyText()) {
  const w = await World.create({ policy, webhook_secret: 'webhook-secret' });
  const { author, task, digest, people } = await w.qualified();
  const bob = await w.person('bob');
  w.now += DAY + HOUR;
  return { w, author, task, digest, people, bob };
}

test('after a day somebody else opens it, and everybody can read who wrote it', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.qualified();
  const bob = await w.person('bob');
  w.now += DAY - HOUR;
  assert.deepEqual(await says(w, bob), ['nothing_to_open'], 'the first day belongs to its writer');
  w.now += 2 * HOUR;
  const { opening } = await ask(w, bob);
  assert.deepEqual([opening!.task.task_id, opening!.until], [task, w.now + 30 * MINUTE]);
  assert.deepEqual((await ask(w, bob)).opening, opening, 'the same answer once more');
  assert.equal((await evidenceOf(w, digest)).status, 404, 'nobody else can read it yet');
  const before = await evidenceOf(w, digest, bob);
  assert.equal(before.status, 200);
  assert.equal(refusal(await w.release(author, task)), 'somebody_opens_it');

  const release = await allowed(w, bob, task);
  assert.equal(release.submitter_login, 'bob');
  assert.match(
    release.body,
    /wrote it for the account \W*author1\W+The account \W*bob\W* opened it and did not write it\. The assistants of other volunteers checked it\. /,
  );
  const { certificate: signed, ...rest } = (await evidenceOf(w, digest)).body;
  const { certificate: _, ...same } = before.body;
  assert.deepEqual(rest, same);
  assert.equal(await sha256(canonicalJson(rest)), release.evidence_digest, 'the fingerprint stays');
  const certificate = (await openCertificate(signed, w.keys.board.publicKey))!;
  assert.equal(certificate.submitter_login, author.login);
  const account = Number(
    String(w.driver.exec("SELECT owner FROM devices WHERE login = 'bob'")[0]!.owner).replace('github:', ''),
  );
  assert.deepEqual(certificate.opened_by, { login: 'bob', account });
  assert.equal(refusal(await w.release(author, task)), 'somebody_opens_it');

  w.openPull(7, release.branch, author.login);
  assert.equal(
    (await report(w, bob, task, 7)).status,
    422,
    'it has to come from the copy of whoever opens it',
  );
  w.openPull(7, release.branch, 'bob');
  assert.equal((await report(w, bob, task, 7)).body.state, 'submitted');
  await w.service.maintain();
  assert.equal(w.count('openings'), 0, 'nobody has to know that any more');
});

test('who does not get it', async () => {
  const { w, author, people, bob } = await aDayLater();
  assert.deepEqual(await says(w, await w.stranger('newbie')), ['opening_for_known']);
  assert.deepEqual(await says(w, people.correct), ['nothing_to_open'], 'whoever reviewed it');
  assert.deepEqual(await says(w, author), ['nothing_to_open'], 'its writer needs no turn');
  assert.ok((await ask(w, bob)).opening);
  assert.deepEqual(await says(w, await w.person('carla')), ['nothing_to_open'], 'only one at a time');

  const signed = await aDayLater(policyText().replace(/mode: verified_only/, '$&, sign_off: dco'));
  assert.deepEqual(await says(signed.w, signed.bob), ['nothing_to_open'], 'nobody signs for somebody else');
});

test('whoever lets it pass does not get it again, and the writer can still do it', async () => {
  const { w, author, task, digest, bob } = await aDayLater();
  await ask(w, bob);
  await allowed(w, bob, task);
  w.now += 31 * MINUTE;
  await w.service.maintain();
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(await says(w, bob), ['nothing_to_open']);
  assert.equal(refusal(await w.release(bob, task, NOTHING)), 'nothing_allowed');
  assert.ok((await certificateIn(w, digest)).opened_by);
  const release = await allowed(w, author, task);
  assert.equal(release.submitter_login, author.login);
  assert.doesNotMatch(release.body, /did not write it/);
  assert.equal(
    (await certificateIn(w, digest)).opened_by,
    undefined,
    'the pull request of bob would not fit now',
  );
});

test('five people get a try, and whoever gives it back before a permission is none of them', async () => {
  const { w, task } = await aDayLater();
  for (let n = 0; n < 6; n++) {
    const person = await w.person(`passes${n}`);
    assert.ok((await ask(w, person)).opening, `number ${n + 1}`);
    assert.equal((await notSent(w, person, task)).status, 200);
    assert.deepEqual(await says(w, person), ['nothing_to_open'], 'nobody gets it twice');
  }
  for (let n = 0; n < 5; n++) {
    const person = await w.person(`tries${n}`);
    assert.ok((await ask(w, person)).opening, `try ${n + 1}`);
    // The first one had a permission, the second gives it back too late, and the others say nothing.
    if (n === 0) await allowed(w, person, task);
    else w.now += 31 * MINUTE;
    if (n < 2) assert.equal((await notSent(w, person, task)).status, 200);
    await w.service.maintain();
  }
  assert.deepEqual(await says(w, await w.person('sixth')), ['nothing_to_open']);
});

test('only silence passes it on: after a no of the writer nobody else gets it', async () => {
  const { w, author, task, bob } = await aDayLater();
  const carla = await w.person('carla');
  assert.equal((await notSent(w, bob, task)).status, 404, 'it is not their turn');
  await ask(w, bob);
  assert.equal((await notSent(w, bob, task)).status, 200);
  assert.equal(refusal(await w.release(bob, task, NOTHING)), 'nothing_allowed');
  assert.equal((await ask(w, carla)).opening!.task.task_id, task, 'the next one gets it at once');
  assert.equal((await notSent(w, author, task)).status, 200);
  assert.equal(refusal(await w.release(carla, task, NOTHING)), 'nothing_allowed');
  assert.deepEqual(await says(w, await w.person('dora')), ['nothing_to_open']);
  await allowed(w, author, task);
});

test('a pull request that nobody reported is found, also a closed one and whoever opened it', async () => {
  for (const [state, why, ended] of [
    ['open', 'pull_request_open', 'submitted'],
    ['closed', 'not_ready_to_send', 'closed'],
  ] as const) {
    const { w, author, task, bob } = await aDayLater();
    await ask(w, bob);
    const { branch } = await allowed(w, bob, task);
    w.now += 31 * MINUTE;
    w.openPull(6, branch, 'mallory', { state: 'closed' });
    w.openPull(7, branch, 'bob', { state });
    w.github.outage = 'GitHub is down';
    assert.ok((await w.release(author, task)).status >= 500, 'without an answer there is no permission');
    w.github.outage = null;
    assert.equal(refusal(await w.release(author, task)), why);
    assert.equal(w.state(task), ended);
    assert.equal(
      w.driver.exec('SELECT pull_request FROM tasks')[0]!.pull_request,
      7,
      'not the one of a stranger',
    );
  }
});

test('whoever closes what they opened for somebody else ends only their own turn', async () => {
  const { w, author, task, bob } = await aDayLater();
  await ask(w, bob);
  const { branch } = await allowed(w, bob, task);
  w.openPull(7, branch, 'bob');
  assert.equal((await report(w, bob, task, 7)).status, 200);
  w.now += HOUR;
  w.openPull(7, branch, 'bob', { state: 'closed', closed_by: 'bob' });
  await w.event(7);
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(await says(w, bob), ['closed_what_they_opened']);
  // Leaving and coming back does not help.
  await w.send(bob.key, 'DELETE', '/v1/devices/me');
  await w.store.cleanup();
  assert.deepEqual(await says(w, await w.person('bob')), ['closed_what_they_opened']);

  const carla = await w.person('carla');
  assert.equal((await ask(w, carla)).opening!.task.task_id, task, 'the next one has it at once');
  w.now += 31 * MINUTE;
  const { branch: again } = await allowed(w, author, task);
  w.openPull(8, again, author.login);
  assert.equal((await report(w, author, task, 8)).status, 200);
  w.openPull(8, again, author.login, { state: 'closed', closed_by: author.login });
  await w.event(8);
  assert.equal(w.state(task), 'closed', 'a no of the writer stays one');
});

test('a pull request that somebody of the project closed is its answer, also when they opened it', async () => {
  const { w, task } = await aDayLater();
  const boss = await w.person('maintainer');
  await ask(w, boss);
  const { branch } = await allowed(w, boss, task);
  w.openPull(7, branch, boss.login);
  assert.equal((await report(w, boss, task, 7)).status, 200);
  w.openPull(7, branch, boss.login, { state: 'closed', closed_by: boss.login });
  await w.event(7);
  assert.equal(w.state(task), 'closed');
});

test('a stranger gets a change only when somebody known who is not of the project looked at it', async () => {
  for (const [outside, expected] of [
    ['somebody known', true],
    ['somebody new', false],
  ] as const) {
    const w = await World.create({ policy: andQuality(policyText(), 'security_reviewers: [sam]') });
    const { task } = await w.candidate();
    const ann = expected ? await w.person('ann') : await w.stranger('ann');
    for (const [by, role] of [
      [ann, 'correctness'],
      [await w.person('sam'), 'security'],
      [await w.person('tim'), 'test_run'],
    ] as const) {
      const work = await w.mustClaim(by, [role], { repositories: [REPO] });
      assert.equal((await w.submitReview(by, work)).status, 200);
    }
    assert.equal(w.state(task), 'qualified');
    w.now += DAY + HOUR;
    const { opening } = await ask(w, await w.person('bob'));
    assert.equal(opening !== null, expected, outside);
    if (expected) continue;
    w.now += 7 * DAY;
    assert.equal((await ask(w, await w.person('acme'))).opening, null, 'it waits for its writer');
  }
});

test('whoever is blocked or leaves opens nothing, and leaves no name behind once it is sent', async () => {
  const { w, author, task, bob } = await aDayLater();
  await ask(w, bob);
  await allowed(w, bob, task);
  await w.admin({ action: 'revoke_owner', login: 'bob' });
  const release = await allowed(w, author, task);
  assert.equal(release.submitter_login, author.login);

  const other = await aDayLater();
  await ask(other.w, other.bob);
  const { branch } = await allowed(other.w, other.bob, other.task);
  other.w.openPull(7, branch, 'bob');
  assert.equal((await report(other.w, other.bob, other.task, 7)).status, 200);
  const held = await other.w.send(other.bob.key, 'GET', '/v1/devices/me');
  assert.equal((held.body.releases as object[]).length, 1);
  assert.equal((await other.w.send(other.bob.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.deepEqual(
    other.w.driver.exec('SELECT owner, device_id, envelope FROM releases').map((row) => ({ ...row })),
    [{ owner: '', device_id: '', envelope: '' }],
  );
  assert.equal(other.w.state(other.task), 'submitted', 'the pull request stays');
});

test('nobody gets a change whose time is over', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  w.now += 5 * DAY;
  await w.approve(task);
  const bob = await w.person('bob');
  w.now += 9 * DAY + MINUTE;
  assert.deepEqual(await says(w, bob), ['nothing_to_open']);
});

test('a part whose writer has left ends when whoever opened it closes it', async () => {
  const policy = PLANNED.replace('[documentation]', '[documentation], max_active: 5').replace(
    'per_week: 1',
    'per_week: 5, max_open_pull_requests: 5',
  );
  const w = await start(policy, { webhook_secret: 'webhook-secret' });
  await planned(w);
  for (const number of [21, 22]) addPart(w, number);
  const { author, task } = await w.qualified(21);
  const bob = await w.person('bob');
  w.now += DAY + HOUR;
  assert.ok((await ask(w, bob)).opening);
  const { branch } = await allowed(w, bob, task);
  w.openPull(7, branch, 'bob');
  assert.equal((await report(w, bob, task, 7)).status, 200);
  assert.equal((await w.send(author.key, 'DELETE', '/v1/devices/me')).status, 200);
  w.openPull(7, branch, 'bob', { state: 'closed', closed_by: 'bob' });
  await w.event(7);
  assert.equal(w.state(task), 'closed', 'nobody has its content any more');
});

test('the rules of a project about one person count for whoever opens it', async () => {
  const { w, task, bob } = await aDayLater();
  const own = w.store;
  await ask(w, bob, [REPO]);
  const { branch } = await allowed(w, bob, task);
  w.openPull(7, branch, 'bob');
  await report(w, bob, task, 7);
  const facts = (login: string) =>
    own.contributor(
      String(w.driver.exec('SELECT device_id FROM devices WHERE login = ?', login)[0]!.device_id),
      'acme/widgets',
    ).pull_requests.length;
  assert.deepEqual([facts('bob'), facts('author1')], [1, 0]);
});

test('whoever closed what they had opened cannot report it or another one any more', async () => {
  const { w, author, task, bob } = await aDayLater();
  await ask(w, bob);
  const { branch } = await allowed(w, bob, task);
  w.openPull(7, branch, 'bob');
  assert.equal((await report(w, bob, task, 7)).status, 200);
  w.now += HOUR;
  w.openPull(7, branch, 'bob', { state: 'closed', closed_by: 'bob' });
  await w.event(7);
  w.openPull(7, branch, 'bob');
  assert.equal(refusal(await report(w, bob, task, 7)), 'nothing_allowed');
  assert.equal(w.state(task), 'qualified');

  w.openPull(7, branch, 'bob', { state: 'closed', closed_by: 'bob' });
  w.now += HOUR;
  w.openPull(9, branch, 'bob');
  assert.equal(refusal(await report(w, bob, task, 9)), 'nothing_allowed');
  assert.equal((await allowed(w, author, task)).submitter_login, author.login, 'nor is it found');
});

test('after a no of the writer or their own, whoever had the turn cannot report', async () => {
  for (const who of ['writer', 'opener'] as const) {
    const { w, author, task, bob } = await aDayLater();
    await ask(w, bob);
    const { branch } = await allowed(w, bob, task);
    assert.equal((await notSent(w, who === 'writer' ? author : bob, task)).status, 200);
    w.now += MINUTE;
    w.openPull(7, branch, 'bob');
    assert.equal(refusal(await report(w, bob, task, 7)), 'nothing_allowed', who);
    // Made after their turn, so it does not stand in the way either.
    assert.equal((await allowed(w, author, task)).submitter_login, author.login, who);
    assert.notEqual(w.state(task), 'submitted', who);
  }
});

test('whoever opened it in time may report it late, and so may the writer', async () => {
  const { w, task, bob } = await aDayLater();
  await ask(w, bob);
  const { branch } = await allowed(w, bob, task);
  w.openPull(7, branch, 'bob');
  w.now += 31 * MINUTE;
  assert.equal((await report(w, bob, task, 7)).body.state, 'submitted');

  const other = await aDayLater();
  const release = await allowed(other.w, other.author, other.task);
  other.w.openPull(7, release.branch, other.author.login);
  assert.equal((await report(other.w, other.author, other.task, 7)).body.state, 'submitted');
});
