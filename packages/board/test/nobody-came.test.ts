import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FakePull } from '@invitedhands/github/fake';
import { EvidenceSchema, ResultListSchema, type ReviewRole } from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import { andQuality, DAY, HOUR, type Person, policyText, REPO, World } from './world.ts';

/**
 * A pull request that the project asked to have checked, and no volunteer ever asked for work. So the board has never read
 * it. After the days in the policy the people of the project can do the checks all the same.
 */

const LABEL = 'ai-check-welcome';
const ALL: ReviewRole[] = ['correctness', 'security', 'test_run'];
const CHECKS = policyText('checks: {}\n');
const STANDING = policyText('checks: {pull_requests: outside, max_active: 3}\n');
const finish = (over: { issue?: number; look?: true } = { issue: 7 }) => ({
  repositories: [REPO],
  finish: over,
});

/** `acme` is the person whose project this is, and `maintainer` puts the labels on. */
async function start(policy = CHECKS): Promise<World> {
  const w = await World.create({ policy });
  w.github.repo(REPO).issues.clear();
  w.github.repo(REPO).owned_by_person = true;
  await w.register(await w.person('founder'));
  return w;
}
const labelled = (w: World, number = 7, over: Partial<FakePull> = {}): Promise<void> =>
  w.addPull(number, {
    ...{ head_commit: String(number % 10).repeat(40), ...over },
    snapshot: { label_events: [{ label: LABEL, actor: 'maintainer', at: w.now }] },
  });
const standing = (w: World, number: number, age = DAY): Promise<void> =>
  w.addPull(number, {
    ...{ author: { login: `author-${number}`, is_bot: false }, author_kind: 'outside' },
    head_commit: String(number % 10).repeat(40),
    snapshot: { labels: [], label_events: [], created_at: w.now - age },
  } as Partial<FakePull>);
const openChecks = async (w: World) =>
  ResultListSchema.parse((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).body).open_checks!;
const why = async (w: World, by: Person, over = finish()): Promise<string> => {
  const { work, reasons } = await w.claim(by, ALL, over);
  assert.equal(work, null);
  return reasons.join();
};

async function finishAll(w: World, by: Person): Promise<string[]> {
  const done: string[] = [];
  for (let round = 0; round < 5; round++) {
    const { work } = await w.claim(by, ALL, finish());
    if (!work) return done;
    done.push(work.lease.role);
    const answer = await w.submitReview(by, work);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  return done;
}

test('after a week without anybody, the project does all checks, and the report says that nobody came', async () => {
  const w = await start();
  await labelled(w);
  w.now += 7 * DAY + 2 * HOUR;
  assert.deepEqual(await openChecks(w), [], 'nobody has read it');
  assert.deepEqual(await finishAll(w, await w.person('acme')), ALL);
  const { body } = await w.send(null, 'GET', `/v1/checks/acme/widgets/7/${'7'.repeat(40)}`);
  const { gate, freshness } = EvidenceSchema.parse(body);
  assert.equal(gate.decision, 'qualified');
  const waited = freshness.map(({ detail }) => /^this version waited (\d+) hours/.exec(detail)?.[1]);
  assert.ok(
    waited.some((hours) => Number(hours) >= 7 * 24),
    JSON.stringify(freshness),
  );
});

test('the list says who looked, also when they objected, and is silent about a wait in which nothing happened', async () => {
  const notes = async (w: World): Promise<string[]> =>
    ResultListSchema.parse((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).body).results[0]!
      .notes;
  const both =
    /^one account of this project did 3 checks, and none of them is an independent review: the AI of acme did the correctness and security reviews and ran the tests$/;
  const w = await start();
  await labelled(w);
  w.now += 8 * DAY;
  const boss = await w.person('acme');
  const first = await w.mustClaim(boss, ['correctness'], finish());
  await w.submitReview(boss, first, { verdict: 'fail', summary: 'The guide is wrong now.' });
  assert.deepEqual(await finishAll(w, boss), ['security', 'test_run']);
  const said = await notes(w);
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0]!, both);

  const other = await start();
  await labelled(other);
  other.now += 8 * DAY;
  const late = await other.person('late');
  const { lease } = await other.mustClaim(late, ['correctness']);
  await other.send(late.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  await finishAll(other, await other.person('acme'));
  const [who, came, ...more] = await notes(other);
  assert.match(who!, both);
  assert.match(came!, /^this version waited \d+ hours for volunteers, and 1 of them took a check/);
  assert.deepEqual(more, []);
});

test('when the first volunteer comes on the eighth day and leaves, the week does not begin again', async () => {
  const w = await start();
  await labelled(w);
  const asked = w.now;
  w.now += 8 * DAY;
  const work = await w.mustClaim(await w.person('late'), ['correctness']);
  assert.ok(work.task.own_checks!.from! <= w.now);
  const again = await w.mustClaim(await w.person('acme'), ['security'], finish());
  assert.equal(again.task_id, work.task_id);
  assert.ok(again.task.own_checks!.from! >= asked + 7 * DAY, 'and never earlier than the policy says');
});

test('before that, the answer names the day, and the list shows since when it waits', async () => {
  const w = await start();
  await labelled(w);
  const asked = w.now;
  w.now += 2 * DAY;
  assert.match(
    await why(w, await w.person('acme')),
    /^Volunteers come first\. From 5 January 2027 on you can/,
  );
  const [open] = await openChecks(w);
  assert.deepEqual([open!.number, open!.missing], [7, ALL]);
  assert.ok(
    open!.since <= asked && open!.since > asked - HOUR,
    'since the label and not since somebody looked',
  );
  assert.ok(open!.yours_from! >= asked + 7 * DAY && open!.yours_from! <= asked + 7 * DAY + HOUR);
  const volunteer = await w.mustClaim(await w.person('ann'), ['correctness']);
  assert.equal(volunteer.task.issue.number, 7, 'and volunteers can take it as before');
});

test('with `look` the board only reads it, and hands nothing out', async () => {
  const w = await start(andQuality(CHECKS, 'own_checks_after_days: 0'));
  const boss = await w.person('acme');
  await labelled(w);
  const look = finish({ issue: 7, look: true });
  assert.equal(await why(w, boss, look), '');
  assert.equal((await openChecks(w))[0]!.number, 7);
  assert.equal((await w.mustClaim(boss, ['correctness'], finish())).lease.role, 'correctness');
  assert.match(await why(w, boss, look), /^This computer is already working on something else/);
});

test('a label counts although the list of the project was read before it', async () => {
  const w = await start(andQuality(CHECKS, 'own_checks_after_days: 0'));
  const boss = await w.person('acme');
  assert.match(await why(w, boss), /^Nothing suitable/);
  await labelled(w);
  assert.match(await why(w, boss), /^Nothing suitable/, 'the list is a few minutes old');
  w.now += LIMITS.listRefreshMs;
  assert.equal((await w.mustClaim(boss, ['correctness'], finish())).task.issue.number, 7);
});

test('nobody else gets a check that way, and nobody has to say which one', async () => {
  const w = await start();
  await labelled(w);
  w.now += 8 * DAY;
  assert.match(await why(w, await w.person('neighbour')), /^This account may not finish the checks here/);
  const { task } = await w.mustClaim(await w.person('maintainer'), ['correctness'], finish({}));
  assert.equal(task.issue.number, 7, 'whoever put the label on');
});

test('a policy that leaves the checks to volunteers says so', async () => {
  const w = await start(andQuality(CHECKS, 'own_checks_after_days: never'));
  const boss = await w.person('acme');
  await labelled(w);
  w.now += 8 * DAY;
  assert.match(await why(w, boss), /leaves the checks to volunteers, however long that takes/);
});

test('a pull request that cannot be checked is read once an hour and not for each question', async () => {
  const w = await start();
  const boss = await w.person('acme');
  const after = { 'docs/guide.md': `one\n${'x'.repeat(2 * 1024 * 1024)}\n` };
  await labelled(w, 7, { after });
  w.now += LIMITS.listRefreshMs;
  assert.match(
    await why(w, boss),
    /^A pull request in this project waits for a check, and we cannot check it/,
  );
  const before = w.github.calls;
  for (let time = 0; time < 5; time++) assert.match(await why(w, boss), /^Nothing suitable/);
  assert.equal(w.github.calls, before);
});

test('when enough is checked already, the answer says that this one has to wait', async () => {
  const w = await start(policyText('checks: {max_active: 1}\n'));
  const boss = await w.person('acme');
  await labelled(w);
  await labelled(w, 8);
  w.now += 8 * DAY;
  const first = (await w.mustClaim(boss, ['correctness'], finish({}))).task.issue.number;
  const other = await w.person('maintainer');
  assert.match(await why(w, other, finish({ issue: 15 - first })), /^This project takes nothing new for now/);
});

test('without a label the days count from the day on which volunteers could take it', async () => {
  const w = await start(STANDING);
  const boss = await w.person('acme');
  await standing(w, 5, 20 * DAY);
  await standing(w, 6, 10 * DAY);
  await standing(w, 9, DAY);
  w.now += LIMITS.listRefreshMs;
  assert.match(
    await why(w, boss, finish({ issue: 9 })),
    /^Volunteers come first/,
    'also one that is not next',
  );
  const stranger = await w.person('neighbour');
  assert.match(await why(w, stranger, finish({ issue: 6 })), /^Nothing suitable/, 'the order is not theirs');
  w.now += 8 * DAY;
  const { task } = await w.mustClaim(boss, ['correctness'], finish({ issue: 6 }));
  assert.equal(task.issue.number, 6);
});
