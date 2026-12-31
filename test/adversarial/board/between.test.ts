import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proofText } from '@invitedhands/github';
import { generateKey, type Work } from '@invitedhands/protocol';
import { LARGE, large, PATH, planned, start } from '../../../packages/board/test/planned.ts';
import {
  type Candidate,
  DAY,
  MINUTE,
  type Person,
  policyText,
  REPO,
  World,
  weeklyPolicy,
} from '../../../packages/board/test/world.ts';

/**
 * What happens between a look at GitHub and what the board writes afterwards. The scenes of `meanwhile.test.ts` are about
 * places and stops, these are about people who go, names that change hands, and rules that count persons.
 */

/** Once, as soon as this question has its answer and before the board can use it. */
function after(w: World, of: string, run: () => unknown, skip = 0): { ran: () => boolean } {
  const github = w.github as unknown as Record<string, (...rest: unknown[]) => Promise<unknown>>;
  const real = github[of]!;
  let left = skip;
  let ran = false;
  github[of] = async (...rest) => {
    const answer = structuredClone(await real.apply(github, rest));
    if (left-- > 0) return answer;
    github[of] = real;
    ran = true;
    await run();
    return answer;
  };
  return { ran: () => ran };
}
const revoke = (w: World, login: string) => w.admin({ action: 'revoke_owner', login });
const TWO = weeklyPolicy()
  .replace('per_week: 1', 'per_week: 9')
  .replace('[documentation]}', '[documentation], max_active: 5}');

/** Everything but the last review, which leads to the decision. */
async function beforeTheLast(w: World) {
  const candidate = await w.candidate();
  const people = await w.reviewers();
  const { correct, secure, tester } = people;
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  const work = await w.mustClaim(tester, ['test_run']);
  return { ...candidate, people, last: () => w.submitReview(tester, work) };
}

// ---------------------------------------------------------------- people who are kept out meanwhile

test('a reviewer or the author who is blocked while the decision is made does not count in it', async () => {
  for (const login of ['reviewer-secure', 'reviewer-tester', 'author1']) {
    const w = await World.create();
    const { task, last } = await beforeTheLast(w);
    const { ran } = after(w, 'read', () => revoke(w, login));
    await last();
    assert.ok(ran(), login);
    assert.notEqual(w.state(task), 'qualified', login);
    assert.deepEqual([w.count('evidence'), w.errors], [0, []], login);
  }
});

test('no permission when a reviewer or the author is blocked, or leaves, while it is written', async () => {
  const leave = (w: World, by: Person) => w.send(by.key, 'DELETE', '/v1/devices/me');
  for (const go of [
    (w: World, { people }: Awaited<ReturnType<World['qualified']>>) => revoke(w, people.secure.login),
    (w: World, { people }: Awaited<ReturnType<World['qualified']>>) => leave(w, people.secure),
    (w: World, { author }: Candidate) => revoke(w, author.login),
    (w: World, { author }: Candidate) => leave(w, author),
  ]) {
    const w = await World.create();
    const done = await w.qualified();
    const { ran } = after(w, 'read', () => go(w, done));
    const { status } = await w.release(done.author, done.task);
    assert.ok(ran());
    assert.notEqual(status, 200);
    assert.equal(w.driver.exec('SELECT COUNT(*) AS n FROM releases WHERE submitted_at IS NULL')[0]!.n, 0);
    assert.deepEqual(w.errors, []);
  }
});

test('whoever is blocked while GitHub shows the proof of the account is not connected', async () => {
  const w = await World.create();
  const { key } = await generateKey();
  const body = await w.enrolment('mallory', key);
  const { ran } = after(w, 'readGist', () => revoke(w, 'mallory'));
  assert.equal((await w.send(key, 'POST', '/v1/devices', body)).status, 403);
  assert.ok(ran());
  assert.equal(w.count('devices'), 0);
  assert.equal((await w.send(key, 'POST', '/v1/devices', body)).status, 403, 'and later neither');

  // The same a moment later, while GitHub shows what this person did before.
  const x = await World.create();
  const look = after(x, 'readPast', () => revoke(x, 'mallory'));
  const second = await x.enrolment('mallory', key);
  assert.equal((await x.send(key, 'POST', '/v1/devices', second)).status, 403);
  assert.ok(look.ran());
  assert.equal(x.count('devices'), 0);
});

test('one account has three computers at most, also when two ask at the same moment', async () => {
  const w = await World.create();
  await w.people('ann', 'ann');
  const [one, two] = [(await generateKey()).key, (await generateKey()).key];
  const first = await w.enrolment('ann', one);
  const proof = { kind: 'gist', gist_id: w.gist('ann', proofText(two.deviceId, w.config.origin)) };
  let other = 0;
  after(w, 'readGist', async () => {
    other = (await w.send(two, 'POST', '/v1/devices', { ...first, public_key: two.publicKey, proof })).status;
  });
  const { status } = await w.send(one, 'POST', '/v1/devices', first);
  assert.deepEqual([other, status, w.count('devices')], [200, 409, 3]);
});

// ---------------------------------------------------------------- rules that count persons

/** Two finished changes of one person, in a project that wants one a week from each. */
async function twoOfOne() {
  const w = await World.create({ policy: TWO });
  w.github.repo(REPO).files['AGENTS-CONTRIBUTING.md'] =
    '---\nversion: 1\nhelp_docs: {enabled: true, scope: "label:documentation", output: pr}\n' +
    'limits: {max_open_agent_contributions: 9, max_per_contributor_per_week: 1, cooldown_hours: 0}\n---\n\n# For agents\n';
  w.addIssue(2);
  const { author, task } = await w.candidate(1);
  const again = { ...author, key: (await w.person(author.login)).key };
  const work = await w.mustClaim(again, ['implementer'], { repositories: [REPO], issue: 2 });
  assert.equal((await w.submitCandidate(again, work, await w.changeset('TWO 2'))).status, 200);
  await approveBoth(w, [task, work.task_id]);
  return { w, both: [() => w.release(author, task), () => w.release(again, work.task_id)] as const };
}

async function approveBoth(w: World, tasks: string[]): Promise<void> {
  for (let n = 0; tasks.some((task) => w.state(task) !== 'qualified') && n < 6; n++)
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      const by = await w.person(`by-${n}-${role.replace('_', '-')}`);
      const { work } = await w.claim(by, [role], { repositories: [REPO] });
      if (work) assert.equal((await w.submitReview(by, work)).status, 200);
    }
  assert.deepEqual(
    tasks.map((task) => w.state(task)),
    ['qualified', 'qualified'],
  );
}

test('a limit for each person holds when that person asks for two permissions at the same moment', async () => {
  const one = await twoOfOne();
  const first = await one.both[0]();
  const second = await one.both[1]();
  assert.deepEqual([first.status, second.status], [200, 409], 'control: one after the other');
  assert.match(JSON.stringify(second.body), /per person per week/);

  const { w, both } = await twoOfOne();
  const answers = await Promise.all(both.map((ask) => ask()));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(w.count('releases'), 1);
});

// ---------------------------------------------------------------- a name that changes hands

/** A stranger makes a project with the name that the first one gave up. It looks the same. */
function taken(w: World, id = 666): void {
  w.github.numbers.set('acme', id);
  w.addRepo(REPO, policyText());
  w.github.repo(REPO).owned_by_person = true;
  w.addIssue(1);
}
const HOLE = {
  severity: 'high',
  category: 'data_exposure',
  path: 'src/auth.js',
  line: null,
  summary: 'The old project sends its token to everybody.',
} as const;
const OWN = { ...HOLE, path: 'docs/guide.md', summary: 'The second line is wrong.' };
const FAILS = { verdict: 'fail' as const, findings: [HOLE, OWN] };
const privately = (w: World, by: Person) => w.send(by.key, 'GET', '/v1/repos/acme/widgets/private');

test('a review that began before a name changed hands leaves no note for whoever has the name now', async () => {
  for (const seen of ['before', 'while the review is claimed', 'after'] as const) {
    const w = await World.create();
    w.github.repo(REPO).owned_by_person = true;
    const { task } = await w.candidate();
    const secure = await w.person('secure');
    const look = async () => {
      w.now += 11 * MINUTE;
      await w.claim(await w.person('zoe'), ['implementer']);
    };
    let work: Work | null = null;
    if (seen === 'while the review is claimed') {
      w.now += 11 * MINUTE;
      const { ran } = after(w, 'read', async () => {
        taken(w);
        await look();
      });
      work = (await w.claim(secure, ['security'], { repositories: [REPO] })).work;
      assert.ok(ran());
    } else {
      work = await w.mustClaim(secure, ['security']);
      taken(w);
      if (seen === 'before') await look();
    }
    if (work)
      assert.equal((await w.submitReview(secure, work, FAILS)).status, seen === 'after' ? 200 : 410, seen);
    const thief = await w.person('acme');
    if (seen === 'after') {
      assert.equal(w.count('private_notes'), 1, 'control: nobody has looked yet');
      assert.equal((await privately(w, thief)).status, 404);
      await look();
    }
    const { status, body } = await privately(w, thief);
    assert.equal(status, 404, `${seen}: ${JSON.stringify(body)}`);
    assert.equal(w.count('private_notes'), 0, seen);
    assert.equal(w.state(task), 'cancelled', seen);
    assert.deepEqual(w.errors, [], seen);
  }
});

test('a name that changes hands while its new owner asks for the notes shows nothing of the old project', async () => {
  for (const question of ['read', 'approvalFacts'] as const) {
    const w = await World.create();
    w.github.repo(REPO).owned_by_person = true;
    const thief = await w.person('acme');
    await w.candidate();
    const secure = await w.person('secure');
    await w.submitReview(secure, await w.mustClaim(secure, ['security']), FAILS);
    assert.equal(w.count('private_notes'), 1, 'control');
    // One of the two answers is still about the old project. The person has a say in the new one only.
    w.github.repo(REPO).owned_by_person = false;
    w.github.repo(REPO).collaborators = [];
    after(w, question, () => taken(w));
    const { status } = await privately(w, thief);
    assert.equal(status, 404, question);
  }
});

// ---------------------------------------------------------------- answers that are older than what is stored

test('an answer about the pull requests from before a push does not end the check of the new commit', async () => {
  const w = await World.create({
    policy: policyText('checks: {}\n'),
    webhook_secret: 'webhook-secret',
  });
  await w.addPull(9);
  const carol = await w.person('carol');
  await w.register(carol);
  assert.ok((await w.claim(carol, ['correctness'], { repositories: [REPO] })).work, 'control');
  let task = '';
  w.now += 11 * MINUTE;
  const { ran } = after(w, 'pullRequestStates', async () => {
    // The author pushes, and the maintainer asks again.
    const head_commit = 'f'.repeat(40);
    const label_events = [{ label: 'ai-check-welcome', actor: 'maintainer', at: w.now }];
    const pushed = { 'docs/guide.md': 'one\nTWO again\nthree\n' };
    await w.addPull(9, { head_commit, after: pushed, snapshot: { label_events } as never });
    await w.event(9);
    const { work } = await w.claim(await w.person('dan'), ['correctness'], { repositories: [REPO] });
    task = work?.task_id ?? '';
  });
  assert.equal((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).status, 200);
  assert.ok(ran() && task !== '', 'control: the new commit has its own check');
  assert.equal(w.state(task), 'independent_review');
});

test('a look at an issue from before a new plan does not call the new plan outdated', async () => {
  const w = await start();
  await planned(w);
  const outdated = async () =>
    (await w.send<{ outdated: boolean }>(null, 'GET', `${PATH}/${LARGE}`)).body.outdated;
  assert.equal(await outdated(), false, 'control');
  // The maintainer writes more, asks again, and the new plan is finished in the moment of the look.
  w.now += DAY;
  large(w, LARGE, {
    body: `${w.issue(LARGE).body}\nAnd the pictures, too.`,
    label_events: [{ label: w.issue(LARGE).labels[0]!, actor: 'maintainer', at: w.now }],
  });
  const { ran } = after(w, 'read', async () => {
    w.now += 11 * MINUTE;
    await planned(w, ['nora', 'omar', 'pia']);
  });
  await outdated();
  assert.ok(ran());
  assert.equal(await outdated(), false, 'the plan was written for what the issue says');
});
