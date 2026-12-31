import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Work } from '@invitedhands/protocol';
import {
  DAY,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  World,
} from '../../../packages/board/test/world.ts';

/**
 * A volunteer's program can say "my provider refused this job". Then nobody else gets it, and two such reports stop the
 * whole project until the operator has looked. Nobody can check such a report, so it must not be cheap to make one up.
 */

const PROJECT = policyText('tasks: {types: [documentation], max_active: 9}\n').replace(
  'per_week: 1',
  'per_week: 9',
);

async function start(): Promise<World> {
  const w = await World.create({ policy: PROJECT });
  for (const number of [2, 3, 4]) w.addIssue(number);
  await w.register(await w.person('founder'));
  return w;
}
async function giveBack(w: World, by: Person, { lease }: Work, reason: string | null): Promise<void> {
  const body = { fence: lease.fence, ...(reason === null ? {} : { reason }) };
  assert.equal((await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, body)).status, 200);
}
async function refuse(w: World, by: Person, issue: number): Promise<void> {
  const work = await w.mustClaim(by, ['implementer'], { repositories: [REPO], issue });
  await giveBack(w, by, work, 'provider_refused');
  w.now += HOUR;
}
const isOpen = async (w: World): Promise<boolean> =>
  (await w.send<{ repositories: unknown[] }>(null, 'GET', '/v1/repositories')).body.repositories.length > 0;

test('one person alone stops one job and never the project, however often they say it', async () => {
  const w = await start();
  const one = await w.person('one');
  for (const issue of [1, 2]) await refuse(w, one, issue);
  // After two they get nothing more from there on that day.
  w.now += DAY;
  await refuse(w, one, 3);
  assert.equal(await isOpen(w), true);
  // Only the first report counts, so somebody else still gets the others.
  assert.ok(await w.mustClaim(await w.person('two'), ['implementer'], { repositories: [REPO], issue: 3 }));
});

test('two accounts that never finished anything do not stop a project for everybody', async () => {
  const w = await start();
  for (const [index, login] of ['new-1', 'new-2'].entries())
    await refuse(w, await w.person(login), index + 1);
  assert.equal(await isOpen(w), true);
});

test('two accounts that only take jobs and give them back do not end every job of a project', async () => {
  const w = await start();
  const issues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (const number of issues.slice(4)) w.addIssue(number);
  // It takes them 20 minutes and no assistant. The maintainer has to put every label on again.
  for (const by of await w.people('new-1', 'new-2'))
    for (const issue of issues) {
      const { work } = await w.claim(by, ['implementer'], { repositories: [REPO], issue });
      if (work) await giveBack(w, by, work, null);
      w.now += MINUTE;
    }
  const ended = w.driver.exec('SELECT number FROM issues WHERE spent = 1').length;
  assert.ok(ended <= issues.length / 2, `${ended} of ${issues.length} are over`);
});

test('two accounts that never finished anything do not end the finished change of somebody else', async () => {
  const w = await World.create({ policy: policyText('quality: {test_profile: node-test}\n') });
  // The tests gave a result on the computer of the author, who signed that.
  const { task } = await w.candidate();
  for (const by of await w.people('new-1', 'new-2')) {
    const { work } = await w.claim(by, ['test_run'], { repositories: [REPO] });
    if (work) await giveBack(w, by, work, 'tests_do_not_work');
    w.now += MINUTE;
  }
  assert.equal(w.state(task), 'independent_review');
});

/** Two people review a change of somebody else, and then both say that their provider refused a job. */
async function stopsAfter(verdict: 'pass' | 'inconclusive'): Promise<boolean> {
  const w = await World.create({ policy: PROJECT });
  for (const number of [2, 3]) w.addIssue(number);
  await w.candidate(1);
  const people = await w.people('new-1', 'new-2');
  for (const [index, role] of (['correctness', 'security'] as const).entries()) {
    const work = await w.mustClaim(people[index]!, [role], { repositories: [REPO] });
    const answer = await w.submitReview(people[index]!, work, { verdict });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    w.now += HOUR;
  }
  for (const [index, by] of people.entries()) await refuse(w, by, index + 2);
  return !(await isOpen(w));
}

test('an answer without a result does not make somebody a person whose reports count', async () => {
  assert.equal(await stopsAfter('pass'), true, 'control: two people who finished a review stop it');
  // "I cannot tell" needs no assistant and one second.
  assert.equal(await stopsAfter('inconclusive'), false);
});
