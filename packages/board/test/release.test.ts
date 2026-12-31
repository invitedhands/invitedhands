import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Envelope,
  generateKey,
  openRelease,
  POLICY_PATH,
  type Release,
  type TaskStatus,
} from '@invitedhands/protocol';
import { DAY, MINUTE, type Person, policyText, REPO, SPONSOR, World, weeklyPolicy } from './world.ts';

const permission = async (w: World, body: Record<string, unknown>): Promise<Release> =>
  (await openRelease(body.authorization as Envelope, w.keys.board.publicKey, w.now))!;
const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const report = (w: World, by: Person, task: string, pull_request: number) =>
  w.send<TaskStatus & Record<string, unknown>>(by.key, 'POST', `/v1/tasks/${task}/submitted`, {
    pull_request,
  });

test('with a new key of the board, the same reviews decide once more and the evidence is signed anew', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  Object.assign(w.config, { key: (await generateKey()).key });
  const first = await w.release(author, task);
  assert.equal(first.status, 409, message(first.body));
  assert.equal(w.state(task), 'qualified');
  assert.equal((await w.release(author, task)).status, 200);
  assert.deepEqual(w.errors, []);
});

test('anything that changed on GitHub between qualification and release stops the release', async () => {
  const changes: Record<string, (w: World) => void> = {
    'policy changed': (w) => {
      w.github.repo(REPO).files[POLICY_PATH] = policyText('guidelines: [README.md]\n');
    },
    'policy switched to preview': (w) => {
      w.github.repo(REPO).files[POLICY_PATH] = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
    },
    'policy disabled': (w) => {
      w.github.repo(REPO).files[POLICY_PATH] = policyText().replace('enabled: true', 'enabled: false');
    },
    'policy removed': (w) => {
      delete w.github.repo(REPO).files[POLICY_PATH];
    },
    'label removed': (w) => {
      w.issue(1).labels = ['documentation'];
    },
    'issue edited by its author': (w) => {
      Object.assign(w.issue(1), {
        body: `${w.issue(1).body}\nAlso add a link.`,
        edited_at: w.now,
        edited_by: 'reporter',
      });
    },
    'issue edited by the approver': (w) => {
      Object.assign(w.issue(1), { title: 'Something else', edited_at: w.now, edited_by: 'maintainer' });
    },
    'issue closed': (w) => {
      w.issue(1).state = 'closed';
    },
    'issue deleted': (w) => {
      w.github.repo(REPO).issues.delete(1);
    },
    'issue assigned': (w) => {
      w.issue(1).assignees = ['maintainer'];
    },
    'competing pull request': (w) => {
      w.issue(1).competing_pull_requests = [{ number: 5, author: 'someone', head: 'fix' }];
    },
    'touched file changed': (w) => {
      w.github.repo(REPO).files['docs/guide.md'] = 'one\n2\nthree\n';
    },
    'touched file deleted': (w) => {
      delete w.github.repo(REPO).files['docs/guide.md'];
    },
    'repository made private': (w) => {
      w.github.repos.clear();
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const w = await World.create();
    const { author, task, digest } = await w.qualified();
    w.now += MINUTE;
    change(w);
    const answer = await w.release(author, task);
    assert.equal(answer.status, 409, name);
    assert.equal(w.state(task), 'cancelled', name);
    assert.equal(w.count('releases'), 0, name);
    assert.equal((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).status, 410, name);
  }
});

test('an unrelated change on GitHub does not stop a release', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const repo = w.github.repo(REPO);
  repo.head = 'd'.repeat(40);
  repo.files['README.md'] = 'changed\n';
  assert.equal((await w.release(author, task)).status, 200);
});

test('when GitHub cannot be read, nothing is released and nothing is lost', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  w.github.outage = 'down';
  assert.equal((await w.release(author, task)).status, 502);
  assert.equal(w.state(task), 'qualified');
  w.github.outage = null;
  assert.equal((await w.release(author, task)).status, 200);
});

test('only the device that made the change can ask, and only with a personal statement', async () => {
  const w = await World.create();
  const { author, task, people } = await w.qualified();
  const second = await w.person(author.login);
  for (const person of [people.correct, second]) assert.equal((await w.release(person, task)).status, 404);
  const incomplete = { sponsor: { ...SPONSOR.sponsor, read_diff: false } };
  for (const body of [{}, incomplete, { sponsor: true }]) {
    const answer = await w.release(author, task, body);
    assert.equal(answer.status, 400);
    assert.match(message(answer.body), /A person has to confirm/);
  }
  assert.equal((await w.send(author.key, 'POST', `/v1/tasks/${task}/release`)).status, 400);
  const asked = w.now;
  assert.equal((await w.release(author, task)).status, 200);
  assert.equal(w.driver.exec('SELECT issued_at FROM releases')[0]!.issued_at, asked);
});

test('without a person the pull request says so, and a project that needs one gets nothing', async () => {
  const alone = { sponsor: null };
  // Nobody can check it when a program says that a person has read the change, so it counts only where it was asked for.
  for (const body of [alone, SPONSOR]) {
    const w = await World.create();
    const { author, task } = await w.qualified();
    const answer = await w.release(author, task, body);
    assert.equal(answer.status, 200);
    const release = await permission(w, answer.body);
    assert.equal(release.sponsor, null);
    assert.match(release.body, /^\*\*AI did every step of this\.\*\* .*We asked no person to read it/);
    assert.doesNotMatch(release.body, /I have read/);
  }

  const signed = await World.create({
    policy: policyText().replace(/mode: verified_only/, '$&, sign_off: dco'),
  });
  const other = await signed.qualified();
  const refused = await signed.release(other.author, other.task, alone);
  assert.equal(refused.status, 422);
  assert.match(message(refused.body), /wants a person/);
  const answer = await signed.release(other.author, other.task);
  assert.equal(answer.status, 200);
  const release = await permission(signed, answer.body);
  assert.deepEqual(release.sponsor, SPONSOR.sponsor);
  assert.match(release.body, /^\*\*AI wrote this change\.\*\* .*I have read it, can explain it/);
});

test('work that is not qualified cannot be released', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  assert.equal((await w.release(author, task)).status, 409);
  assert.equal(w.state(task), 'independent_review');
});

test('preview repositories and simulated boards refuse with a reason', async () => {
  const preview = await World.create({
    policy: 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n',
  });
  const a = await preview.qualified();
  const refused = await preview.release(a.author, a.task);
  assert.equal(refused.status, 403);
  assert.match(message(refused.body), /only wants previews/);
  assert.equal(preview.state(a.task), 'qualified');

  const simulated = await World.create({ simulated: true });
  const b = await simulated.qualified();
  assert.equal((await simulated.status(b.author, b.task)).simulated, true);
  const answer = await simulated.release(b.author, b.task);
  assert.equal(answer.status, 403);
  assert.match(message(answer.body), /^This is a simulation/);
});

test('one simulated statement makes a result unreleasable, and it gets no certificate', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']), { mode: 'simulated' });
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'qualified');
  const answer = await w.release(author, task);
  assert.equal(answer.status, 403);
  assert.match(message(answer.body), /^This is a simulation/);
  assert.equal((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).status, 404);
});

test('stored evidence is verified again at release', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const [row] = w.driver.exec(`SELECT lease_id, envelope FROM attestations WHERE role = 'security'`);
  const envelope = JSON.parse(String(row!.envelope));
  envelope.signatures[0].sig = `${'A'.repeat(86)}==`;
  w.driver.exec(
    'UPDATE attestations SET envelope = ? WHERE lease_id = ?',
    JSON.stringify(envelope),
    String(row!.lease_id),
  );
  assert.equal((await w.release(author, task)).status, 409);
  assert.equal(w.count('releases'), 0);
});

test('a standard setup that was withdrawn no longer supports a release', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  (w.config.approved_recipes as string[]).length = 0;
  assert.equal((await w.release(author, task)).status, 409);
  assert.equal(w.state(task), 'cancelled');
});

test('a permission lasts ten minutes, repeats unchanged while valid, and lapses back to qualified', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const [first, twin] = await Promise.all([w.release(author, task), w.release(author, task)]);
  assert.deepEqual(first!.body, twin!.body, 'two requests at once get one permission');
  w.now += 9 * MINUTE;
  assert.deepEqual((await w.release(author, task)).body, first!.body);
  w.now += MINUTE;
  assert.equal((await w.status(author, task)).state, 'qualified');
  const renewed = await permission(w, (await w.release(author, task)).body);
  assert.notEqual(renewed.authorization_id, (await permissionId(first!.body)) as string);
  assert.equal(w.count('releases'), 1);
});

const permissionId = async (body: Record<string, unknown>): Promise<string> =>
  JSON.parse(atob((body.authorization as Envelope).payload)).authorization_id;

test('the weekly number of pull requests holds even when two results ask at the same moment', async () => {
  const w = await World.create({ policy: weeklyPolicy('tasks: {types: [documentation], max_active: 2}\n') });
  w.addIssue(2);
  // Both start before either is finished, which the weekly limit allows.
  const [a, b] = [await w.candidate(1), await w.candidate(2)];
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    // Two accounts per role: the first gets one of the candidates at random, the second gets the other.
    for (const n of [1, 2]) {
      const person = await w.person(`${role.replace('_', '-')}${n}`);
      await w.submitReview(person, await w.mustClaim(person, [role]));
    }
  }
  assert.deepEqual([w.state(a.task), w.state(b.task)], ['qualified', 'qualified']);
  const answers = await Promise.all([w.release(a.author, a.task), w.release(b.author, b.task)]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  const winner = answers[0]!.status === 200 ? a : b;
  const loser = winner === a ? b : a;
  assert.equal(w.state(loser.task), 'qualified', 'the other result is kept');

  // The winner opens the pull request but its report never arrives. It still counts.
  const answer = answers.find((item) => item.status === 200)!;
  const { branch } = await permission(w, answer.body);
  w.openPull(9, branch, winner.author.login);
  const issue = w.issue(winner === a ? 1 : 2);
  issue.competing_pull_requests = [{ number: 9, author: winner.author.login, head: branch }];
  w.now += 11 * MINUTE;
  assert.equal((await w.release(loser.author, loser.task)).status, 409);
  assert.equal(w.state(winner.task), 'submitted');
  w.now += 7 * DAY;
  assert.equal((await w.release(loser.author, loser.task)).status, 200);
});

test('the kill switch for releases wins over everything, including a valid permission', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  await w.release(author, task);
  await w.admin({ action: 'kill_switch', work: true, releases: false });
  const answer = await w.release(author, task);
  assert.equal(answer.status, 503);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  assert.equal((await w.release(author, task)).status, 200);
});

test('a reported pull request must be the authorised one', async () => {
  const w = await World.create();
  const { author, task, people } = await w.qualified();
  assert.equal((await report(w, author, task, 7)).status, 409, 'nothing was authorised yet');
  const { branch } = await permission(w, (await w.release(author, task)).body);
  assert.equal((await report(w, author, task, 7)).status, 422, 'it does not exist');
  const wrong: Record<string, unknown>[] = [
    { state: 'closed' },
    { base_ref: 'develop' },
    { head_ref: 'other' },
    { head_owner: 'mallory' },
    { head_owner: null },
  ];
  for (const over of wrong) {
    w.openPull(7, branch, author.login, over);
    assert.equal((await report(w, author, task, 7)).status, 422, JSON.stringify(over));
  }
  w.openPull(7, branch, author.login);
  assert.equal((await report(w, people.correct, task, 7)).status, 404);
  assert.equal((await report(w, author, task, 7)).body.state, 'submitted');
  assert.equal((await report(w, author, task, 7)).status, 200, 'reporting twice is fine');
  assert.equal((await report(w, author, task, 8)).status, 409);
  assert.equal((await w.release(author, task)).status, 409);
  const noted = `SELECT 1 FROM audit WHERE device_id = ? AND event = 'pull_request_confirmed'`;
  assert.equal(w.driver.exec(noted, author.key.deviceId).length, 1);
});

test('a report that arrives after the permission ran out is still recorded', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const { branch } = await permission(w, (await w.release(author, task)).body);
  w.openPull(7, branch, author.login);
  w.now += 11 * MINUTE;
  await w.service.maintain();
  assert.equal(w.state(task), 'qualified');
  assert.equal((await report(w, author, task, 7)).body.state, 'submitted');
});

test('whoever opened the pull request and never said so gets no second permission', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const { branch } = await permission(w, (await w.release(author, task)).body);
  w.openPull(7, branch, author.login);
  w.issue(1).competing_pull_requests = [{ number: 7, head: branch }] as never;
  w.now += 11 * MINUTE;
  const again = await w.release(author, task);
  assert.equal(again.status, 409);
  assert.match(message(again.body), /7/);
  assert.equal(w.state(task), 'submitted', 'and it is known from now on');
});

test('a pull request that was allowed is known here, also when the time of the work ends meanwhile', async () => {
  for (const reported of [true, false]) {
    const w = await World.create();
    const { author, task } = await w.candidate();
    w.now += 5 * DAY;
    await w.approve(task);
    w.now += 9 * DAY - 5 * MINUTE;
    const { branch } = await permission(w, (await w.release(author, task)).body);
    w.openPull(7, branch, author.login);
    w.issue(1).competing_pull_requests = [{ number: 7, head: branch }] as never;
    w.now += reported ? 6 * MINUTE : DAY / 2;
    if (reported) await report(w, author, task, 7);
    else await w.service.maintain();
    assert.equal(w.state(task), 'submitted', reported ? 'reported in time' : 'found by the board');
  }
});

test('after the time of the work there is no new permission, and it ends a day after the last one', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  w.now += 14 * DAY - 5 * MINUTE;
  await permission(w, (await w.release(author, task)).body);
  w.now += 11 * MINUTE;
  await w.service.maintain();
  const again = await w.release(author, task);
  assert.equal(again.status, 409);
  assert.match(message(again.body), /cannot be sent now/);
  assert.equal(w.state(task), 'qualified');
  w.now += DAY;
  await w.service.maintain();
  assert.equal(w.state(task), 'expired');
  w.now += 89 * DAY;
  await w.service.maintain();
  assert.equal(w.count('evidence'), 1, 'a pull request that we never heard of can name it');
  w.now += 2 * DAY;
  await w.service.maintain();
  assert.equal(w.count('evidence'), 0);
});

test('merging and closing are noticed, and the issue is not offered again', async () => {
  for (const [state, expected] of [
    ['merged', 'merged'],
    ['closed', 'closed'],
  ]) {
    const w = await World.create();
    const { author, task, people } = await w.qualified();
    const { branch } = await permission(w, (await w.release(author, task)).body);
    w.openPull(7, branch, author.login);
    await report(w, author, task, 7);
    w.openPull(7, branch, author.login, { state });
    w.now += 11 * MINUTE;
    assert.equal((await w.status(author, task)).state, expected);
    w.now += 8 * DAY;
    const next = await w.claim(people.correct, ['implementer'], { repositories: [REPO], issue: 1 });
    assert.equal(next.work, null);
    assert.match(next.reasons.join(), /approve it again/);
  }
});
