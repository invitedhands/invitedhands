import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { type Envelope, EvidenceSchema, generateKey, openRelease } from '@invitedhands/protocol';
import { DAY, decideAgain, MINUTE, type Person, REPO, World } from './world.ts';

const SECRET = 'webhook-secret-for-tests';
const payload = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    action: 'closed',
    repository: { name: 'widgets', owner: { login: 'acme' }, default_branch: 'main' },
    issue: { number: 1 },
    ...over,
  });
const deliver = (w: World, body: string, over: Record<string, string> = {}) =>
  w.send(null, 'POST', '/v1/webhooks/github', body, {
    'x-github-event': 'issues',
    'x-github-delivery': '11111111-2222-3333-4444-555555555555',
    'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
    ...over,
  });

test('the operator route accepts only the operator key; there is no shared secret', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const stranger = (await generateKey()).key;
  const body = { action: 'metrics' };
  for (const key of [alice.key, stranger, w.keys.board])
    assert.equal((await w.send(key, 'POST', '/v1/admin', body)).status, 403);
  assert.equal((await w.send(null, 'POST', '/v1/admin', body)).status, 403);
  assert.equal((await w.send(w.keys.operator, 'POST', '/v1/claims', { roles: ['security'] })).status, 401);
  assert.equal((await w.send(w.keys.operator, 'POST', '/v1/admin', { action: 'drop' })).status, 400);
});

test('operator requests cannot be replayed', async () => {
  const w = await World.create();
  const request = await w.sign(w.keys.operator, 'POST', '/v1/admin', {
    action: 'unblock_owner',
    login: 'alice',
  });
  assert.equal((await w.deliver(request.clone())).status, 200);
  assert.equal((await w.deliver(request)).status, 401);
});

test('metrics are totals without names', async () => {
  const w = await World.create();
  await w.candidate();
  const written = w.written();
  const { metrics } = (await w.admin({ action: 'metrics' })) as { metrics: Record<string, number> };
  assert.equal(metrics.devices, 1);
  assert.equal(metrics.tasks_independent_review, 1);
  assert.ok(Object.values(metrics).every((value) => typeof value === 'number'));
  assert.equal(w.written(), written);
});

test('the kill switch for work stops claims, renewals and registrations', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  await w.register(alice!);
  const work = await w.mustClaim(alice!, ['implementer']);
  await w.admin({ action: 'kill_switch', work: false, releases: true });
  const { fence, id } = work.lease;
  assert.equal((await w.send(bob!.key, 'POST', '/v1/claims', { roles: ['security'] })).status, 503);
  assert.equal((await w.send(alice!.key, 'POST', `/v1/leases/${id}/renew`, { fence })).status, 503);
  assert.equal((await w.send(bob!.key, 'POST', '/v1/repositories', REPO)).status, 503);
  assert.equal((await w.send(null, 'GET', '/v1/info')).body.accepting_work, false);
  assert.equal((await w.submitCandidate(alice!, work)).status, 200, 'finished work is not thrown away');
});

test('blocking a repository cancels its work and keeps it out', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { correct } = await w.reviewers();
  const review = await w.mustClaim(correct, ['correctness']);
  assert.deepEqual(await w.admin({ action: 'block_repository', repository: REPO, blocked: true }), {
    cancelled_tasks: 1,
  });
  assert.equal(w.state(task), 'cancelled');
  assert.equal((await w.submitReview(correct, review)).status, 410);
  assert.equal((await w.send(author.key, 'POST', '/v1/repositories', REPO)).status, 403);
  assert.deepEqual((await w.send(null, 'GET', '/v1/repositories')).body, { repositories: [] });
  await w.admin({ action: 'block_repository', repository: REPO, blocked: false });
  await w.register(author);
});

test('revoking a reviewer during review reopens the seat', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  const running = await w.mustClaim(secure, ['security']);
  assert.deepEqual(await w.admin({ action: 'revoke_owner', login: correct.login }), { revoked_devices: 1 });
  await w.admin({ action: 'revoke_device', device_id: secure.key.deviceId });
  assert.equal((await w.submitReview(secure, running)).status, 403);
  assert.equal(w.state(task), 'independent_review');
  assert.equal(w.count('leases'), 0);
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'independent_review', 'the revoked statement no longer counts');
  const [next, last] = await w.people('next', 'last');
  await w.submitReview(next!, await w.mustClaim(next!, ['correctness']));
  await w.submitReview(last!, await w.mustClaim(last!, ['security']));
  assert.equal(w.state(task), 'qualified');
});

test('an objection outlives the person who made it: one more review of that kind is needed', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  // GitHub is away, so the objection is stored but not acted on before its author is revoked.
  const review = await w.mustClaim(secure, ['security']);
  w.github.outage = 'down';
  await w.submitReview(secure, review, { verdict: 'fail' });
  w.github.outage = null;
  await w.admin({ action: 'revoke_owner', login: secure.login });
  assert.equal((await w.status(author, task)).state, 'independent_review');

  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  const [second, third] = await w.people('second', 'third');
  await w.submitReview(second!, await w.mustClaim(second!, ['security']));
  assert.equal(w.state(task), 'independent_review', 'one security review does not outweigh the objection');
  await w.submitReview(third!, await w.mustClaim(third!, ['security']));
  assert.equal(w.state(task), 'qualified');
  const checks = (await w.status(author, task)).checks;
  assert.equal(
    checks.find((check) => check.id === 'security_review')?.detail,
    '2 of 2 passed; 1 more than usual, because somebody who objected has left or was blocked',
  );

  const { body } = await w.send(author.key, 'GET', `/v1/evidence/${digest}`);
  const bundle = EvidenceSchema.parse(body);
  assert.equal(bundle.attestations.length, 5, 'the statement of the revoked reviewer is not published');
  assert.match(
    bundle.freshness.find((check) => check.id === 'withdrawn_objections')!.detail,
    /^One objection was set aside/,
  );
  const again = await decideAgain(body);
  assert.equal(again.decision, 'qualified');
  assert.deepEqual(again.checks, bundle.gate.checks, 'the bundle agrees with itself');
});

test('an objection whose author is gone is mentioned to the maintainer, and leaving ends nothing for others', async () => {
  for (const [blocked, leaves] of [
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    const w = await World.create();
    const { author, task, digest } = await w.candidate();
    const [maya, dan] = (await w.people('maya', 'dan')) as [Person, Person];
    const work = await w.mustClaim(maya, ['security']);
    w.github.outage = 'down';
    await w.submitReview(maya, work, { verdict: 'fail' });
    // A block wants the number of the account, so GitHub is back for that.
    if (blocked) w.github.outage = null;
    if (blocked) await w.admin({ action: 'revoke_owner', login: 'maya' });
    else await w.send(maya.key, 'DELETE', '/v1/devices/me');
    w.github.outage = null;
    const { correct, secure, tester } = await w.reviewers();
    await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
    await w.submitReview(secure, await w.mustClaim(secure, ['security']));
    await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
    await w.submitReview(dan, await w.mustClaim(dan, ['security']));
    assert.equal(w.state(task), 'qualified');
    if (blocked && leaves) {
      assert.equal((await w.send(maya.key, 'DELETE', '/v1/devices/me')).status, 200);
      assert.equal(w.state(task), 'qualified', 'nothing in it counted on them any more');
    }

    const why = leaves && !blocked ? 'left' : 'was blocked';
    const note = `One objection was set aside, because its author ${why}. One more review of the same kind was made.`;
    const answer = await w.release<{ body: string; authorization: Envelope }>(author, task);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const { body } = (await openRelease(answer.body.authorization, w.keys.board.publicKey, w.now))!;
    assert.match(body, /One objection was set aside/);
    const evidence = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
    assert.ok(evidence.freshness.some(({ status, detail }) => status === 'note' && detail === note));
    w.openPull(90, JSON.parse(atob(answer.body.authorization.payload)).branch, author.login);
    await w.send(author.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request: 90 });
    const list = await w.send<{ results: { notes: string[] }[] }>(
      null,
      'GET',
      '/v1/repos/acme/widgets/results',
    );
    assert.deepEqual(list.body.results[0]!.notes, [note]);
  }
});

test('revoking a reviewer after qualification stops the release and turns the code invalid', async () => {
  const w = await World.create();
  const { author, task, digest, people } = await w.qualified();
  assert.equal((await w.release(author, task)).status, 200);
  assert.equal((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).status, 200);
  await w.admin({ action: 'revoke_owner', login: people.secure.login });
  assert.equal(w.state(task), 'cancelled');
  assert.equal((await w.release(author, task)).status, 409);
  const gone = await w.send<{ error: { code: string; message: string } }>(
    author.key,
    'GET',
    `/v1/evidence/${digest}`,
  );
  assert.equal(gone.status, 410);
  assert.match(gone.body.error.message, /revoked a participant/);
  assert.equal(gone.headers.get('access-control-allow-origin'), '*');
  assert.equal(gone.headers.get('cache-control'), 'no-store');
  // Nobody is at fault for the issue itself, so it can be worked on again, once the limit for a week allows it.
  w.now += 7 * DAY;
  const fresh = await w.person('fresh');
  assert.ok((await w.claim(fresh, ['implementer'], { repositories: [REPO], issue: 1 })).work);
});

test('an operator can undo a block: the account comes back with a new device', async () => {
  const w = await World.create();
  const [mallory, bob] = await w.people('mallory', 'bob');
  const enrol = async (login: string) => {
    const { key } = await generateKey();
    return (await w.send(key, 'POST', '/v1/devices', await w.enrolment(login, key))).status;
  };
  const claim = (person: typeof mallory) =>
    w.send(person!.key, 'POST', '/v1/claims', { roles: ['security'] });
  await w.admin({ action: 'revoke_owner', login: 'Mallory' });
  await w.admin({ action: 'revoke_owner', login: 'bob' });
  assert.equal(await enrol('mallory'), 403);
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'nobody' }), { unblocked_accounts: 0 });
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'MALLORY' }), { unblocked_accounts: 1 });
  assert.equal(await enrol('mallory'), 200);
  assert.equal((await claim(mallory)).status, 403, 'the old device stays revoked');
  assert.equal(await enrol('bob'), 403, 'only the named account is unblocked');
  // The login is all that is left once a blocked person has deleted their data.
  assert.equal((await w.send(bob!.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal(await enrol('bob'), 403);
  assert.deepEqual(await w.admin({ action: 'unblock_owner', login: 'bob' }), { unblocked_accounts: 1 });
  assert.equal(await enrol('bob'), 200);
});

test('revocation also turns the code of an open pull request invalid', async () => {
  for (const who of ['author', 'reviewer', 'author leaves'] as const) {
    const w = await World.create();
    const { author, task, digest, people } = await w.qualified();
    const { authorization } = (await w.release<{ authorization: { payload: string } }>(author, task)).body;
    const { branch } = JSON.parse(atob(authorization.payload));
    w.openPull(7, branch, author.login);
    await w.send(author.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request: 7 });
    assert.equal((await w.send(null, 'GET', `/v1/evidence/${digest}`)).status, 200);
    if (who === 'author leaves') await w.send(author.key, 'DELETE', '/v1/devices/me');
    else await w.admin({ action: 'revoke_owner', login: (who === 'author' ? author : people.correct).login });
    assert.equal((await w.send(null, 'GET', `/v1/evidence/${digest}`)).status, 410, who);
    assert.equal(w.state(task), 'submitted', 'the pull request itself is still tracked');
  }
});

test('blocking the only writer ends the work and frees the issue, and the account cannot come back', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  await w.register(await w.person('founder'));
  await w.admin({ action: 'revoke_owner', login: author.login });
  assert.equal(w.state(task), 'cancelled');
  const next = await w.mustClaim(await w.person('next'), ['implementer'], { repositories: [REPO], issue: 1 });
  assert.notEqual(next.task_id, task);
  assert.equal(next.candidate, null, 'nothing of the old one is kept');
  const { key } = await generateKey();
  assert.equal((await w.send(key, 'POST', '/v1/devices', await w.enrolment(author.login, key))).status, 403);
});

test('a result that lost one of its people says who took part no longer, and why', async () => {
  for (const [who, leaves, expected] of [
    ['author', false, 'the operator blocked the computer that wrote this change'],
    ['reviewer', false, 'the operator blocked a reviewer after this change qualified'],
    ['reviewer', true, 'a reviewer deleted their data after this change qualified'],
  ] as const) {
    const w = await World.create();
    const { author, task, people } = await w.qualified();
    // From now on a pull request can be on its way, so there is no second try.
    if (who === 'reviewer') assert.equal((await w.release(author, task)).status, 200);
    const person = who === 'author' ? author : people.secure;
    if (leaves) await w.send(person.key, 'DELETE', '/v1/devices/me');
    else await w.admin({ action: 'revoke_owner', login: person.login });
    const [row] = w.driver.exec('SELECT checks FROM documents WHERE task_id = ?', task);
    assert.deepEqual(
      JSON.parse(String(row!.checks)).map((check: { detail: string }) => check.detail),
      [expected],
    );
  }
});

test('a finished change that loses a reviewer gets another one, and the work of its author is not lost', async () => {
  for (const leaves of [false, true]) {
    const w = await World.create();
    const { author, task, digest, people } = await w.qualified();
    const lost = people.secure;
    if (leaves) await w.send(lost.key, 'DELETE', '/v1/devices/me');
    else await w.admin({ action: 'revoke_owner', login: lost.login });
    assert.equal(w.state(task), 'independent_review');
    assert.equal((await w.release(author, task)).status, 409);
    const path = `/v1/evidence/${digest}`;
    assert.equal((await w.send(author.key, 'GET', path)).status, 410, 'the old evidence does not count');

    // Only the lost review is made again, and by nobody who took part already.
    for (const known of [author, people.correct, people.tester])
      assert.equal((await w.claim(known, ['security'])).work, null);
    const [next] = await w.people('next');
    const work = await w.mustClaim(next!, ['correctness', 'security', 'test_run']);
    assert.deepEqual([work.task_id, work.lease.role], [task, 'security']);
    assert.equal((await w.submitReview(next!, work)).status, 200);
    assert.equal(w.state(task), 'qualified');
    await w.submit({ author, task }, 7);
    const { status, body } = await w.send(null, 'GET', path);
    assert.equal(status, 200);
    assert.ok(!JSON.stringify(body).includes(lost.login));
  }
});

test('webhooks need the secret, a valid signature and are off by default', async () => {
  const off = await World.create();
  assert.equal((await deliver(off, payload())).status, 404);
  const w = await World.create({ webhook_secret: SECRET });
  const { task } = await w.candidate();
  w.issue(1).state = 'closed';
  const unsigned = await w.handle(
    await w.sign(null, 'POST', '/v1/webhooks/github', payload(), { 'x-github-event': 'issues' }),
  );
  assert.equal(unsigned.status, 401);
  for (const id of ['', 'short', 'x'.repeat(81), 'with a space in it'])
    assert.equal((await deliver(w, payload(), { 'x-github-delivery': id })).status, 401, id);
  for (const signature of ['', 'sha256=', `sha256=${'0'.repeat(64)}`, `sha1=${'0'.repeat(40)}`])
    assert.equal((await deliver(w, payload(), { 'x-hub-signature-256': signature })).status, 401);
  const forged = await deliver(w, payload(), {
    'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET)
      .update(payload({ action: 'x' }))
      .digest('hex')}`,
  });
  assert.equal(forged.status, 401);
  assert.equal(w.state(task), 'independent_review');
  assert.equal((await deliver(w, payload())).status, 200);
  assert.equal(w.state(task), 'cancelled');
});

test('a webhook only says where to look: a false or repeated event changes nothing', async () => {
  const w = await World.create({ webhook_secret: SECRET });
  const { task } = await w.candidate();
  w.now += MINUTE;
  assert.deepEqual((await deliver(w, payload())).body, { checked: 1 });
  assert.equal(w.state(task), 'independent_review', 'GitHub says the issue is open');
  const [calls, written] = [w.github.calls, w.written()];
  assert.deepEqual((await deliver(w, payload())).body, { checked: 0 });
  assert.deepEqual([w.github.calls, w.written()], [calls, written]);
  for (const [n, [event, body]] of (
    [
      ['star', payload()],
      ['issues', 'not json'],
      ['issues', '{}'],
      ['issues', payload({ issue: { number: 'one' } })],
      ['issues', payload({ repository: { name: '../x', owner: { login: 'acme' } } })],
      ['issues', payload({ repository: { name: 'other', owner: { login: 'acme' } } })],
      ['push', payload({ ref: 'refs/heads/feature', issue: undefined })],
    ] as const
  ).entries()) {
    const answer = await deliver(w, body, {
      'x-github-event': event,
      'x-github-delivery': `delivery-${n}`,
    });
    assert.deepEqual([answer.status, answer.body.checked], [200, 0], event);
  }
  assert.equal(w.written(), written);
});

test('a webhook never grants anything', async () => {
  const w = await World.create({ webhook_secret: SECRET });
  const { author, task } = await w.qualified();
  await deliver(w, payload({ action: 'labeled' }));
  assert.equal(w.state(task), 'qualified');
  const other = w.addIssue(2);
  await deliver(w, payload({ action: 'labeled', issue: { number: other.number } }), {
    'x-github-delivery': 'another-delivery',
  });
  assert.equal(w.count('tasks'), 1);
  assert.equal((await w.status(author, task)).state, 'qualified');
});

test('the operator sees that both timers run, and one that was cut off looks like none', async () => {
  const w = await World.create();
  const minutes = async (): Promise<(number | undefined)[]> => {
    const { metrics } = (await w.admin({ action: 'metrics' })) as { metrics: Record<string, number> };
    return [metrics.minutes_since_upkeep, metrics.minutes_since_look_around];
  };
  assert.deepEqual(await minutes(), [undefined, undefined]);
  await w.service.maintain();
  w.now += 5 * MINUTE;
  await w.service.lookAround();
  w.now += 2 * MINUTE;
  assert.deepEqual(await minutes(), [7, 2]);
});

test('a board whose key for GitHub is wrong does not look well to the operator', async () => {
  const w = await World.create({ find_projects: true });
  w.github.outage = 'Bad credentials';
  const noted = async (): Promise<number | undefined> => {
    await w.service.lookAround();
    const { metrics } = (await w.admin({ action: 'metrics' })) as { metrics: Record<string, number> };
    return metrics.minutes_since_look_around;
  };
  assert.equal(await noted(), undefined);
  w.github.outage = null;
  assert.equal(await noted(), 0);
});
