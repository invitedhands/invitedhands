import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAIM_WORDS, type Role, type Work } from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import { HOUR, MINUTE, type Person, policyText, REPO, World, weeklyPolicy } from './world.ts';

/**
 * Asking GitHub takes seconds, and meanwhile everybody else goes on. Every scene here changes something after GitHub has
 * answered and before the board writes, so what it wanted to write is out of date.
 */

const MANY = policyText().replace('[documentation]}', '[documentation], max_active: 2}');
const write = (w: World, by: Person, over: Record<string, unknown> = {}) =>
  w.claim(by, ['implementer'], { repositories: [REPO], ...over });
const giveBack = async (w: World, by: Person, { lease }: Work): Promise<void> => {
  const { status } = await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  assert.equal(status, 200);
};
/** Another computer of the same person. */
const second = (w: World, { login }: Person): Promise<Person> => w.person(login);
/** What the first of two got, when `other` did something while the first one waited for GitHub. */
async function overtaken(
  policy: string,
  other: (w: World, people: { alice: Person; bob: Person; carol: Person }) => Promise<unknown>,
  before: (w: World, people: { alice: Person; bob: Person; carol: Person }) => unknown = () => {},
) {
  const w = await World.create({ policy });
  const [alice, bob, carol] = (await w.people('alice', 'bob', 'carol')) as [Person, Person, Person];
  await w.register(alice);
  await before(w, { alice, bob, carol });
  let was = 0;
  w.meanwhile(async () => {
    await other(w, { alice, bob, carol });
    was = w.count('leases');
  });
  const answer = await write(w, alice, { issue: 1 });
  assert.deepEqual([answer.work, w.count('leases') - was, w.errors], [null, 0, []]);
  return { w, alice, bob, carol, said: answer.reasons.join(' ') };
}

// ---------------------------------------------------------------- new work

test('a project that the operator blocks while its issue is being read hands out nothing', async () => {
  const { w, said } = await overtaken(policyText(), (w) =>
    w.admin({ action: 'block_repository', repository: REPO, blocked: true }),
  );
  assert.match(said, /project/i);
  assert.equal(w.count('tasks'), 0);
});

test('one more job began elsewhere: no third one for a person, and none above the limit of the project', async () => {
  const full = await overtaken(
    policyText(),
    async (w, { bob }) => assert.ok((await write(w, bob, { issue: 2 })).work),
    (w) => w.addIssue(2),
  );
  assert.equal(full.w.count('tasks'), 1);
  assert.match(full.said, /as many|enough|full/i);

  const busy = await overtaken(
    MANY,
    async (w, { alice }) => {
      for (const issue of [2, 3]) assert.ok((await write(w, await second(w, alice), { issue })).work);
    },
    (w) => [2, 3].map((number) => w.addIssue(number)),
  );
  assert.equal(busy.w.count('tasks'), LIMITS.leasesPerOwner);
  assert.match(busy.said, /account/i);
});

test('when reading took so long that others may try, whoever was slower does not get the same issue again', async () => {
  const late = async (w: World, by: Person): Promise<Work> => {
    w.now += LIMITS.pullAgainMs + 1;
    return w.mustClaim(by, ['implementer'], { repositories: [REPO], issue: 1 });
  };
  const taken = await overtaken(policyText(), async (w, { bob }) => late(w, bob));
  assert.deepEqual([taken.w.count('tasks'), taken.w.count('leases')], [1, 1]);
  assert.match(taken.said, /already working on this issue/);

  const spent = await overtaken(policyText(), async (w, { bob, carol }) => {
    await giveBack(w, bob, await late(w, bob));
    await giveBack(w, carol, await late(w, carol));
  });
  assert.equal(spent.w.driver.exec('SELECT spent FROM issues')[0]!.spent, 1);
  assert.equal(spent.w.count('leases'), 0);

  const anew = await overtaken(policyText(), async (w, { bob }) => {
    w.reapprove(1);
    await giveBack(w, bob, await late(w, bob));
  });
  assert.match(anew.said, /changed/i);
  assert.ok((await write(anew.w, anew.carol, { issue: 1 })).work, 'under the new approval it goes on');

  const twice = await overtaken(policyText(), async (w, { alice }) => {
    const other = await second(w, alice);
    await giveBack(w, other, await late(w, other));
  });
  assert.match(twice.said, /already tried this issue/);
  assert.ok((await write(twice.w, twice.carol, { issue: 1 })).work, 'somebody else may try');
});

test('a computer that is disconnected, and work that is switched off, while GitHub is asked', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  await w.register(alice!);
  w.meanwhile(() => w.admin({ action: 'revoke_owner', login: 'alice' }));
  const claim = (by: Person) =>
    w.send(by.key, 'POST', '/v1/claims', { roles: ['implementer'], profiles: ['node-test'] });
  assert.equal((await claim(alice!)).status, 403);
  w.now += LIMITS.pullAgainMs + 1;
  w.meanwhile(() => w.admin({ action: 'kill_switch', work: false, releases: false }));
  assert.equal((await claim(bob!)).status, 503);
  assert.equal(w.count('tasks'), 0);
});

test('the same signed request twice at the same moment is one job', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  w.addIssue(2);
  const body = { roles: ['implementer'], profiles: ['node-test'] };
  const request = await w.sign(alice.key, 'POST', '/v1/claims', body);
  const copy = request.clone();
  let second = 0;
  w.meanwhile(async () => {
    second = (await w.deliver(copy)).status;
  });
  const first = await w.deliver<{ work: Work | null }>(request);
  assert.deepEqual([first.status, second], [200, 401]);
  assert.ok(first.body.work);
  assert.deepEqual([w.count('tasks'), w.count('leases')], [1, 1]);
});

// ---------------------------------------------------------------- pull requests that exist already

const CHECKS = `${policyText()}checks: {eligible_labels: [ai-check-welcome], max_active: 1}\n`;
const REVIEWS: Role[] = ['correctness', 'security', 'test_run'];

test('a pull request whose place was taken while its files were being read gets no seats', async () => {
  const cases: [string, (w: World) => unknown, number][] = [
    ['blocked', (w) => w.admin({ action: 'block_repository', repository: REPO, blocked: true }), 0],
    ['another one', (w) => second(w, { login: 'bob' } as Person).then((bob) => w.mustClaim(bob, REVIEWS)), 1],
    [
      'the same one, an hour later',
      async (w) => {
        const bob = await w.person('bob');
        w.now += LIMITS.pullAgainMs + 1;
        await w.mustClaim(bob, REVIEWS);
      },
      1,
    ],
  ];
  for (const [name, other, tasks] of cases) {
    const w = await World.create({ policy: CHECKS });
    w.issue(1).state = 'closed';
    const alice = await w.person('alice');
    await w.addPull(7);
    if (name === 'another one') await w.addPull(8);
    await w.register(alice);
    w.meanwhile(() => other(w), { of: 'readPullRequest', skip: 1 });
    const { work } = await w.claim(alice, REVIEWS);
    assert.equal(w.count('tasks'), tasks, name);
    assert.deepEqual(w.errors, [], name);
    if (work) assert.equal(w.count('tasks'), 1);
    if (name === 'blocked') assert.equal(work, null);
  }
});

test('a pull request that was read and lost its place is not called too large, and comes next', async () => {
  const start = async () => {
    const w = await World.create({ policy: CHECKS });
    w.issue(1).state = 'closed';
    const [alice, bob, carol] = (await w.people('alice', 'bob', 'carol')) as [Person, Person, Person];
    for (const number of [7, 8]) await w.addPull(number);
    await w.register(alice);
    return { w, alice, bob, carol };
  };
  const refused = async (w: World) => {
    w.now += 5 * MINUTE;
    const { body } = await w.send<{ refused: unknown[] }>(null, 'GET', '/v1/repos/acme/widgets/results');
    return body.refused;
  };

  const { w, alice, bob, carol } = await start();
  w.meanwhile(() => w.mustClaim(bob, REVIEWS), { of: 'readPullRequest', skip: 1 });
  const first = (await w.mustClaim(alice, REVIEWS)).task.issue.number;
  assert.equal(w.count('tasks'), 1);
  assert.deepEqual(await refused(w), []);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  await w.admin({ action: 'block_repository', repository: REPO, blocked: false });
  await w.addPull(first, { state: 'closed' });
  await w.register(alice);
  const next = (await w.mustClaim(carol, REVIEWS)).task.issue.number;
  assert.equal(next, first === 7 ? 8 : 7, 'at once, and not after an hour');

  const x = await start();
  x.w.github.outage = 'down';
  assert.equal((await x.w.claim(x.alice, REVIEWS)).work, null);
  x.w.github.outage = null;
  assert.deepEqual(await refused(x.w), []);
});

// ---------------------------------------------------------------- reviews and corrections

test('a seat that somebody else takes while the issue is looked at again goes to nobody twice', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const [bob, carol] = (await w.people('bob', 'carol')) as [Person, Person];
  const review = (by: Person) => w.claim(by, ['security'], { repositories: [REPO] });
  w.now += LIMITS.reviewFactsMs + 1;
  w.meanwhile(async () => assert.equal((await review(carol)).work?.task_id, task));
  assert.equal((await review(bob)).work, null);
  assert.equal(w.count('leases'), 1);

  const x = await World.create();
  await x.candidate();
  const dan = await x.person('dan');
  x.now += LIMITS.reviewFactsMs + 1;
  x.meanwhile(() => x.admin({ action: 'block_repository', repository: REPO, blocked: true }));
  assert.equal((await x.claim(dan, ['security'], { repositories: [REPO] })).work, null);
  assert.deepEqual([x.count('leases'), w.errors, x.errors], [0, [], []]);
});

test('a correction that the same person takes up on another computer meanwhile is one job', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  await w.sendBack(task);
  const other = await second(w, author);
  w.meanwhile(async () => assert.equal((await w.mustClaim(other, ['implementer'])).task_id, task));
  assert.equal((await write(w, author, { issue: 1 })).work, null);
  assert.deepEqual([w.count('leases'), w.driver.exec('SELECT revision FROM tasks')[0]!.revision], [1, 1]);
});

// ---------------------------------------------------------------- decisions

/** Everything but the last review, which leads to the decision. */
async function beforeTheLast(w: World) {
  const candidate = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  const work = await w.mustClaim(tester, ['test_run']);
  return { ...candidate, last: async () => (await w.submitReview(tester, work)).status };
}
const stop = (w: World) => w.admin({ action: 'block_repository', repository: REPO, blocked: true });

test('a decision that is overtaken changes nothing any more, and the review still counts as done', async () => {
  const w = await World.create();
  const { task, last } = await beforeTheLast(w);
  w.meanwhile(() => stop(w));
  assert.equal(await last(), 200);
  assert.deepEqual([w.state(task), w.count('evidence'), w.count('leases')], ['cancelled', 0, 0]);

  // Whoever asks for the state makes the same decision at the same moment.
  const x = await World.create();
  const same = await beforeTheLast(x);
  x.meanwhile(async () => {
    x.now += 11 * MINUTE;
    await x.service.maintain();
    assert.equal(x.state(same.task), 'qualified', 'control: somebody else has decided');
  });
  assert.equal(await same.last(), 200);
  assert.deepEqual([x.state(same.task), x.count('evidence')], ['qualified', 1]);
  assert.deepEqual([w.errors, x.errors], [[], []]);
});

test('an issue that was closed only for a moment does not end what was sent in that moment', async () => {
  const w = await World.create({ webhook_secret: 'webhook-secret' });
  const { author, task } = await w.qualified();
  w.issue(1).state = 'closed';
  w.meanwhile(async () => {
    w.issue(1).state = 'open';
    await w.submit({ author, task }, 5);
  });
  assert.equal((await w.event(1, 'issue')).status, 200);
  assert.deepEqual([w.state(task), w.errors], ['submitted', []]);
});

test('a change that is handed in while we find out who wants the issue is not thrown away', async () => {
  const w = await World.create({ webhook_secret: 'webhook-secret' });
  const alice = await w.person('alice');
  await w.register(alice);
  const work = await w.mustClaim(alice, ['implementer']);
  w.now += 11 * MINUTE;
  w.github.addComment(REPO, 1, { login: 'dora', text: `${CLAIM_WORDS}.`, at: w.now });
  w.meanwhile(async () => assert.equal((await w.submitCandidate(alice, work)).status, 200), {
    of: 'readAccounts',
  });
  assert.equal((await w.event(1, 'issue')).status, 200);
  assert.deepEqual([w.state(work.task_id), w.count('gave_way'), w.errors], ['independent_review', 0, []]);
});

// ---------------------------------------------------------------- permissions and pull requests

test('two requests for the same permission at once get the same one', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  let first: unknown;
  w.meanwhile(async () => {
    first = (await w.release(author, task)).body;
  });
  const { status, body } = await w.release(author, task);
  assert.equal(status, 200);
  assert.deepEqual(body, first);
  assert.deepEqual([w.count('releases'), w.state(task)], [1, 'release_authorized']);
});

test('no permission when the project is stopped, submitting is switched off or somebody else had the last place', async () => {
  const off = (w: World) => w.admin({ action: 'kill_switch', work: true, releases: false });
  for (const [other, status, says] of [
    [stop, 409, 'changed_meanwhile'],
    [off, 503, 'submissions_paused'],
  ] as const) {
    const w = await World.create();
    const { author, task } = await w.qualified();
    w.meanwhile(() => other(w));
    const answer = await w.release<{ error: { says: string } }>(author, task);
    assert.deepEqual([answer.status, answer.body.error.says, w.count('releases')], [status, says, 0]);
  }
  for (const [policy, says] of [
    [weeklyPolicy(), 'enough_this_week'],
    [policyText().replace('per_week: 1', 'per_week: 9, max_open_pull_requests: 1'), 'maintainer_has_enough'],
  ] as const) {
    const w = await World.create({
      policy: policy.replace('[documentation]}', '[documentation], max_active: 2}'),
    });
    w.addIssue(2);
    const [one, two] = [await w.candidate(1), await w.candidate(2)];
    for (const { task } of [one, two]) {
      const people = await w.reviewers(`r${w.count('tasks')}${task.slice(-4)}`);
      for (const [by, role] of [
        [people.correct, 'correctness'],
        [people.secure, 'security'],
        [people.tester, 'test_run'],
      ] as const)
        await w.submitReview(by, await w.mustClaim(by, [role]));
    }
    assert.deepEqual([w.state(one.task), w.state(two.task)], ['qualified', 'qualified']);
    w.meanwhile(async () => assert.equal((await w.release(two.author, two.task)).status, 200));
    const answer = await w.release<{ error: { says: string } }>(one.author, one.task);
    assert.deepEqual([answer.status, answer.body.error.says, w.count('releases')], [409, says, 1]);
  }
});

test('the same pull request reported twice at once counts once', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const answer = await w.release<{ authorization: { payload: string } }>(author, task);
  w.openPull(5, JSON.parse(atob(answer.body.authorization.payload)).branch, author.login);
  const report = () => w.send(author.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request: 5 });
  let first = 0;
  w.meanwhile(async () => {
    first = (await report()).status;
  });
  assert.deepEqual([(await report()).status, first, w.state(task)], [200, 200, 'submitted']);
  const noted = w.driver.exec(`SELECT 1 FROM audit WHERE event = 'pull_request_confirmed'`);
  assert.equal(noted.length, 1);
});

test('a look at an issue that is overtaken by the permission changes nothing any more', async () => {
  const w = await World.create({ webhook_secret: 'webhook-secret' });
  const { author, task } = await w.qualified();
  w.meanwhile(async () => assert.equal((await w.release(author, task)).status, 200));
  assert.equal((await w.event(1, 'issue')).status, 200);
  assert.deepEqual([w.state(task), w.errors], ['release_authorized', []]);
});

test("work of somebody else that ends meanwhile is in nobody else's way", async () => {
  const w = await World.create({
    policy: policyText()
      .replace('per_week: 1', 'per_week: 9, max_open_pull_requests: 9')
      .replace('[documentation]}', '[documentation], max_active: 2}'),
  });
  w.addIssue(2);
  const other = await w.qualified(1);
  const one = await w.qualified(2);
  const answer = await w.release<{ authorization: { payload: string } }>(other.author, other.task);
  assert.equal(answer.status, 200);
  // Opened, but never reported, and the permission has run out.
  w.openPull(5, JSON.parse(atob(answer.body.authorization.payload)).branch, other.author.login);
  w.issue(1).competing_pull_requests = [
    { number: 5, head: JSON.parse(atob(answer.body.authorization.payload)).branch } as never,
  ];
  w.now += HOUR;
  w.meanwhile(() => w.admin({ action: 'revoke_owner', login: other.author.login }), {
    of: 'pullRequestsFrom',
  });
  const { status, body } = await w.release(one.author, one.task);
  assert.deepEqual([status, w.state(other.task)], [200, 'cancelled'], JSON.stringify(body).slice(0, 300));
});

// ---------------------------------------------------------------- projects

test('a project that is stopped while its list is read again is no answer to somebody who asks for any work', async () => {
  const w = await World.create();
  const other = { owner: 'beta', name: 'tools' };
  w.addRepo(other, policyText());
  w.addIssue(3, {}, other);
  const [alice, bob] = (await w.people('alice', 'bob')) as [Person, Person];
  await w.register(alice);
  await w.send(alice.key, 'POST', '/v1/repositories', other);
  w.now += 11 * MINUTE;
  // Both lists are due, and one of the two projects is stopped as soon as the first is there.
  w.meanwhile(() => stop(w));
  const work = await w.mustClaim(bob, ['implementer']);
  assert.equal(work.task.repository.name, 'tools');
  assert.equal(
    w.driver.exec('SELECT blocked FROM repositories WHERE key = ?', 'acme/widgets')[0]!.blocked,
    1,
  );
});

test('a project that is stopped while somebody adds it stays stopped', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  w.meanwhile(() => stop(w));
  const { status, body } = await w.send(alice.key, 'POST', '/v1/repositories', REPO);
  assert.deepEqual([status, (body.error as { says: string }).says], [403, 'project_not_accepted']);
  assert.equal((await w.claim(alice, ['implementer'])).work, null);
});
