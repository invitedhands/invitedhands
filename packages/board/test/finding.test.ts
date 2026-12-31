import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { UpstreamError } from '@invitedhands/github';
import { POLICY_PATH, type RepoEntry } from '@invitedhands/protocol';
import { chosen } from '../src/finding.ts';
import { LIMITS, LOOK_AROUND } from '../src/limits.ts';
import { DAY, HOUR, MINUTE, policyText, REPO, START, World, type WorldOptions } from './world.ts';

/** Projects are found by their label at GitHub, without anybody registering them. GitHub is made up. */

const looking = (over: WorldOptions = {}): Promise<World> => World.create({ find_projects: true, ...over });
const YEARS = 365 * DAY;

/** A project with one labelled issue. */
function project(
  w: World,
  ref: typeof REPO,
  { since = START - 5 * YEARS, policy = policyText() } = {},
): typeof REPO {
  w.addRepo(ref, policy);
  w.github.repo(ref).owner_since = since;
  w.addIssue(1, { created_at: START - DAY }, ref);
  return ref;
}
/** So many scheduled runs. */
async function runs(w: World, count: number): Promise<void> {
  for (let n = 0; n < count; n++) {
    w.now += 5 * MINUTE;
    await w.service.lookAround();
  }
}
const listed = async (w: World): Promise<string[]> => {
  w.now += LIMITS.listRefreshMs;
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  return body.repositories.map(({ owner, name }) => `${owner}/${name}`).sort();
};

test('a project with the label and the policy is found, and people can work on it', async () => {
  const w = await looking();
  assert.deepEqual(await listed(w), []);
  await runs(w, 1);
  assert.deepEqual(await listed(w), ['acme/widgets']);
  assert.equal((await w.mustClaim(await w.person('ann'), ['implementer'])).task.issue.number, 1);
});

test('a project that has the label only on a pull request is found too', async () => {
  const w = await looking();
  const ref = { owner: 'beta', name: 'checks' };
  w.addRepo(ref, policyText('tasks: {types: []}\nchecks: {}\n'));
  await w.addPull(7, {}, 'main', ref);
  await runs(w, 4);
  assert.deepEqual(await listed(w), ['acme/widgets', 'beta/checks']);
});

test('without the switch, on a simulated board and in a pause nobody searches', async () => {
  for (const over of [{ find_projects: false }, { simulated: true }] satisfies WorldOptions[]) {
    const w = await looking(over);
    await runs(w, 4);
    assert.equal(w.github.calls, 0);
  }
  const w = await looking();
  await w.admin({ action: 'kill_switch', work: false, releases: true });
  await runs(w, 4);
  assert.equal(w.github.calls, 0);
});

test('a board with an address on this computer never searches, unless somebody says so with a word of its own', async () => {
  for (const origin of [
    'http://127.0.0.1:8787',
    'http://localhost:8787',
    'https://localhost',
    'http://[::1]:1',
  ]) {
    const w = await looking({ origin });
    await runs(w, 4);
    assert.equal(w.github.calls, 0, origin);
    const asked = await looking({ origin, find_projects_locally: true });
    await runs(asked, 1);
    assert.ok(asked.github.calls > 0, origin);
    assert.deepEqual(await listed(asked), ['acme/widgets']);
  }
  const w = await looking({ find_projects: false, find_projects_locally: true });
  await runs(w, 4);
  assert.equal(w.github.calls, 0, 'it only adds to the usual switch');
});

test('a label without a policy that asks for volunteers means nothing, and is not looked at again', async () => {
  const w = await looking();
  delete w.github.repo(REPO).files[POLICY_PATH];
  project(w, { owner: 'closed', name: 'r' }, { policy: 'version: 1\nenabled: false\n' });
  project(w, { owner: 'broken', name: 'r' }, { policy: 'version: 99\n' });
  project(w, { owner: 'alone', name: 'r' }, { policy: policyText('tasks: {types: []}\nwatch: true\n') });
  await runs(w, 8);
  assert.deepEqual(await listed(w), []);
  const { calls } = w.github;
  await runs(w, 6);
  assert.equal(w.github.calls - calls, 6, 'one search in each run, and nothing else');

  // A week later each of them gets another look.
  w.now += LIMITS.finding.forgetMs;
  await runs(w, 8);
  assert.ok(w.github.calls - calls > 6 + 8);
});

test('a policy that was repaired is read with the next search, and nobody gets more looks by changing it', async () => {
  const w = await looking();
  const { files } = w.github.repo(REPO);
  files[POLICY_PATH] = 'version: 99\n';
  await runs(w, 4);
  assert.deepEqual(await listed(w), []);
  files[POLICY_PATH] = policyText();
  await runs(w, 4);
  assert.deepEqual(await listed(w), ['acme/widgets']);

  const restless = project(w, { owner: 'restless', name: 'r' }, { policy: 'version: 99\n' });
  const { calls } = w.github;
  for (let n = 0; n < 12; n++) {
    w.github.repo(restless).files[POLICY_PATH] = `version: ${100 + n}\n`;
    await runs(w, 1);
  }
  assert.equal(
    w.github.calls - calls,
    12 + LIMITS.finding.perOwner,
    'one request for each search and each look',
  );
});

test('it searches once in five minutes, however often it is started', async () => {
  const w = await looking();
  await Promise.all([1, 2, 3].map(() => w.service.lookAround()));
  const { calls } = w.github;
  await w.service.lookAround();
  assert.equal(w.github.calls, calls);
  w.now += 5 * MINUTE;
  await w.service.lookAround();
  assert.ok(w.github.calls > calls);
});

test('one that cannot be read does not stop the others, and comes again a day later', async () => {
  const w = await looking();
  project(w, { owner: 'beta', name: 'r' });
  const read = w.github.read.bind(w.github);
  let isDown = true;
  w.github.read = async (request) => {
    if (isDown && request.owner === 'acme') throw new UpstreamError('GitHub did not answer');
    return read(request);
  };
  await runs(w, 2);
  assert.deepEqual(await listed(w), ['beta/r']);
  isDown = false;
  await runs(w, 2);
  assert.deepEqual(await listed(w), ['beta/r']);
  w.now += DAY;
  await runs(w, 2);
  assert.deepEqual(await listed(w), ['acme/widgets', 'beta/r']);
});

test('a project that the operator has blocked is not found again', async () => {
  const w = await looking();
  await runs(w, 1);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  const { calls } = w.github;
  await runs(w, 4);
  assert.equal(w.github.calls - calls, 4);
  assert.deepEqual(await listed(w), []);
});

test('thousands of made-up projects do not keep a real one out', async () => {
  const w = await looking();
  // Every page is full of them: their issues are the newest and the oldest.
  for (let n = 0; n < 600; n++) {
    const ref = { owner: `made-up-${n % 300}`, name: `r${n}` };
    project(w, ref, { since: START - DAY });
    w.addIssue(1, { created_at: n % 2 ? START - 2 * DAY + n : START + n }, ref);
  }
  await runs(w, 48);
  const found = await listed(w);
  assert.ok(found.includes('acme/widgets'), 'found within four hours');
  assert.ok(found.length > 10, 'control: the made-up ones are found too');
});

test('one owner gets a few looks in a week, however many projects are there', async () => {
  const w = await looking();
  for (let n = 0; n < 50; n++) project(w, { owner: 'many', name: `r${n}` });
  await runs(w, 60);
  const found = await listed(w);
  assert.equal(found.filter((name) => name.startsWith('many/')).length, LIMITS.finding.perOwner);
  assert.ok(found.includes('acme/widgets'));
});

test('every second place goes to the oldest owner, and the others to anybody', () => {
  const found = Array.from({ length: 40 }, (_, n) => ({
    owner: `o${n}`,
    name: 'r',
    owner_since: n,
    policy: 'b'.repeat(40),
  }));
  const others = found.map((one) => ({ ...one, owner: 'O7', name: `${one.name}2`, owner_since: 7 }));
  const often = [...found, ...others];
  const owners = Array.from({ length: 400 }, () => chosen(often, false)!.owner.toLowerCase());
  assert.ok(new Set(owners).size > 30);
  assert.ok(owners.filter((owner) => owner === 'o7').length < 40, 'many projects give nobody more places');
  assert.equal(chosen(often, true)!.owner, 'o0');
  assert.equal(chosen([], true), undefined);
});

test('what is noted about looks goes away again', async () => {
  const w = await looking();
  delete w.github.repo(REPO).files[POLICY_PATH];
  project(w, { owner: 'closed', name: 'r' }, { policy: 'version: 1\nenabled: false\n' });
  const noted = () => w.driver.exec('SELECT key FROM looked_for').length;
  await runs(w, 1);
  assert.equal(noted(), 1);
  w.now += LIMITS.finding.forgetMs + HOUR;
  await w.service.maintain();
  assert.equal(noted(), 0);
});

test('our own board looks around, in the second of its two scheduled runs', async () => {
  const config = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const [, crons] = /"crons": (\[.*?\])/.exec(config)!;
  assert.deepEqual(JSON.parse(crons!), ['*/15 * * * *', LOOK_AROUND]);
  assert.match(config, /"BOARD_FIND_PROJECTS": "true"/, 'our guide promises it');
});
