import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../src/index.ts';
import { PLACES } from '../src/sample.ts';
import { DAY, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/** Who gets help when nobody named a project: every person who asks has the same chance, however many projects they add. */

const MANY = policyText('tasks: {types: [documentation], max_active: 9}\n').replace(
  'per_week: 1',
  'per_week: 9',
);
const ONLY_NEW = /^This account gave back two jobs from there today\./;

const project = (owner: string) => ({ owner, name: 'things' });

/** Projects with two issues each. `labeller` put the labels on, otherwise somebody of each owner. */
async function add(w: World, by: Person, owners: string[], labeller?: string): Promise<void> {
  for (const [index, owner] of owners.entries()) {
    const ref = project(owner);
    w.addRepo(ref, MANY);
    for (const number of [1, 2]) w.addIssue(number, {}, ref);
    if (labeller !== undefined) {
      w.github.repo(ref).collaborators.push(labeller);
      for (const number of [1, 2]) w.issue(number, ref).label_events[0]!.actor = labeller;
    }
    await w.register(by, ref);
    if (index % 25 === 24) w.now += 11 * MINUTE;
  }
}
const names = (prefix: string, length: number) => Array.from({ length }, (_, n) => `${prefix}${n}`);

/** The world without its own project, so that only the ones of the test are there. */
async function empty(): Promise<{ w: World; by: Person }> {
  const w = await World.create({ policy: 'version: 1\nenabled: false\n' });
  return { w, by: await w.person('founder') };
}

/** How often each owner comes first. The board only plans here and hands out nothing. */
async function shares(w: World, tries = 300): Promise<Map<string, number>> {
  const { key } = await w.person(`asks-${w.now}`);
  const first = new Map<string, number>();
  for (let at = 0; at < tries; at++) {
    if (at % 30 === 0) w.now += 11 * MINUTE;
    const plan = w.store.planClaim(
      { device_id: key.deviceId, nonce: `n${at}`, created: w.now / 1000 },
      { roles: ['implementer'], repositories: [], profiles: ['docs-only'] },
    );
    assert.equal(plan.kind, 'implement');
    if (plan.kind !== 'implement') continue;
    const { owner } = plan.options[0]!;
    first.set(owner, (first.get(owner) ?? 0) + 1 / tries);
  }
  return first;
}
const shareOf = (all: Map<string, number>, prefix: string): number =>
  [...all].reduce((sum, [owner, share]) => sum + (owner.startsWith(prefix) ? share : 0), 0);
const settle = (w: World, ...owners: string[]) => {
  for (const owner of owners)
    w.driver.exec(
      'UPDATE repositories SET place = place - ? WHERE owner = ? AND place >= ?',
      PLACES,
      owner,
      PLACES,
    );
};
const newOnes = (w: World): string[] =>
  w.driver
    .exec('SELECT owner FROM repositories WHERE place >= ? ORDER BY owner', PLACES)
    .map((row) => String(row.owner));

test('many organizations of one person get one share, as soon as we know who put the labels on', async () => {
  const { w, by } = await empty();
  await add(w, by, ['honest', 'other']);
  await add(w, by, names('many', 20), 'mallory');
  const before = shareOf(await shares(w), 'many');
  assert.ok(before > 0.7, `control: an organization costs nothing, ${before}`);

  // The first look at one of their issues tells it, see the next test.
  for (const { owner } of w.driver.exec("SELECT owner FROM repositories WHERE owner LIKE 'many%'"))
    w.store.noteAsker(`${owner}/things`, 'mallory');
  const after = shareOf(await shares(w), 'many');
  assert.ok(after > 0.2 && after < 0.45, `one person of three gets ${after}`);
});

test('a project that turns out to be of somebody with other projects waits until nobody else does', async () => {
  const { w, by } = await empty();
  await add(w, by, ['many0', 'many1'], 'mallory');
  w.store.noteAsker('many0/things', 'mallory');
  // Nothing is left there, so only the second one and the honest one can be found.
  for (const number of [1, 2]) w.issue(number, project('many0')).labels = [];
  await add(w, by, ['honest']);
  const [unknown] = w.driver.exec("SELECT place FROM repositories WHERE owner = 'many1'");
  for (let n = 0; n < 2; n++) {
    const work = await w.mustClaim(await w.person(`ann${n}`), ['implementer']);
    assert.equal(work.task.repository.owner, 'honest', 'whichever of the two was looked at first');
    const reserved = w.driver.exec("SELECT number FROM issues WHERE repo = 'many1/things' AND look_at > 0");
    assert.deepEqual(reserved, [], 'nothing of the other one stays reserved');
    w.driver.exec(
      "UPDATE repositories SET asked_by = NULL, place = ? WHERE owner = 'many1'",
      Number(unknown!.place),
    );
  }
  const last = await w.mustClaim(await w.person('ben'), ['implementer']);
  assert.equal(last.task.repository.owner, 'many1', 'control: it is not left out');
});

test('with few people on the board, a claim looks at all projects of each', async () => {
  const { w, by } = await empty();
  await add(w, by, names('many', 8), 'mallory');
  for (const owner of names('many', 8)) w.store.noteAsker(`${owner}/things`, 'mallory');
  // Only one of them has something for this volunteer.
  w.driver.exec(
    "UPDATE repositories SET quiet_until = ?1, refresh_at = ?1 WHERE owner <> 'many5'",
    w.now + DAY,
  );
  for (let n = 0; n < 2; n++)
    assert.equal(
      (await w.mustClaim(await w.person(`ann${n}`), ['implementer'])).task.repository.owner,
      'many5',
    );
});

test('a labelled pull request tells as well who asks', async () => {
  const { w, by } = await empty();
  for (const owner of ['many0', 'many1']) {
    const ref = project(owner);
    w.addRepo(ref, `${MANY}checks: {max_active: 9}\n`);
    w.github.repo(ref).collaborators.push('mallory');
    const label_events = [{ label: 'ai-check-welcome', actor: 'mallory', at: w.now }];
    await w.addPull(7, { snapshot: { label_events } as never }, 'main', ref);
    await w.register(by, ref);
    await w.mustClaim(await w.person(`for-${owner}`), ['security'], { repositories: [ref] });
  }
  const rows = w.driver.exec('SELECT asked_by, place FROM repositories WHERE asked_by IS NOT NULL');
  assert.deepEqual(
    rows.map(({ asked_by }) => asked_by),
    ['mallory', 'mallory'],
  );
  assert.equal(rows[0]!.place, rows[1]!.place, 'they take turns with each other');
});

test('all new projects together get one job in five while others wait', async () => {
  const { w, by } = await empty();
  await add(w, by, ['settled-a', 'settled-b']);
  await add(w, by, names('new', 60));
  settle(w, 'settled-a', 'settled-b');
  const share = shareOf(await shares(w, 400), 'new');
  assert.ok(share > 0.1 && share < 0.28, `the new ones get ${share}`);
  for (const owner of ['settled-a', 'settled-b'])
    for (const number of [1, 2]) w.issue(number, project(owner)).labels = [];
  for (const owner of ['settled-a', 'settled-b']) await w.register(by, project(owner));
  assert.ok(shareOf(await shares(w, 20), 'new') > 0.99, 'and all of it when nobody else waits');
});

test('a project is new for thirty days and until two others finished something there', async () => {
  const w = await World.create({ policy: MANY });
  for (const number of [2, 3]) w.addIssue(number);
  const again = async () => {
    w.now += 11 * MINUTE;
    await w.register(await w.person(`looks-${w.now}`));
    return newOnes(w);
  };
  await w.candidate(1, 'ann');
  assert.equal((await w.claim(await w.person('zed'), ['implementer'])).work !== null, true);
  w.now += 31 * DAY;
  assert.deepEqual(await again(), ['acme'], 'time and one person are not enough');
  await w.candidate(3, 'ann');
  assert.deepEqual(await again(), ['acme'], 'the same person again does not count');
  w.addIssue(4);
  await w.candidate(4, 'ben');
  assert.deepEqual(await again(), []);
});

test('a project where nobody ever put a label on stays among the new ones', async () => {
  const w = await World.create({ policy: MANY });
  for (const number of [2, 3]) w.addIssue(number);
  await w.candidate(1, 'ann');
  await w.candidate(2, 'ben');
  const asked = 'UPDATE repositories SET asked_by = ?';
  w.driver.exec(asked, null);
  w.now += 31 * DAY;
  await w.register(await w.person('looks'));
  assert.deepEqual(newOnes(w), ['acme']);
  w.driver.exec(asked, 'mona');
  w.now += 11 * MINUTE;
  await w.register(await w.person('looks-again'));
  assert.deepEqual(newOnes(w), []);
});

test('two others alone do not end it before thirty days, and those on the list of the project do not count', async () => {
  const w = await World.create({ policy: MANY });
  w.addIssue(2);
  for (const [index, login] of ['ann', 'ben'].entries()) await w.candidate(index + 1, login);
  w.now += 29 * DAY;
  await w.register(await w.person('looks'));
  assert.deepEqual(newOnes(w), ['acme']);
  w.now += 2 * DAY;
  await w.register(await w.person('looks-again'));
  assert.deepEqual(newOnes(w), [], 'control');

  const team = project('team');
  w.addRepo(team, `${MANY}volunteers: {only: [cas, dee]}\n`);
  for (const number of [1, 2]) w.addIssue(number, {}, team);
  const listed = await w.people('cas', 'dee');
  for (const [index, by] of listed.entries()) {
    await w.register(by, team);
    const work = await w.mustClaim(by, ['implementer'], { repositories: [team], issue: index + 1 });
    assert.equal((await w.submitCandidate(by, work, await w.changeset(`TWO ${index}`))).status, 200);
  }
  w.now += 31 * DAY;
  await w.register(await w.person('looks-later'), team);
  assert.deepEqual(newOnes(w), ['team']);
});

test('after two jobs that were given back, one person does not get more from the same maintainer that day', async () => {
  const w = await World.create({ policy: MANY });
  for (const number of [2, 3]) w.addIssue(number);
  const [ann, ben] = await w.people('ann', 'ben');
  await w.register(ann!);
  await add(w, ann!, ['second'], 'maintainer');
  w.store.noteAsker('acme/widgets', 'maintainer');
  w.store.noteAsker('second/things', 'maintainer');
  const giveBack = async (repository = REPO, issue = 1): Promise<void> => {
    const { lease } = await w.mustClaim(ann!, ['implementer'], { repositories: [repository], issue });
    const answer = await w.send(ann!.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
    assert.equal(answer.status, 200);
    w.now += MINUTE;
  };
  await giveBack();
  await giveBack(project('second'));
  for (const over of [{ repositories: [REPO] }, { repositories: [REPO], issue: 2 }]) {
    const { work, reasons } = await w.claim(ann!, ['implementer'], over);
    assert.equal(work, null);
    assert.match(reasons.join(), ONLY_NEW);
  }
  assert.equal((await w.claim(ann!, ['implementer'])).work, null, 'also when they do not name it');
  await w.mustClaim(ben!, ['implementer'], { repositories: [REPO], issue: 2 });
  await add(w, ben!, ['honest']);
  const work = await w.mustClaim(ann!, ['implementer']);
  assert.equal(work.task.repository.owner, 'honest', 'other people wait as well');
  await w.send(ann!.key, 'POST', `/v1/leases/${work.lease.id}/release`, { fence: work.lease.fence });
  assert.equal(LIMITS.givenBackThere, 2);
  w.now += DAY + HOUR;
  await w.register(ann!);
  await giveBack(REPO, 3);
});
