import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ANY, helper, YES_BY_ITSELF } from './by-itself.ts';
import {
  type Answer,
  ASKING,
  contribute,
  DAY,
  finished,
  HEAD,
  Person,
  type PersonOptions,
  REPO,
  reviewWaiting,
  World,
  withRole,
  withTests,
} from './helpers.ts';
import { withGitHub } from './public-github.ts';

/** No volunteer finished the checks of a change in time, so the project does it. With the real board, a made-up GitHub and no AI. */

const WEEK = 7 * DAY;
const FINISH = ['finish', 'acme/widgets', '1'];
const yes: Answer = [
  /2 checks on your (?:plan|account, which costs money), at most 15 minutes each\. None of it counts against your weekly limit[\s\S]*Each result is sent without another question[\s\S]*the project checked this itself[\s\S]*Finish the checks of #1 with your own AI\?/,
  'yes',
];

/** The project belongs to the person `acme`, and not to an organization. */
function joined(t: TestContext, world: World, login: string, options: PersonOptions = {}): Promise<Person> {
  world.github.repo(REPO).owned_by_person = true;
  const person = new Person(t, login, { fetch: withGitHub(world), now: () => world.now, ...options });
  return person.join(world, withRole('review'));
}

/** A change that waits for its checks, in a project with this policy. */
async function written(t: TestContext, policy: string): Promise<World> {
  const world = await World.create();
  world.addProject(REPO, policy);
  world.addIssue(1);
  const writer = new Person(t, 'mona', { fetch: world.fetch, now: () => world.now });
  await writer.join(world, withRole('write'));
  await writer.run(['projects', 'register', 'acme/widgets']);
  await contribute(writer, 'implementer');
  return world;
}

const inbox = async (world: World, person: Person): Promise<string> =>
  (await person.run(['inbox', 'acme/widgets', '--board', world.config.origin], [], false)).text;

test('after seven days the list says so, and one yes of the owner does all open checks outside of the week', async (t) => {
  const { world } = await reviewWaiting(t);
  const owner = await joined(t, world, 'acme');
  const early = await owner.run(FINISH);
  assert.match(early.text, /From 4 January 2027 on, your own AI can do it/);
  assert.match(
    await inbox(world, owner),
    /Changes that wait for somebody[\s\S]*Still missing: a look for mistakes and a look for security holes\. It has waited since 28 December 2026/,
  );

  world.now += WEEK + DAY / 24;
  assert.match(
    await inbox(world, owner),
    /You can do it now[\s\S]*One yes, and your own AI does[\s\S]*invitedhands finish acme\/widgets 1/,
  );
  const { code, text } = await owner.run(FINISH, [yes]);
  assert.equal(code, 0, text);
  assert.match(text, /No check of this change is open any more/);
  assert.deepEqual(owner.runs.map(({ work }) => work.lease.role).toSorted(), ['correctness', 'security']);
  const status = await owner.run(['status'], [], false);
  assert.match(status.text, /Jobs in the last seven days: 0 of at most 3/);
  assert.doesNotMatch(await inbox(world, owner), /Still missing/);
});

test('without a yes nothing starts, and neither a script nor an assistant can say it', async (t) => {
  const { world } = await reviewWaiting(t);
  const owner = await joined(t, world, 'acme');
  world.now += WEEK + DAY / 24;
  assert.equal((await owner.run(FINISH, [[yes[0], 'no']])).code, 5);
  assert.equal((await owner.run(FINISH, [], false)).code, 4);
  owner.env = { ...owner.env, CLAUDECODE: '1' };
  assert.equal((await owner.run(FINISH, [])).code, 4);
  assert.equal(owner.runs.length, 0);
});

test('the board gives these checks only to people of the project', async (t) => {
  const { world, person: stranger } = await reviewWaiting(t);
  world.now += WEEK + DAY / 24;
  const { code, text } = await stranger.run(FINISH, [yes]);
  assert.notEqual(code, 0, text);
  assert.match(text, /Still missing[\s\S]*This account may not finish the checks here/);
  assert.equal(stranger.runs.length, 0);
});

test('the policy says how long volunteers have: right away, or for good', async (t) => {
  for (const [days, runs] of [
    ['0', 2],
    ['never', 0],
  ] as const) {
    const world = await written(t, `${ASKING()}quality: {own_checks_after_days: ${days}}\n`);
    const owner = await joined(t, world, 'acme');
    const { text } = await owner.run(FINISH, runs > 0 ? [yes] : []);
    assert.equal(owner.runs.length, runs, text);
    if (runs === 0) assert.match(text, /leaves this to volunteers, however long it takes/);
  }
});

/** A pull request with a new label, and nobody has asked the board for work since. */
async function labelled(): Promise<World> {
  const world = await World.create();
  world.addProject(REPO, `${ASKING()}checks: {}\nquality: {require_independent_test_run: false}\n`);
  const LABEL = 'ai-check-welcome';
  await world.github.addPullRequest(REPO, {
    ...{ number: 5, head_commit: 'c'.repeat(40), merge_base: HEAD },
    author: { login: 'dana', is_bot: false },
    before: { 'docs/guide.md': 'one\ntwo\nthree\n' },
    after: { 'docs/guide.md': 'one\nTWO\nthree\n' },
    snapshot: { labels: [LABEL], label_events: [{ label: LABEL, actor: 'maintainer', at: world.now }] },
  });
  return world;
}

test('a pull request that no volunteer ever asked for: the day is named, and after it the project checks it', async (t) => {
  const world = await labelled();
  const owner = await joined(t, world, 'acme');
  await owner.run(['projects', 'register', 'acme/widgets']);
  const five = ['finish', 'acme/widgets', '5'];

  assert.match(
    (await owner.run(['finish', 'acme/widgets', '6'])).text,
    /No check of this change is open\. A label/,
  );
  world.now += 2 * DAY;
  assert.match((await owner.run(five)).text, /From 4 January 2027 on, your own AI can do it/);
  assert.equal(owner.runs.length, 0);
  world.now += WEEK;
  const { code, text } = await owner.run(five, [[/It has been open since 28 December/, 'yes']]);
  assert.equal(code, 0, text);
  assert.deepEqual(owner.runs.map(({ work }) => work.lease.role).toSorted(), ['correctness', 'security']);
});

test('the same by itself, on the computer of the owner', async (t) => {
  const world = await labelled();
  world.github.repo(REPO).owned_by_person = true;
  const { person: owner, timer } = helper(t, world, 'acme');
  assert.equal((await owner.run([...withRole('review'), '--board', world.config.origin], [], false)).code, 0);
  await owner.run(['projects', 'register', 'acme/widgets']);
  await owner.joinOnly(world, [YES_BY_ITSELF, ANY]);
  world.now += WEEK + 2 * DAY;
  for (let look = 0; look < 4; look++) {
    world.now += DAY / 6;
    await timer.start();
  }
  assert.deepEqual(owner.runs.map(({ work }) => work.lease.role).toSorted(), ['correctness', 'security']);
});

test('tests run only on a computer whose owner allowed that, and the rest waits for them', async (t) => {
  const world = await written(t, withTests('test_profile: node-test, own_checks_after_days: 0'));
  const owner = await joined(t, world, 'acme');
  const { text } = await owner.run(FINISH, [[/tests are not run here/, yes[1]]]);
  assert.equal(owner.runs.length, 0, 'the reviews begin after the tests');
  assert.match(text, /Still missing: .*a run of the tests/);
});

test('nobody reads these results first, so one with something private in it is not sent, and the rest waits', async (t) => {
  const { world } = await reviewWaiting(t);
  const owner: Person = await joined(t, world, 'acme', {
    runner: {
      run: (work) => finished(work, world.now, { summary: `I looked at ${owner.home}/notes.txt` }),
    },
  });
  world.now += WEEK + DAY / 24;
  world.requests.length = 0;
  const { text } = await owner.run(FINISH, [yes]);
  assert.match(text, /The result was thrown away/);
  assert.equal(owner.runs.length, 1);
  assert.ok(!world.requests.some(({ body }) => body.includes('notes.txt')));
});

test('whoever let this computer help by itself gets it done there, one check at each look, outside of the week', async (t) => {
  const { world } = await reviewWaiting(t);
  const { person: owner, timer } = helper(t, world, 'acme');
  const setup = withRole('review').map((arg, at, all) => (all[at - 1] === '--jobs-per-week' ? '1' : arg));
  assert.equal((await owner.run([...setup, '--board', world.config.origin], [], false)).code, 0);
  await owner.joinOnly(world, [YES_BY_ITSELF, ANY]);
  const roles = (): string[] => owner.runs.map(({ work }) => work.lease.role);
  world.now += WEEK + DAY / 24;
  for (const done of [1, 2, 2]) {
    world.now += DAY / 6;
    const { text } = await timer.start();
    assert.equal(roles().length, done, text);
    // GitHub names the owner only now. So the first one was a job like any other, and the week is full.
    world.github.repo(REPO).owned_by_person = true;
  }
  assert.deepEqual(roles().toSorted(), ['correctness', 'security']);
  assert.ok(owner.history().every(({ alone }) => alone));
  const status = await owner.run(['status'], [], false);
  assert.match(status.text, /Jobs in the last seven days: 1 of at most 1/);
});

test('a project that the person was not told about takes nothing beyond their limit', async (t) => {
  const { world } = await reviewWaiting(t);
  world.github.repo(REPO).owned_by_person = true;
  const { person: owner, timer } = helper(t, world, 'acme');
  const setup = withRole('review').map((arg, at, all) => (all[at - 1] === '--jobs-per-week' ? '1' : arg));
  assert.equal((await owner.run([...setup, '--board', world.config.origin], [], false)).code, 0);
  let told = '';
  const whether: Answer = [
    YES_BY_ITSELF[0],
    (seen) => {
      told = seen;
      return '1';
    },
  ];
  await owner.joinOnly(world, [whether, ANY]);
  assert.match(told, /It does at most 1 job a week/);
  world.now += WEEK + DAY / 24;
  for (let look = 0; look < 3; look++) {
    world.now += DAY / 6;
    await timer.start();
  }
  if (!/in your own projects/.test(told)) assert.equal(owner.runs.length, 1);
});
