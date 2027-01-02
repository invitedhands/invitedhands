import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ClaimRequest, type Evidence, EvidenceSchema, type Role } from '@invitedhands/protocol';
import { drawnFrom } from '../src/assignment.ts';
import {
  andQuality,
  DAY,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  START,
  serious,
  World,
} from './world.ts';

/** Who may take a review seat, so that friends of an author cannot fill all of them. GitHub is made up. */

const BETA = { owner: 'beta', name: 'gears' };
const GAMMA = { owner: 'gamma', name: 'cogs' };
const POLICY = policyText('tasks: {types: [documentation], max_active: 3}\n').replace(
  'per_week: 1',
  'per_week: 10',
);
const LATER = /Reviewers are drawn by lot.*This account takes part until tomorrow/;

type Ref = typeof REPO;

/** A change that waits for its three reviews. */
async function waiting(w: World, author: Person, ref: Ref = REPO, issue = 1): Promise<string> {
  await w.register(author, ref);
  const work = await w.mustClaim(author, ['implementer'], { repositories: [ref], issue });
  const answer = await w.submitCandidate(author, work);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return work.task_id;
}

const owners = (length: number) => Array.from({ length }, (_, n) => ({ owner: `owner${n}`, name: 'things' }));

/** Three projects of three owners, each with one change that waits. The first is the one that friends aim at. */
async function network(
  refs: Ref[] = [BETA, GAMMA],
  policy = POLICY,
): Promise<{ w: World; author: Person; task: string; others: string[] }> {
  const w = await World.create({ policy });
  for (const ref of refs) {
    w.addRepo(ref, policy);
    w.addIssue(1, {}, ref);
  }
  const author = await w.person('author');
  const task = await waiting(w, author);
  const others: string[] = [];
  for (const [n, ref] of refs.entries()) others.push(await waiting(w, await w.person(`other${n}`), ref));
  return { w, author, task, others };
}

/** Asks for any of these reviews and says whether there was one. Nothing is handed out. */
function asks(
  w: World,
  { key }: Person,
  over: Partial<ClaimRequest> = {},
  roles: ClaimRequest['roles'] = ['correctness'],
): string | null {
  const caller = { device_id: key.deviceId, nonce: `n${Math.random()}`, created: w.now / 1000 };
  const plan = w.store.planClaim(caller, { roles, repositories: [], profiles: ['node-test'], ...over });
  return plan.kind === 'review' ? plan.task_id : null;
}

/** Who was drawn for this change until now, by their names. */
const drawn = (w: World, task: string, seat = 1): string[] =>
  w.driver
    .exec(
      `SELECT DISTINCT login FROM drawn JOIN devices USING (owner) WHERE task_id = ? AND seat = ? ORDER BY login`,
      task,
      seat,
    )
    .map(({ login }) => String(login));

/** All of them have asked, and nobody is drawn yet. */
function allAsked(w: World, people: readonly Person[], over: Partial<ClaimRequest> = {}): void {
  for (const person of people) asks(w, person, over);
  w.driver.exec('DELETE FROM drawn');
  w.driver.exec('UPDATE tasks SET draw_at = 0');
}

/** How often each of them is drawn for the review of this seat. `asker` makes the board draw. */
function draws(w: World, asker: Person, task: string, tries: number, seat = 1): Map<string, number> {
  const count = new Map<string, number>();
  const request = { roles: ['correctness' as const], repositories: [], profiles: [] };
  for (let n = 0; n < tries; n++) {
    if (n % 100 === 99) w.now += MINUTE;
    w.driver.exec('DELETE FROM drawn');
    w.driver.exec(
      'UPDATE tasks SET checked_at = ?1, draw_at = CASE id WHEN ?2 THEN 0 ELSE ?1 * 2 END',
      w.now,
      task,
    );
    const caller = { device_id: asker.key.deviceId, nonce: `d${n}`, created: w.now / 1000 };
    w.store.planClaim(caller, request);
    const [login = 'nobody'] = drawn(w, task, seat);
    count.set(login, (count.get(login) ?? 0) + 1);
  }
  return count;
}

function cancel(w: World, task: string): void {
  const [row] = w.driver.exec('SELECT version FROM tasks WHERE id = ?', task);
  w.store.cancelTask(task, Number(row!.version), []);
}

/** Before the release only the author gets it. */
const evidenceOf = async (w: World, author: Person, task: string): Promise<Evidence> => {
  const { candidate_digest } = await w.status(author, task);
  const answer = await w.send(author.key, 'GET', `/v1/evidence/${candidate_digest}?repository=acme/widgets`);
  return EvidenceSchema.parse(answer.body);
};
const assignment = (evidence: Evidence) => evidence.freshness.find(({ id }) => id === 'assignment');

test('a review goes to one of all who asked in the last day, however often and however late they asked', async () => {
  const { w, task } = await network();
  const people = await w.people('ann', 'bob', 'cleo', 'dan');
  const [ann, bob, cleo, dan] = people as [Person, Person, Person, Person];
  const early = await w.person('early');
  asks(w, early);
  w.now += 5 * HOUR;
  // Their computers are off now. What they asked for last counts.
  for (const person of [ann, bob, cleo]) asks(w, person);
  // Programs ask for the person's own projects first and then for all others, or the other way round.
  asks(w, cleo, { repositories: [BETA] });
  asks(w, await w.person('only-tests'), {}, ['test_run']);
  asks(w, await w.person('elsewhere'), { repositories: [BETA] });
  asks(w, await w.person('writer'), {}, ['implementer']);
  w.now += 20 * HOUR;
  const count = draws(w, dan, task, 400);
  assert.deepEqual([...count.keys()].sort(), ['ann', 'bob', 'cleo', 'dan']);
  // 100 each. It is further off than this about once in ten thousand runs, although Dan asks all the time.
  for (const [login, times] of count) assert.ok(times > 60 && times < 145, `${login}: ${times}`);
});

test('whoever is drawn can take their time, and after twelve hours one more person is drawn', async () => {
  const { w, task } = await network();
  const people = await w.people('ann', 'bob', 'cleo', 'dan');
  const pick = { repositories: [REPO] };
  allAsked(w, people, pick);
  const can = () => people.filter((person) => asks(w, person, pick) === task).map(({ login }) => login);
  const first = can();
  assert.equal(first.length, 1);
  assert.deepEqual(drawn(w, task), first);
  w.now += 12 * HOUR - MINUTE;
  assert.deepEqual(can(), first, 'still theirs alone');
  w.now += MINUTE;
  // The second one is drawn when somebody asks, and the first one keeps it, too.
  can();
  const both = can();
  assert.equal(both.length, 2);
  assert.ok(both.includes(first[0]!));

  // Whoever comes first gets it.
  const [one, two] = both.map((login) => people.find((person) => person.login === login)!);
  assert.equal((await w.mustClaim(one!, ['correctness'], pick)).task_id, task);
  const other = await w.claim(two!, ['correctness'], pick);
  assert.equal(other.work, null);
  assert.match(other.reasons.join(), LATER);
});

test('when the one who was drawn cannot take it any more, somebody else is drawn at once', async () => {
  const { w, task } = await network();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const pick = { repositories: [REPO] };
  asks(w, ann, pick);
  assert.deepEqual(drawn(w, task), ['ann']);
  // She wants to help another project from now on.
  w.now += HOUR;
  asks(w, ann, { repositories: [BETA] });
  w.driver.exec('UPDATE tasks SET draw_at = 0');
  asks(w, bob, pick);
  assert.deepEqual(drawn(w, task), ['bob']);
  // He gives back so many reviews that he gets no more today.
  w.driver.exec(
    `INSERT INTO participation (owner, task_id, revision, role, repo, issue, epoch, granted_at, outcome, ended_at, type)
     SELECT owner, 'task_' || n, 0, 'correctness', 'some/where', 1, 1, ?1, 'declined', ?1, 'documentation'
     FROM devices, (SELECT 1 AS n UNION SELECT 2 UNION SELECT 3) WHERE login = 'bob'`,
    w.now,
  );
  const cleo = await w.person('cleo');
  w.driver.exec('UPDATE tasks SET draw_at = 0');
  asks(w, cleo, pick);
  assert.deepEqual(drawn(w, task), ['cleo']);
  // And she deletes her data.
  assert.equal((await w.send(cleo.key, 'DELETE', '/v1/devices')).status, 200);
  asks(w, await w.person('dan'), pick);
  assert.deepEqual(drawn(w, task), ['dan']);
});

test('a thousand new accounts are drawn for half of what new people may do, and never for safety', async () => {
  const { w, task } = await network();
  const [ann, bob, cleo] = (await w.people('ann', 'bob', 'cleo')) as [Person, Person, Person];
  for (const person of [ann, bob, cleo]) asks(w, person, {}, ['correctness', 'security']);
  const [device] = w.driver.exec('SELECT * FROM devices LIMIT 1');
  const add = (table: string, row: Record<string, unknown>) =>
    w.driver.exec(
      `INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row)
        .map(() => '?')
        .join()})`,
      ...(Object.values(row) as never[]),
    );
  const request = JSON.stringify({ roles: ['correctness', 'security'], profiles: [], repositories: [] });
  for (let n = 0; n < 1000; n++) {
    const owner = `many-${n}`;
    add('devices', { ...device, device_id: owner, owner, login: owner });
    add('asked', { owner, at: START, known: 0, spot: n * 4_000_000, request });
  }
  const theirs = (count: Map<string, number>) =>
    [...count].reduce((sum, [login, times]) => sum + (login.startsWith('many') ? times : 0), 0);
  assert.equal(theirs(draws(w, ann, task, 100, 2)), 0);
  // One of the three is drawn for safety first. So two are left, next to three of the thousand: 180 of 300.
  const half = theirs(draws(w, ann, task, 300));
  assert.ok(half > 140 && half < 220, `${half} of 300`);
});

test('nobody is drawn for their own change or for a second seat, but again for the same author', async () => {
  const { w, author, task } = await network();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const pick = { repositories: [REPO] };
  for (const role of ['correctness', 'security'] as const) asks(w, author, pick, [role]);
  assert.deepEqual([drawn(w, task), drawn(w, task, 2)], [[], []]);
  await w.submitReview(ann, await w.mustClaim(ann, ['correctness'], pick));
  // Whoever writes many good changes would use up everybody else like this, until only their own accounts are left.
  w.addIssue(2);
  w.now += 11 * MINUTE;
  const next = await waiting(w, author, REPO, 2);
  asks(w, bob, pick, ['implementer']);
  asks(w, ann, pick, ['correctness', 'security', 'test_run']);
  const seats = w.driver.exec('SELECT seat FROM drawn WHERE task_id = ?', next).map(({ seat }) => seat);
  assert.deepEqual(seats, [2], 'the one that few people can do');
  assert.deepEqual(drawn(w, task, 2), [], 'she has a seat there');
});

test('a draw ends with its version, with the change, with the job, and with the account', async () => {
  const { w, author, task, others } = await network();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const mine = () =>
    w.driver
      .exec('SELECT task_id FROM drawn')
      .map(({ task_id }) => task_id)
      .sort();
  asks(w, ann);
  assert.deepEqual(mine(), [task, ...others].sort());
  cancel(w, others[0]!);
  assert.deepEqual(mine(), [task, others[1]!].sort());
  const pick = { repositories: [REPO], profiles: ['node-test' as const] };
  const work = await w.mustClaim(ann, ['correctness'], pick);
  assert.deepEqual(mine(), [others[1]]);
  await w.submitReview(ann, work, { verdict: 'fail', findings: serious().findings });
  w.now += HOUR;
  // As if more people had been there. Otherwise only one of the first two gets a seat at once.
  w.driver.exec(`UPDATE attestations SET assigned = 'chance' WHERE role = 'correctness'`);
  w.driver.exec(`UPDATE drawn SET how = 'chance'`);
  asks(w, bob, {}, ['security']);
  assert.deepEqual(mine(), [task, others[1]!, others[1]!].sort());
  // Bob objects as well, so it goes back.
  const second = await w.mustClaim(bob, ['security'], { repositories: [REPO] });
  asks(w, await w.person('cleo'), {}, ['test_run']);
  await w.submitReview(bob, second, serious());
  w.now += 2 * DAY;
  await w.status(author, task);
  assert.equal(w.state(task), 'changes_requested');
  assert.ok(!mine().includes(task));

  assert.ok(w.count('asked') > 0 && w.count('drawn') > 0, 'control');
  const { body } = await w.send<{ in_the_draw: unknown[]; drawn: unknown[] }>(
    ann.key,
    'GET',
    '/v1/devices/me',
  );
  assert.deepEqual([body.in_the_draw.length, body.drawn.length], [1, 1]);
  for (const person of [ann, bob, await w.person('cleo')])
    assert.equal((await w.send(person.key, 'DELETE', '/v1/devices')).status, 200);
  assert.deepEqual([w.count('asked'), w.count('drawn')], [0, 0]);
});

test('whoever asked is forgotten after a day', async () => {
  const { w, task } = await network();
  allAsked(w, [await w.person('ann')]);
  w.now += DAY + HOUR;
  asks(w, await w.person('bob'), {}, ['test_run']);
  assert.deepEqual(drawn(w, task), [], 'also before the board cleans up');
  w.store.cleanup();
  assert.equal(w.count('asked'), 1);
});

test('whoever arrives gets at once what nobody could have, and until then the board looks for people only rarely', async () => {
  const { w, author, task, others } = await network();
  // A few people who can have nothing here ask all day.
  const [mine, tests] = [author, await w.person('only-tests')];
  let looks = 0;
  let before = 0;
  const looked = () => Number(w.driver.exec('SELECT draw_at FROM tasks WHERE id = ?', task)[0]!.draw_at);
  for (let half = 0; half < 60; half++) {
    asks(w, mine, { repositories: [REPO] });
    asks(w, tests, { profiles: [] }, ['test_run']);
    if (looked() !== before) looks++;
    before = looked();
    w.now += 30 * MINUTE;
  }
  assert.deepEqual(drawn(w, task), []);
  assert.ok(looks > 5 && looks < 20, `${looks} times in 30 hours`);
  assert.ok(looked() > w.now + HOUR, 'control: the next look is later');
  for (const other of others) cancel(w, other);
  assert.equal(asks(w, await w.person('ann'), { repositories: [REPO] }), task);
  for (const table of ['drawn', 'asked']) w.driver.exec(`DELETE FROM ${table}`);
  assert.equal(asks(w, await w.person('bob')), task, 'also without naming the project');
});

test('two people who ask at the same moment do not both get a seat, and a new version is another draw', async () => {
  const { w, task } = await network();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const pick = { repositories: [REPO] };
  for (const person of [ann, bob]) asks(w, person, pick);
  w.now += 12 * HOUR;
  for (const person of [ann, bob]) asks(w, person, pick);
  assert.equal(drawn(w, task).length, 2, 'control: both could have it');
  const both = await Promise.all([ann, bob].map((person) => w.claim(person, ['correctness'], pick)));
  assert.equal(both.filter(({ work }) => work !== null).length, 1);

  // Between the draw and the job the change went back.
  const { w: other, task: theirs } = await network();
  const cleo = await other.person('cleo');
  const { grantReview } = other.store;
  const late: typeof grantReview = (...args) => {
    other.driver.exec('DELETE FROM drawn WHERE task_id = ?', theirs);
    return grantReview.apply(other.store, args);
  };
  Object.assign(other.store, { grantReview: late });
  const { work } = await other.claim(cleo, ['correctness'], pick);
  assert.equal(work, null);
});

test('with fewer than three people to draw from, one gets a seat at once and the others wait, and the evidence says so', async () => {
  const { w, author, task } = await network();
  const pick = { repositories: [REPO] };
  const people = await w.people('ann', 'bob', 'cleo');
  allAsked(w, people, pick);
  for (const person of people) {
    const { work } = await w.claim(person, ['correctness'], pick);
    if (work) await w.submitReview(person, work);
  }
  const [secure, tester] = await w.people('secure', 'tester');
  await w.submitReview(secure!, await w.mustClaim(secure!, ['security'], pick));
  assert.equal((await w.claim(tester!, ['test_run'], pick)).work, null, 'one of the two at first');
  w.now += 2 * DAY;
  await w.submitReview(tester!, await w.mustClaim(tester!, ['test_run'], pick));
  assert.equal(w.state(task), 'qualified');
  assert.equal(
    assignment(await evidenceOf(w, author, task))!.detail,
    '1 of 3 reviews were assigned by chance, 2 went to people who could count on it, because fewer than three could have it, all but at most one of them after two days',
  );
});

test('somebody who is drawn for an old and for a new project reviews for the old one first', async () => {
  const { w, task } = await network();
  // The first one is not new any more.
  w.driver.exec('UPDATE repositories SET place = place % 4294967296 WHERE owner = ?', REPO.owner);
  const ann = await w.person('ann');
  let first = 0;
  for (let n = 0; n < 200; n++) {
    if (n % 100 === 99) w.now += MINUTE;
    w.driver.exec('UPDATE tasks SET checked_at = ?', w.now);
    if (asks(w, ann) === task) first++;
  }
  // Four of five times, and a third of the rest: 173. It is further off than this once in ten thousand runs.
  assert.ok(first > 150 && first < 194, `${first} of 200`);
  cancel(w, task);
  assert.ok(asks(w, ann), 'control: then the new ones have their turn');
});

test('of the changes somebody is drawn for, those that a different AI looked at go first', async () => {
  const { w, task, others } = await network(owners(3));
  const [first] = await w.people('first');
  await w.submitReview(
    first!,
    await w.mustClaim(first!, ['correctness'], { provider: 'anthropic', repositories: [REPO] }),
  );
  w.now += 2 * DAY;
  const led = async (login: string, roles: Role[], provider?: string, tests = false) => {
    const person = await w.person(login);
    const over = { ...(provider ? { provider } : {}) };
    asks(w, person, over, roles);
    if (tests) w.driver.exec('UPDATE drawn SET seat = 3 WHERE task_id = ?', others[0]!);
    const tries = Array.from({ length: 12 }, () => asks(w, person, over, roles) === task);
    w.driver.exec('DELETE FROM asked');
    w.driver.exec('DELETE FROM drawn');
    w.driver.exec('UPDATE tasks SET draw_at = 0');
    return tries.every(Boolean);
  };
  assert.equal(await led('other', ['security'], 'openai'), true);
  // Neither the same AI, nor an unknown one, nor somebody who is drawn to run tests elsewhere, because few people can.
  assert.equal(await led('same', ['security'], ' Anthropic'), false);
  assert.equal(await led('silent', ['security']), false);
  assert.equal(await led('able', ['security', 'test_run'], 'openai', true), false);
});

test('two reviewers with the same AI are fine when nobody else is there', async () => {
  const w = await World.create({ policy: POLICY });
  const task = await waiting(w, await w.person('author'));
  for (const [login, role] of [
    ['one', 'correctness'],
    ['two', 'security'],
  ] as const) {
    const person = await w.person(login);
    await w.submitReview(person, await w.mustClaim(person, [role], { provider: 'anthropic' }));
  }
  const tester = await w.person('tester');
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'qualified');
});

test('every owner is as likely as any other, however many changes wait in their projects', () => {
  const options = [...Array.from({ length: 30 }, (_, n) => `big/${n}`), 'small/a', 'tiny/b'];
  const about = (repo: string) => ({ repo, asked_by: null, asked_by_account: null });
  const drawn = Array.from({ length: 3000 }, () => drawnFrom(options, about));
  const owners = Map.groupBy(drawn, (repo) => repo.split('/')[0]!);
  // With one chance in three for each, 3000 draws are further off than this about once in five million runs.
  for (const owner of ['big', 'small', 'tiny'])
    assert.ok(Math.abs(owners.get(owner)!.length - 1000) < 140, `${owner}: ${owners.get(owner)!.length}`);
  assert.ok(new Set(owners.get('big')).size > 20, 'and inside a project each change');
});

test('with fewer than three owners nobody is drawn, and the evidence says why', async () => {
  const w = await World.create();
  const author = await w.person('author');
  const task = await waiting(w, author);
  const [a, b, c] = await w.people('a', 'b', 'c');
  const pick = { repositories: [REPO] };
  await w.submitReview(a!, await w.mustClaim(a!, ['correctness'], pick));
  await w.submitReview(b!, await w.mustClaim(b!, ['security'], pick));
  await w.submitReview(c!, await w.mustClaim(c!, ['test_run'], pick));
  assert.equal(
    assignment(await evidenceOf(w, author, task))!.detail,
    'too few projects take part for assignment by chance',
  );
});

test('where nobody is drawn, nobody reviews the same author twice within thirty days, unless nobody else comes for two days', async () => {
  const w = await World.create({ policy: andQuality(POLICY, 'allow_reviewer_test_overlap: true') });
  for (const n of [2, 3, 4]) w.addIssue(n);
  const [author, somebody, rita] = await w.people('author', 'somebody', 'rita');
  const first = await waiting(w, author!, REPO, 1);
  await w.submitReview(rita!, await w.mustClaim(rita!, ['correctness']));
  // The policy lets one person review and test the same change. That is not another change.
  const test = await w.mustClaim(rita!, ['test_run']);
  assert.equal(test.task_id, first);
  await w.submitReview(rita!, test);
  await waiting(w, author!, REPO, 2);
  w.now += MINUTE;
  const no = await w.claim(rita!, ['correctness']);
  assert.equal(no.work, null);
  assert.doesNotMatch(
    no.reasons.join(),
    /author|picked|review/i,
    'the reason must not tell whose change it is',
  );
  const third = await waiting(w, somebody!, REPO, 3);
  const other = await w.mustClaim(rita!, ['correctness']);
  assert.equal(other.task_id, third, 'work of others is open to them');
  await w.submitReview(rita!, other);
  w.now += 2 * DAY - 2 * MINUTE;
  assert.equal((await w.claim(rita!, ['correctness'])).work, null);
  w.now += MINUTE;
  const waited = await w.mustClaim(rita!, ['correctness']);
  assert.equal(waited.task.issue.number, 2);
  assert.equal(w.driver.exec('SELECT assigned FROM leases')[0]!.assigned, 'again');
});

test('the evidence says when somebody reviewed the same author again', async () => {
  const w = await World.create({
    policy: POLICY.replace('per_week: 10', 'per_week: 9, max_open_pull_requests: 9'),
  });
  w.addIssue(2);
  const { author, task, people } = await w.qualified();
  assert.equal(
    assignment(await evidenceOf(w, author, task))!.detail,
    'too few projects take part for assignment by chance',
  );
  const work = await w.mustClaim(author, ['implementer'], { repositories: [REPO], issue: 2 });
  await w.submitCandidate(author, work, await w.changeset('TWO 2'));
  const [secure, tester] = await w.people('secure', 'tester');
  await w.submitReview(secure!, await w.mustClaim(secure!, ['security']));
  await w.submitReview(tester!, await w.mustClaim(tester!, ['test_run']));
  assert.equal((await w.claim(people.correct, ['correctness'])).work, null);
  w.now += 2 * DAY;
  await w.submitReview(people.correct, await w.mustClaim(people.correct, ['correctness']));
  assert.equal(
    assignment(await evidenceOf(w, author, work.task_id))!.detail,
    '0 of 3 reviews were assigned by chance, 1 to somebody who reviewed this author in the last 30 days, after two days without anybody else, 2 while too few projects take part for that',
  );
});

test('who reviewed whom is remembered for thirty days after the work is gone, and never shown', async () => {
  const w = await World.create({ policy: POLICY });
  for (const n of [2, 3]) w.addIssue(n);
  const author = await w.person('author');
  const first = await waiting(w, author, REPO, 1);
  const rita = await w.person('rita');
  await w.submitReview(rita, await w.mustClaim(rita, ['correctness']));
  w.issue(1).state = 'closed';
  w.now += 7 * HOUR;
  await w.service.maintain();
  w.now += 8 * DAY;
  await w.service.maintain();
  assert.equal(w.driver.exec('SELECT id FROM tasks WHERE id = ?', first).length, 0, 'control: it is gone');

  await waiting(w, author, REPO, 2);
  assert.equal((await w.claim(rita, ['correctness'])).work, null);
  const { body } = await w.send<Record<string, unknown>>(rita.key, 'GET', '/v1/devices/me');
  const [row] = w.driver.exec('SELECT author FROM participation WHERE author IS NOT NULL');
  const shown = body.participation as { role: string; author: string | null }[];
  assert.deepEqual(
    shown.map(({ author }) => author),
    ['hidden'],
  );
  assert.ok(!JSON.stringify(body).includes(`"${String(row!.author)}"`), 'reviews stay blind');

  w.now += 23 * DAY;
  await w.service.maintain();
  await waiting(w, author, REPO, 3);
  assert.equal((await w.mustClaim(rita, ['correctness'])).task.issue.number, 3);
  // An author who leaves is not remembered in the records of others.
  assert.equal((await w.send(author.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal(w.driver.exec('SELECT 1 FROM participation WHERE author IS NOT NULL').length, 0);
});

test('checks of pull requests follow the same rules', async () => {
  const w = await World.create({ policy: `${POLICY}checks: {}\n` });
  for (const ref of [BETA, GAMMA]) {
    w.addRepo(ref, POLICY);
    w.addIssue(1, {}, ref);
    await waiting(w, await w.person(ref.owner), ref);
  }
  await w.addPull(7);
  await w.register(await w.person('founder'));
  const [friend, second] = await w.people('friend', 'second');
  const pick = { repositories: [REPO] };
  for (const person of [friend!, second!]) asks(w, person, pick);
  // It is read when one of them asks for a job, and then it is drawn like every other change.
  const answers = [];
  for (const person of [friend!, second!]) answers.push(await w.claim(person, ['correctness'], pick));
  const at = answers.findIndex(({ work }) => work !== null);
  const checked = answers[at]!.work!;
  assert.equal(checked.task.type, 'pull_request');
  assert.match(answers[1 - at]!.reasons.join(), LATER);

  // Nobody is drawn here. Whoever checked a pull request does not get the next change by the same person either.
  const small = await World.create({ policy: `${POLICY}checks: {}\n` });
  await small.addPull(7);
  await small.register(await small.person('founder'));
  const [one, other, dana] = await small.people('one', 'other', 'dana');
  const first = await small.mustClaim(one!, ['correctness'], pick);
  assert.equal(first.task.type, 'pull_request');
  small.addIssue(2);
  small.now += 11 * MINUTE;
  await small.submitReview(one!, first);
  await waiting(small, dana!, REPO, 2);
  assert.equal((await small.claim(one!, ['correctness'], pick)).work, null);
  assert.equal((await small.mustClaim(other!, ['correctness'], pick)).task.issue.number, 2, 'control');
});

test('whoever objects and leaves is followed by one more review, whatever else happens', async () => {
  const no = { verdict: 'fail' } as const;
  for (const next of ['two days pass', 'somebody new objects as well'] as const) {
    const w = await World.create();
    const { author, task } = await w.candidate();
    const maya = await w.person('maya');
    await w.submitReview(maya, await w.mustClaim(maya, ['correctness']), no);
    assert.equal((await w.send(maya.key, 'DELETE', '/v1/devices/me')).status, 200);
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      const by = await w.person(`by-${role.replace('_', '-')}`);
      assert.equal((await w.submitReview(by, await w.mustClaim(by, [role]))).status, 200);
    }
    assert.equal(w.state(task), 'independent_review');
    if (next === 'two days pass') w.now += 2 * DAY + MINUTE;
    else {
      const nina = await w.stranger('nina');
      await w.submitReview(nina, await w.mustClaim(nina, ['correctness']), no);
    }
    await w.status(author, task);
    assert.equal(w.state(task), 'independent_review', next);
    const ann = await w.person('ann');
    await w.submitReview(ann, await w.mustClaim(ann, ['correctness']));
    assert.equal(w.state(task), 'qualified', next);
  }
});

test('when two people object and both leave, two more reviews follow', async () => {
  const no = { verdict: 'fail' } as const;
  const w = await World.create();
  const { author, task } = await w.candidate();
  for (const login of ['maya', 'nina']) {
    const one = await w.person(login);
    await w.submitReview(one, await w.mustClaim(one, ['correctness']), no);
    assert.equal((await w.send(one.key, 'DELETE', '/v1/devices/me')).status, 200);
  }
  const review = async (login: string, role: 'correctness' | 'security' | 'test_run') => {
    const by = await w.person(login);
    assert.equal((await w.submitReview(by, await w.mustClaim(by, [role]))).status, 200);
  };
  await review('sam', 'security');
  await review('tim', 'test_run');
  await review('ann', 'correctness');
  await review('ben', 'correctness');
  w.now += 2 * DAY + MINUTE;
  await w.status(author, task);
  assert.equal(w.state(task), 'independent_review', 'two of three');
  await review('cleo', 'correctness');
  assert.equal(w.state(task), 'qualified');
});

test('how somebody got a review is worked out when they get it, not when it was offered', async () => {
  const w = await World.create();
  await w.candidate();
  const ann = await w.person('ann');
  const { grantReview } = w.store;
  const stale: typeof grantReview = (caller, choice, request) =>
    grantReview.call(w.store, caller, { ...choice, assigned: 'chosen' }, request);
  Object.assign(w.store, { grantReview: stale });
  await w.mustClaim(ann, ['correctness'], { repositories: [REPO] });
  const [lease] = w.driver.exec(`SELECT assigned FROM leases WHERE role = 'correctness'`);
  assert.ok(lease && lease.assigned !== 'chosen', String(lease?.assigned));
});
