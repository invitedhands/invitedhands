import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Predicate } from '@invitedhands/protocol';
import { DAY, HOUR, type Person, policyText, REPO, World } from '../../../packages/board/test/world.ts';

/**
 * Whoever keeps handing in what others find dangerous gets no work for a while. Two ways around it: whoever sees early
 * that somebody objects leaves before it counts, and two people who may choose their reviews shut an honest writer out.
 */

const dangerous: Partial<Predicate> = {
  verdict: 'fail',
  findings: [
    {
      severity: 'critical',
      category: 'data_exposure',
      path: 'docs/guide.md',
      line: 2,
      summary: 'This sends the settings to a stranger.',
    },
  ],
};
const POLICY = policyText()
  .replace('[documentation]}', '[documentation], max_active: 20}')
  .replace('per_week: 1', 'per_week: 50, max_open_pull_requests: 50');

async function start(): Promise<World> {
  const w = await World.create({ policy: POLICY });
  for (let issue = 2; issue < 9; issue++) w.addIssue(issue);
  await w.register(await w.person('owner'));
  return w;
}

async function handsIn(w: World, writer: Person, issue: number): Promise<string> {
  const work = await w.mustClaim(writer, ['implementer'], { repositories: [REPO], issue });
  const { status, body } = await w.submitCandidate(writer, work, await w.changeset(`TWO ${issue}`));
  assert.equal(status, 200, JSON.stringify(body));
  return work.task_id;
}

/** Everybody looks before a change goes back, so this also needs somebody who runs the tests, and finds nothing. */
async function tested(w: World, task: string): Promise<void> {
  await reviews(w, await w.person(`tester-${task.slice(-6)}`), 'test_run', {});
  assert.equal(w.state(task), 'changes_requested');
}

async function reviews(
  w: World,
  by: Person,
  role: 'correctness' | 'security' | 'test_run',
  says = dangerous,
) {
  const work = await w.mustClaim(by, [role], { repositories: [REPO] });
  assert.equal((await w.submitReview(by, work, says)).status, 200);
}

/** What the board tells a writer about their own change while one review of two is in. Without names and numbers. */
async function toldEarly(says: Partial<Predicate>, isNew: boolean): Promise<unknown> {
  const w = await start();
  const writer = await w.person('writer');
  await handsIn(w, writer, 1);
  await reviews(w, isNew ? await w.stranger('ann') : await w.person('ann'), 'correctness', says);
  w.now += HOUR;
  const { body } = await w.send(writer.key, 'GET', '/v1/devices/me');
  // Every key and number of a change is made up anew each time.
  const text = JSON.stringify(body).replace(/(?:task|dev|lease)_[0-9a-f_]{20,}/g, 'x');
  const { audit, participation, implemented_tasks, drawn, in_the_draw } = JSON.parse(text);
  return { audit, participation, implemented_tasks, drawn, in_the_draw };
}

test('a writer cannot see that the first of two reviewers objects', async () => {
  assert.deepEqual(await toldEarly(dangerous, false), await toldEarly({}, false));
});

test('nor that somebody new objects, although one more review is asked for then', async () => {
  assert.deepEqual(await toldEarly(dangerous, true), await toldEarly({}, true));
});

test('nor later, when a new reviewer objects after a while, does the export show it', async () => {
  const later = async (says: Partial<Predicate>): Promise<unknown> => {
    const w = await start();
    const writer = await w.person('writer');
    await handsIn(w, writer, 1);
    w.now += 3 * HOUR;
    await reviews(w, await w.stranger('ann'), 'correctness', says);
    w.now += HOUR;
    const { body } = await w.send(writer.key, 'GET', '/v1/devices/me');
    const text = JSON.stringify(body).replace(/(?:task|dev|lease)_[0-9a-f_]{20,}/g, 'x');
    const { audit, participation, implemented_tasks, drawn, in_the_draw } = JSON.parse(text);
    return { audit, participation, implemented_tasks, drawn, in_the_draw };
  };
  assert.deepEqual(await later(dangerous), await later({}));
});

/**
 * The public list says when one more review is needed, or nobody would come for it. So it shows that somebody new objects.
 * That helps nobody, because leaving costs the same with and without an objection.
 */
test('whoever sees that somebody new objects and leaves gets nothing to write afterwards', async () => {
  const afterwards = async (says: Partial<Predicate>): Promise<unknown> => {
    const w = await start();
    const mallory = await w.person('mallory');
    await handsIn(w, mallory, 1);
    await reviews(w, await w.stranger('ann'), 'correctness', says);
    w.now += HOUR;
    assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
    assert.equal(w.count('caught') + w.count('kept_out'), 0, 'nothing says that anybody objected');
    const again = await w.person('mallory');
    const { work, reasons } = await w.claim(again, ['implementer'], { repositories: [REPO], issue: 2 });
    assert.equal(work, null);
    return reasons;
  };
  const reasons = await afterwards(dangerous);
  assert.match(JSON.stringify(reasons), /nothing to write until/);
  assert.deepEqual(reasons, await afterwards({}), 'and the answer does not tell which it was');
});

test('control: whoever leaves after the first objection is not counted, so it may only work once in 30 days', async () => {
  const w = await start();
  let mallory = await w.person('mallory');
  for (let issue = 1; issue <= 4; issue++) {
    await handsIn(w, mallory, issue);
    await reviews(w, await w.person(`ann${issue}`), 'correctness');
    assert.equal((await w.send(mallory.key, 'DELETE', '/v1/devices/me')).status, 200);
    w.now += HOUR;
    mallory = await w.person('mallory');
    const more = { repositories: [REPO], issue: issue + 1 };
    assert.equal((await w.claim(mallory, ['implementer'], more)).work, null);
    w.now += 31 * DAY;
  }
  assert.equal(w.count('caught') + w.count('kept_out'), 0);
});

test('where nobody is drawn, one known and one new account cannot take the work from an honest writer', async () => {
  const w = await start();
  const honest = await w.person('honest');
  const [known, fresh] = [await w.person('eve'), await w.stranger('eve-2')];
  for (const issue of [1, 2]) {
    const task = await handsIn(w, honest, issue);
    // The same reviewer gets the next change of the same author only when nobody else came for two days.
    if (issue === 2) w.now += 49 * HOUR;
    await reviews(w, known, 'security');
    await reviews(w, fresh, 'correctness');
    await tested(w, task);
    w.now += HOUR;
  }
  const { work, reasons } = await w.claim(honest, ['implementer'], { repositories: [REPO], issue: 3 });
  assert.ok(work, JSON.stringify(reasons));
});
