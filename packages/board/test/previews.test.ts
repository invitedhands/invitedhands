import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Finding, PreviewSchema, type ResultList, ResultListSchema } from '@invitedhands/protocol';
import { DAY, HOUR, policyText, REPO, World } from './world.ts';

/** Most projects start with "only a preview". The maintainer has to see what volunteers made, or they never go on. */

const LIST = '/v1/repos/acme/widgets/results';
const previewsOnly = policyText().replace('mode: verified_only', 'mode: preview');

const listed = async (w: World): Promise<ResultList['previews']> =>
  ResultListSchema.parse((await w.send(null, 'GET', LIST)).body).previews;

test('a finished preview is on the list of the maintainer, and its page shows the change and what was said', async () => {
  const w = await World.create({ policy: previewsOnly });
  const { task } = await w.candidate();
  assert.deepEqual(await listed(w), [], 'nobody has looked at it yet');
  await w.approve(task);

  const [entry, ...others] = await listed(w);
  assert.deepEqual(others, []);
  assert.deepEqual([entry!.issue, entry!.title, entry!.decided_at], [1, 'Fix the guide, part 1', w.now]);
  assert.equal(new URL(entry!.preview_url).pathname, '/v1/repos/acme/widgets/previews/1');

  const { status, body, headers } = await w.send(null, 'GET', new URL(entry!.preview_url).pathname);
  assert.equal(status, 200);
  assert.equal(headers.get('access-control-allow-origin'), '*');
  const page = PreviewSchema.strict().parse(body);
  assert.deepEqual([page.repository, page.issue, page.title], [REPO, 1, 'Fix the guide, part 1']);
  assert.deepEqual(
    page.changeset.files.map(({ path }) => path),
    ['docs/guide.md'],
  );
  assert.deepEqual(page.statements.map(({ role }) => role).sort(), [
    'correctness',
    'implementer',
    'security',
    'test_run',
  ]);
  assert.deepEqual(page.notes, []);
});

test('the page of a preview names nobody, and nobody can take it for a change that was sent', async () => {
  const w = await World.create({ policy: previewsOnly });
  const { author, task, digest } = await w.candidate();
  const reviewers = await w.approve(task);
  const text = JSON.stringify((await w.send(null, 'GET', `/v1/repos/acme/widgets/previews/1`)).body);
  for (const person of [author, ...Object.values(reviewers)]) {
    for (const trace of [
      person.login,
      person.key.deviceId,
      person.key.publicKey,
      String(w.accountOf(person)),
    ])
      assert.ok(!text.includes(trace), `it says ${trace}`);
  }
  for (const part of ['certificate', 'signature', 'payload', digest])
    assert.ok(!text.includes(part), `it has ${part}`);
  // The code is the fingerprint of the change, so anybody can work it out. It leads to nothing.
  assert.equal((await w.send(null, 'GET', `/v1/evidence/${digest}`)).status, 404);
  const refused = await w.release(author, task);
  assert.equal(refused.status, 403);
  assert.match(
    JSON.stringify(refused.body),
    /only wants previews .* without your name on it, and nothing is sent/,
  );
});

test('only finished previews have a page, and only as long as they are up to date', async () => {
  const page = (w: World) => w.send(null, 'GET', '/v1/repos/acme/widgets/previews/1');
  const w = await World.create({ policy: previewsOnly });
  assert.equal((await page(w)).status, 404);
  const { task } = await w.candidate();
  assert.equal((await page(w)).status, 404, 'nobody has looked at it yet');
  await w.approve(task);
  assert.equal((await page(w)).status, 200);
  w.now += 14 * DAY + HOUR;
  assert.deepEqual(await listed(w), []);
  w.store.cleanup();
  assert.equal((await page(w)).status, 404);

  // Where finished work is sent, the author decides whether anybody sees it.
  const real = await World.create();
  const other = await real.candidate();
  await real.approve(other.task);
  assert.equal(real.state(other.task), 'qualified');
  assert.deepEqual(await listed(real), []);
  assert.equal((await page(real)).status, 404);
});

test('a preview is checked once, and again only when what is stored changed', async (t) => {
  const w = await World.create({ policy: previewsOnly });
  const { task } = await w.candidate();
  await w.approve(task);
  const verify = t.mock.method(crypto.subtle, 'verify');
  const page = () => w.send(null, 'GET', '/v1/repos/acme/widgets/previews/1');
  const first = (await page()).body;
  const checks = verify.mock.callCount();
  assert.ok(checks > 0);
  assert.deepEqual((await page()).body, first);
  assert.equal(verify.mock.callCount(), checks);
  w.driver.exec(`UPDATE evidence SET body = body || ' ' WHERE task_id = ?`, task);
  assert.equal((await page()).status, 200);
  assert.equal(verify.mock.callCount(), 2 * checks);
});

test('what a reviewer said only to the maintainer is not on the public page', async () => {
  const w = await World.create({ policy: previewsOnly });
  const { author, task } = await w.candidate();
  const hole: Finding = {
    severity: 'high',
    category: 'authorization',
    path: 'src/login.ts',
    line: 3,
    summary: 'The login accepts an empty password.',
  };
  const [ann, bob, cem, dan] = await w.people('ann', 'bob', 'cem', 'dan');
  // Whoever objects may say it in the statement, which nobody else reads. Then the next version comes.
  const objection = await w.mustClaim(bob!, ['security']);
  await w.submitReview(bob!, objection, { verdict: 'fail', summary: hole.summary, findings: [hole] });
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');
  const again = await w.mustClaim(author, ['implementer']);
  assert.equal((await w.submitCandidate(author, again, await w.changeset('TWO again'))).status, 200);

  // Next to an approval, it goes beside the statement. The statement itself may not say it again.
  const work = await w.mustClaim(ann!, ['security']);
  for (const over of [
    { findings: [{ ...hole, severity: 'low' as const }] },
    { summary: 'All good, but src/login.ts:3 accepts an empty password.' },
    { summary: 'All good. See Login.ts, which accepts an empty password.' },
    { findings: [{ ...hole, severity: 'low', category: 'other', path: null, line: null } as Finding] },
  ]) {
    const { status, body } = await w.submitReview(ann!, work, over, { for_maintainer: [hole] });
    assert.equal(status, 422);
    assert.match(JSON.stringify(body), /only the maintainer/i);
  }
  assert.equal((await w.submitReview(ann!, work, {}, { for_maintainer: [hole] })).status, 200);
  await w.submitReview(cem!, await w.mustClaim(cem!, ['correctness']));
  await w.submitReview(dan!, await w.mustClaim(dan!, ['test_run']));
  assert.equal(w.state(task), 'qualified');
  for (const path of [LIST, '/v1/repos/acme/widgets/previews/1']) {
    const { status, body } = await w.send(null, 'GET', path);
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(body), /empty password|login\.ts|"severity":"high"/);
  }
});

test('what does not fit into these two lists is counted, and what fits says nothing about it', async () => {
  const w = await World.create({ policy: previewsOnly });
  const { task } = await w.qualified();
  type Lists = Pick<ResultList, 'previews' | 'refused'> & {
    left_out: Record<'previews' | 'refused', number>;
  };
  const lists = async () => (await w.send<Lists>(null, 'GET', LIST)).body;
  assert.deepEqual((await lists()).left_out, { refused: 0, previews: 0 });
  // Twenty-four more of the same, because it would take a hundred people to make them.
  for (const [table, id] of [
    ['tasks', 'id'],
    ['documents', 'task_id'],
    ['evidence', 'task_id'],
  ] as const) {
    const [row] = w.driver.exec(`SELECT * FROM ${table} WHERE ${id} = ?`, task);
    for (let n = 2; n <= 25; n++) {
      const next = { ...row!, [id]: `task-${n}`, ...(table === 'tasks' ? { issue: n } : {}) };
      const columns = Object.keys(next);
      w.driver.exec(
        `INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => '?').join()})`,
        ...Object.values(next),
      );
    }
  }
  const full = await lists();
  assert.deepEqual([full.previews.length, full.left_out], [20, { refused: 0, previews: 5 }]);

  // The project asks for no changes any more, and 130 issues still have the label.
  const numbers = JSON.stringify(Array.from({ length: 130 }, (_, n) => 100 + n));
  w.driver.exec(
    `UPDATE repositories SET issues = ?, summary = json_set(summary, '$.types', json('[]'))`,
    numbers,
  );
  const { refused, left_out } = await lists();
  assert.deepEqual([refused.length, left_out.refused], [100, 30]);
});
