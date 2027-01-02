import assert from 'node:assert/strict';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { digestOf, taskDigest } from '@invitedhands/protocol';
import { MOST_OWN } from '../../src/flow/last-look.ts';
import { NoticeStore } from '../../src/state/notices.ts';
import { helper } from './by-itself.ts';
import {
  type Answer,
  contribute,
  FORM_OFFER,
  INIT,
  othersAgree,
  Person,
  type PersonOptions,
  put,
  REPO,
  World,
  withRole,
  withTests,
  YES,
} from './helpers.ts';

/** The final check: who gets it, that it needs no choice of its own, and what it costs in somebody's own project. */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const POLICY = withTests('test_profile: node-test, trusted_reviewers: [acme, noor]');
const options = (world: World): PersonOptions => ({ fetch: world.fetch, now: () => world.now });

/** Everything but the final check is done. */
async function finishedByOthers(t: TestContext) {
  const world = await World.create();
  world.addProject(REPO, POLICY);
  world.addIssue(1);
  const author = await new Person(t, 'author', options(world)).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await contribute(author, 'implementer');
  await othersAgree(t, world, options(world));
  return { world, author };
}

/** Reviews, and added the project. Nothing else was asked. */
async function trusted(t: TestContext, world: World, login: string, more?: PersonOptions): Promise<Person> {
  const person = await new Person(t, login, more ?? options(world)).join(world);
  await person.run(['projects', 'add', 'acme/widgets']);
  return person;
}
const usedUp = (person: Person, now: number, own: number[] = []): string =>
  put(person.paths.ledger, `${JSON.stringify({ version: 1, starts: [now, now, now], own })}\n`);
const jobs = async (person: Person): Promise<string> =>
  /Jobs in the last seven days: .*/.exec((await person.run(['status'], [], false)).text)![0];

test('the owner of a project makes the final check with one yes, and their weekly limit does not notice', async (t) => {
  const { world, author } = await finishedByOthers(t);
  const waits = await author.run(['status'], [], false);
  assert.match(waits.text, /Everything else has passed\. It waits for the final check by somebody/);
  const owner = await trusted(t, world, 'acme');
  usedUp(owner, world.now);
  assert.match(
    (await owner.run(['work', '--role', 'correctness'])).text,
    /Your weekly limit is reached: 3 of 3/,
  );

  const [start, send] = YES as [Answer, Answer];
  const { code, text } = await owner.run(
    ['work'],
    [
      [
        /jobs for this week are done[\s\S]*make the final check of a change[\s\S]*does not count against/,
        start[1],
      ],
      send,
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /nothing is missing any more and its author can open the pull request/);
  const [run] = owner.runs;
  assert.equal(run!.work.lease.role, 'final');
  assert.ok(run!.options.config.roles.includes('final'), 'the runner asks for that');
  assert.ok(!owner.config().roles.includes('final'), 'nothing was added to the settings');
  assert.match(await jobs(owner), /: 3 of at most 3/);
  assert.match((await author.run(['status'], [], false)).text, /ready, others checked it and agree/);
});

/** Writes a policy with "Only me" in their copy of the project, as the setup suggests it. */
async function writesPolicy(
  person: Person,
  remotes: Record<string, string> = { origin: 'acme/widgets' },
): Promise<void> {
  const repo = path.join(person.home, 'widgets');
  const lines = Object.entries(remotes).map(
    ([name, at]) => `[remote "${name}"]\n\turl = https://github.com/${at}.git\n`,
  );
  put(path.join(repo, '.git/config'), lines.join(''));
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      [/What would you like\?/, '3'],
      [/What kind of work\?/, '1'],
      [/really be sent to you\?/, { pick: /Yes, send it/ }],
      [/How much may reach you\?/, ''],
      [/Whose AI makes the final check/, ''],
      [/Whose AI does the security review/, ''],
      [/What now/, { pick: /Save to my project/ }],
      [FORM_OFFER, { pick: /No, thanks/ }],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /To make the final check yourself, set up this program[\s\S]*invitedhands work/);
}

test('whoever wrote themselves into the policy finds the final check with "work" alone, whomever they help', async (t) => {
  const { world } = await finishedByOthers(t);
  // Two who never added the project: one helps wherever it is needed, and one chose no project at all.
  for (const only_chosen of [false, true]) {
    const owner = await new Person(t, 'acme', options(world)).join(world);
    if (only_chosen) await owner.run([...INIT, '--only-my-projects'], [], false);
    await writesPolicy(owner);
    const { text } = await owner.run(['work'], [[/make the final check of a change/, 'no']]);
    assert.match(text, /Looking first whether a check waits for you in: acme\/widgets\.[\s\S]*final check/);
    assert.equal(owner.runs.length, 0);
    world.now += HOUR;
  }
  const owner = await new Person(t, 'acme', options(world)).join(world);
  await writesPolicy(owner);
  const { code, text } = await owner.run(['work'], YES);
  assert.equal(code, 0, text);
  assert.equal(owner.runs[0]!.work.lease.role, 'final');
  assert.match(await jobs(owner), /: 0 of at most 3/);
  // Afterwards it goes on as for everybody else.
  assert.match(
    (await owner.run(['work'])).text,
    /Looking first[\s\S]*Asking for one job, wherever help is needed\.[\s\S]*There is no job for you/,
  );
  // Their week is full, and a check in the project of somebody else is no exception to that.
  usedUp(owner, world.now);
  assert.match((await owner.run(['work'])).text, /jobs for this week are done[\s\S]*There is no job/);
});

test('a no to a check of their own lets everything else go first for an hour', async (t) => {
  const { world, author } = await finishedByOthers(t);
  const other = { owner: 'octo', name: 'tools' };
  world.addProject(other, POLICY);
  world.addIssue(5, other);
  await author.run(['projects', 'register', 'octo/tools']);
  const owner = await new Person(t, 'acme', options(world)).join(world);
  await writesPolicy(owner);
  const offered = async (what: RegExp): Promise<string> => (await owner.run(['work'], [[what, 'no']])).text;
  await offered(
    /acme\/widgets[\s\S]*make the final check of a change[\s\S]*If you say no, it waits for you and for whoever/,
  );
  const next = await offered(/octo\/tools[\s\S]*Do this job now/);
  assert.match(next, /You said no to a check of your own a short time ago, so for an hour everything else/);
  assert.doesNotMatch(next, /Looking first/);

  // When nothing else is there, their own one comes again.
  world.github.repo(other).issues.clear();
  await offered(/There is no job|Looking first[\s\S]*make the final check of a change/);
  world.now += 2 * HOUR;
  assert.doesNotMatch(await offered(/make the final check/), /You said no to a check/);

  // Every no counts, also to the same check. Three in a day are enough, so this goes on the next day.
  world.now += DAY;
  // Whoever helps nobody else has no other work, and is never asked for one from anywhere.
  await owner.run([...INIT, '--only-my-projects'], [], false);
  await offered(/make the final check/);
  world.requests.length = 0;
  await offered(/make the final check/);
  const claims = world.requests.filter(({ path: at }) => at === '/v1/claims');
  assert.deepEqual(
    claims.map(({ body }) => (JSON.parse(body) as { repositories: unknown }).repositories),
    [[REPO]],
  );
});

test('whoever works in a copy finds the check of the project itself', async (t) => {
  const { world } = await finishedByOthers(t);
  const owner = await new Person(t, 'acme', options(world)).join(world);
  await writesPolicy(owner, { origin: 'mona-copies/widgets', upstream: 'acme/widgets' });
  const { text } = await owner.run(['work'], [[/make the final check of a change/, 'no']]);
  assert.match(text, /Looking first whether a check waits for you in: mona-copies\/widgets, acme\/widgets\./);
});

test('in the project of somebody else it counts, and nobody gets it who did not add the project', async (t) => {
  const { world } = await finishedByOthers(t);
  const noor = await new Person(t, 'noor', options(world)).join(world);
  const nothing = await noor.run(['work'], [], true);
  assert.match(nothing.text, /There is no job for you right now/);
  assert.match(
    (await noor.run(['work', '--role', 'final'])).text,
    /only for projects that you added yourself[\s\S]*projects add/,
  );
  await noor.run(['projects', 'add', 'acme/widgets']);
  usedUp(noor, world.now);
  assert.match((await noor.run(['work'])).text, /Your weekly limit is reached/);
  world.now += 8 * 24 * HOUR;
  const { code, text } = await noor.run(['work', '--role', 'final'], YES);
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, /does not count against/);
  assert.match(await jobs(noor), /: 1 of at most 3/);
});

test('a limit of nothing means nothing, also in an own project', async (t) => {
  const { world } = await finishedByOthers(t);
  const owner = await trusted(t, world, 'acme');
  const none = INIT.map((arg, index) => (INIT[index - 1] === '--jobs-per-week' ? '0' : arg));
  await owner.run(none, [], false);
  assert.equal(owner.config().budget.max_jobs_per_week, 0);
  assert.match((await owner.run(['work'])).text, /Your weekly limit is reached: 0 of 0/);
  assert.equal(owner.runs.length, 0);
});

/** One change waits for its reviews, and the policy names the owner for the security review. */
async function waitsForSecurity(t: TestContext) {
  const world = await World.create();
  world.addProject(REPO, withTests('test_profile: docs-only, security_reviewers: [acme]'));
  world.addIssue(1);
  const author = await new Person(t, 'author', options(world)).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await contribute(author, 'implementer');
  return world;
}

test('the owner named for the security review gets it without a click, also when the week is done, and nobody else does', async (t) => {
  const world = await waitsForSecurity(t);
  const ada = await trusted(t, world, 'ada');
  const first = await trusted(t, world, 'acme');
  const asked = await first.run(['work', '--role', 'security'], [[/Do this job now/, 'no']]);
  assert.match(asked.text, /named you for this\.[\s\S]*If you say no, it waits for you and for whoever else/);
  assert.match((await ada.run(['work', '--role', 'security'])).text, /There is no job for you right now/);

  const { person: owner, timer } = helper(t, world, 'acme');
  await owner.join(world, withRole('review'), [
    [/Should this computer help by itself/, { pick: /No, ask me/ }],
  ]);
  await owner.run(['projects', 'add', 'acme/widgets']);
  const { code, text } = await owner.run(
    ['schedule', 'on'],
    [
      [/help by itself\?/, { pick: /Yes, help by itself/ }],
      [/Which projects may it help/, { pick: /Only the ones that I chose/ }],
    ],
  );
  assert.equal(code, 0, text);
  usedUp(owner, world.now);
  await timer.start();
  assert.deepEqual(
    owner.runs.map(({ work }) => work.lease.role),
    ['security'],
  );
  assert.match(await jobs(owner), /: 3 of at most 3/);
  const offered = await ada.run(['work'], [[/review a change for mistakes[\s\S]*Do this job now/, 'no']]);
  assert.equal(offered.code, 5, offered.text);
});

/** A service that hands out the security review as if the policy named these people for it, with numbers that fit. */
const liesAbout =
  (world: World, names: string[] | undefined): typeof fetch =>
  async (input, init) => {
    const answer = await world.fetch(input, init);
    if (!String(input instanceof Request ? input.url : input).endsWith('/v1/claims')) return answer;
    const body = await answer.json();
    if (body.work) {
      const { task } = body.work;
      task.policy.quality.security_reviewers = names;
      task.policy = JSON.parse(JSON.stringify(task.policy));
      task.policy_digest = await digestOf(task.policy);
      body.work.task_digest = await taskDigest(task);
    }
    return Response.json(body, { status: answer.status, headers: answer.headers });
  };

test('a security review that the project gives to others is refused, whatever the service says', async (t) => {
  const world = await waitsForSecurity(t);
  const owner = await trusted(t, world, 'acme', { ...options(world), fetch: liesAbout(world, ['eve']) });
  const { text } = await owner.run(['work', '--role', 'security'], [], true);
  assert.match(text, /The offer was refused, because the project does not name you for the security review/);
  assert.equal(owner.runs.length, 0);
});

test('when the week is done, a review that anybody could do is given back', async (t) => {
  const world = await waitsForSecurity(t);
  const owner = await trusted(t, world, 'acme', { ...options(world), fetch: liesAbout(world, undefined) });
  usedUp(owner, world.now);
  const { text } = await owner.run(['work'], [], true);
  assert.match(text, /The offer was refused, because this project gives it to anybody/);
  assert.equal(owner.runs.length, 0);
});

test('a project that names nobody cannot hand out a final check, whatever the service says', async (t) => {
  const { world } = await finishedByOthers(t);
  const lies: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    if (!String(input instanceof Request ? input.url : input).endsWith('/v1/claims')) return answer;
    const body = await answer.json();
    if (body.work) body.work.task.policy.quality.trusted_reviewers = ['somebody-else'];
    return Response.json(body, { status: answer.status, headers: answer.headers });
  };
  const owner = await trusted(t, world, 'acme', { ...options(world), fetch: lies });
  const { text } = await owner.run(['work'], [], true);
  assert.match(text, /The offer was refused, because/);
  assert.equal(owner.runs.length, 0);
});

test('in the background it needs no click, goes on when the week is done, and still has an end', async (t) => {
  const { world, author } = await finishedByOthers(t);
  const { person: owner, timer } = helper(t, world, 'acme');
  await owner.join(world, withRole('review,write'), [
    [/Should this computer help by itself/, { pick: /No, ask me/ }],
  ]);
  await owner.run(['projects', 'add', 'acme/widgets']);
  const { code, text } = await owner.run(
    ['schedule', 'on'],
    [
      [
        /at most 3 jobs a week[\s\S]*Only checks in your own projects come on top of that[\s\S]*the security review and the final check if your policy names you for them\. At most 25 a week, in acme\/widgets[\s\S]*help by itself\?/,
        { pick: /Yes, help by itself/ },
      ],
      [/Which projects may it help/, { pick: /Only the ones that I chose/ }],
    ],
  );
  assert.equal(code, 0, text);
  const said = () => new NoticeStore(owner.paths).load().background.said;

  // The short yes of the setup does not name these checks, so it does not cover them.
  const asked = owner.config();
  const { consent } = asked;
  put(owner.paths.config, JSON.stringify({ ...asked, consent: { ...consent, own_checks: null } }));
  usedUp(owner, world.now);
  await timer.start();
  assert.deepEqual([owner.runs.length, said()], [0, 'The jobs for this week are done.']);
  put(owner.paths.config, JSON.stringify(asked));

  world.now += 4 * HOUR;
  usedUp(owner, world.now, Array(MOST_OWN).fill(world.now));
  await timer.start();
  assert.equal(owner.runs.length, 0);
  assert.equal(said(), 'The jobs for this week are done.');

  world.now += 4 * HOUR;
  usedUp(owner, world.now);
  await timer.start();
  assert.deepEqual(
    owner.runs.map(({ work, options: { attended } }) => [work.lease.role, attended]),
    [['final', false]],
  );
  assert.match((await author.run(['status'], [], false)).text, /ready, others checked it and agree/);
  world.now += 4 * HOUR;
  await timer.start();
  assert.equal(owner.runs.length, 1);
  assert.equal(said(), 'The jobs for this week are done.');
});
