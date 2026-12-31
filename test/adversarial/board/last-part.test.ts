import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Envelope, type Finding, openRelease, type Predicate } from '@invitedhands/protocol';
import { ROUTES } from '../../../packages/board/src/http.ts';
import { addPart, LARGE, named, POLICY, planned, start } from '../../../packages/board/test/planned.ts';
import {
  type Candidate,
  MINUTE,
  type Person,
  policyText,
  REPO,
  World,
  type WorldOptions,
} from '../../../packages/board/test/world.ts';
import { random } from '../protocol/fixtures.ts';

/** Split work: ways to get every part merged without anybody looking at all of them together. */

const MANY = POLICY.replace('per_week: 1', 'per_week: 5, max_open_pull_requests: 5').replace(
  '[documentation]',
  '[documentation], max_active: 5',
);

async function split(parts: number[], options: Partial<WorldOptions> = {}): Promise<World> {
  const w = await start(MANY, options);
  await planned(w);
  for (const number of parts) addPart(w, number);
  return w;
}

/** A pull request that did not come through us is merged, and GitHub closes the issue. */
async function finishOutside(w: World, issue: number, pull: number, files: string[]): Promise<void> {
  const after = Object.fromEntries(files.map((path) => [path, `${path}\n`]));
  await w.addPull(pull, { state: 'merged', author: { login: 'friend', is_bot: false }, before: {}, after });
  w.github.closeIssue(REPO, issue, [pull]);
}

async function textOf(w: World, by: Person, task: string): Promise<string> {
  const { status, body } = await w.release(by, task);
  assert.equal(status, 200, JSON.stringify(body));
  const { authorization } = body as { authorization: Envelope };
  return (await openRelease(authorization, w.keys.board.publicKey, w.now))!.body;
}

test('people who claim, stop and come back at the same moment never leave a goal without a last part', async () => {
  for (const seed of [1, 2, 3, 4]) {
    const w = await split([21, 22, 23]);
    const pick = random(seed * 7919);
    const begun = () =>
      w.driver.exec(
        `SELECT issue, built_by FROM tasks WHERE part_of = ? AND open = 1 AND NOT (state = 'eligible' AND revision = 0)`,
        LARGE,
      );
    let most = 0;
    for (let step = 0; step < 12; step++) {
      w.now += (1 + pick(40)) * MINUTE;
      w.store.cleanup();
      const pair = await w.people(`a${step}`, `b${step}`);
      const got = await Promise.all(pair.map((by) => w.claim(by, ['implementer'], named(21 + pick(3)))));
      const rows = begun();
      most = Math.max(most, rows.length);
      assert.ok(rows.length < 3, `seed ${seed}, step ${step}: every part has begun and none is the last`);
      assert.ok(rows.every(({ built_by }) => built_by === null));
      const { work } = got[pick(2)]!;
      if (work && pick(3) === 0) {
        const { lease } = work;
        const by = pair[got.findIndex((answer) => answer.work === work)]!;
        await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
      }
    }
    assert.equal(most, 2, 'control: two of three were worked on at once');
  }
});

test('nobody is told that a look at all parts will come when no part is left that could bring it', async () => {
  const w = await split([21, 22]);
  const { author, task, work } = await w.qualified(21);
  assert.equal(work.task.part!.last, null, 'control: 22 was still free');
  await finishOutside(w, 22, 102, ['src/hidden.ts']);
  w.now += 11 * MINUTE;
  const line = (await textOf(w, author, task)).split('\n').find((text) => text.includes(`#${LARGE}`));
  assert.ok(line, 'control: it says that this is one part');
  assert.doesNotMatch(line, /comes with the last one/);
  assert.match(line, /nobody|no review/i);
});

test('a part whose pull request is still open is not finished, whatever its issue says', async () => {
  const w = await split([21, 22], { webhook_secret: 'webhook-secret' });
  const first = await w.qualified(21);
  await w.submit(first, 101);
  const zoe = await w.person('zoe');
  assert.equal((await w.claim(zoe, ['implementer'], named(22))).work, null, 'control: it waits');
  // Any merged pull request with "Fixes #21" in its text does this, and so does a click.
  w.github.closeIssue(REPO, 21, []);
  w.now += 11 * MINUTE;
  assert.equal(w.state(first.task), 'submitted', 'control: the maintainer has not decided yet');
  const { work } = await w.claim(zoe, ['implementer'], named(22));
  // The files of 21 are on no list, and 21 can still be merged after the only look at the whole.
  assert.ok(!work || work.task.part!.last === null || work.task.part!.last.files.length > 0);
});

test('a change is finished without a volunteer who runs tests when the maintainer wants none', async () => {
  const w = await World.create({ policy: policyText('quality: {require_independent_test_run: false}\n') });
  const { task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  assert.equal(w.state(task), 'qualified', 'both reviews are there, and nothing else was asked for');
  assert.equal((await w.claim(tester, ['test_run'])).work, null);
});

test('whoever read the plan does not review its parts after deleting the account and coming back', async () => {
  const w = await start(MANY);
  const { rhea } = await planned(w);
  addPart(w, 21);
  await w.candidate(21);
  const review = async (by: Person) => (await w.claim(by, ['security'], { repositories: [REPO] })).work;
  assert.equal(await review(rhea), null, 'control: they know what the part is for');
  assert.equal((await w.send(rhea.key, 'DELETE', '/v1/devices/me')).status, 200);
  // This needs a second account, and nothing else.
  assert.equal(await review(await w.person('rhea')), null);
});

// ---------------------------------------------------------------- a serious objection to merged code

/** Nothing else here contains these words. */
const CANARY = 'canary-of-the-reviewer';
const SERIOUS: Partial<Predicate> = {
  verdict: 'fail',
  unread: [],
  summary: `${CANARY} summary`,
  findings: [
    {
      ...{ severity: 'high', category: 'data_exposure', path: 'docs/a21.md', line: 3 },
      summary: `${CANARY}: line 3 sends the token to another server.`,
    },
    {
      ...{ severity: 'critical', category: 'injection', path: null, line: null },
      summary: `${CANARY}: with the part before, anybody can run commands.`,
    },
  ],
};

/** The last part, after a security reviewer found something serious in the parts that are merged already. */
async function objected(): Promise<{ w: World; last: Candidate; cleo: Person }> {
  const w = await split([21, 22], { webhook_secret: 'webhook-secret' });
  await finishOutside(w, 21, 101, ['docs/a21.md', 'docs/b21.md']);
  const last = await w.candidate(22);
  const cleo = await w.person('cleo');
  const work = await w.mustClaim(cleo, ['security'], { repositories: [REPO] });
  assert.ok(work.task.part!.last, 'control: this review is about the whole');
  assert.equal((await w.submitReview(cleo, work, SERIOUS)).status, 200);
  // Everybody looks before it goes back.
  await w.restOfRound(last.task);
  assert.equal(w.state(last.task), 'changes_requested');
  return { w, last, cleo };
}

/** Every address that can be read, with everything that could stand in its place holders. */
function addresses(w: World, last: Candidate): string[] {
  const values: Record<string, string[]> = {
    id: [last.task, last.digest],
    owner: ['acme'],
    name: ['widgets'],
    number: [LARGE, 21, 22, 101].map(String),
    commit: [w.github.repo(REPO).head],
  };
  return ROUTES.filter(({ method }) => method === 'GET').flatMap(({ path }) =>
    path
      .split('/')
      .reduce<string[]>(
        (paths, part) =>
          paths.flatMap((before) =>
            (part.startsWith(':') ? values[part.slice(1)]! : [part]).map((now) =>
              before === '' && now === '' ? '' : `${before}/${now}`,
            ),
          ),
        [''],
      ),
  );
}

async function whoReads(
  w: World,
  last: Candidate,
  readers: Record<string, Person | null>,
): Promise<string[]> {
  const found: string[] = [];
  for (const [name, person] of Object.entries(readers))
    for (const path of addresses(w, last)) {
      const { body } = await w.send(person?.key ?? null, 'GET', path);
      if (JSON.stringify(body).includes(CANARY)) found.push(`${name}: ${path.replace(last.task, '<task>')}`);
    }
  return found;
}

test('no address shows strangers what a reviewer found in code that is already merged', async () => {
  const { w, last, cleo } = await objected();
  const own = JSON.stringify((await w.send(cleo.key, 'GET', '/v1/devices/me')).body);
  assert.ok(own.includes(CANARY), 'control: the words are in there, and the reviewer sees their own');
  const [volunteer] = await w.people('volunteer');
  assert.deepEqual(await whoReads(w, last, { anybody: null, 'any volunteer': volunteer! }), []);
  // Also trusted reviewers read this one, and they may have no other rights in the project.
  const boss = await w.person('maintainer');
  const { status, body } = await w.send(boss.key, 'GET', '/v1/repos/acme/widgets/changes/22');
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(!JSON.stringify(body).includes(CANARY), JSON.stringify(body));
});

test('whoever writes or reviews the next version of the last part does not learn what is wrong with the merged ones', async () => {
  const { w, last } = await objected();
  const status = await w.status(last.author, last.task);
  assert.ok(!JSON.stringify(status).includes(CANARY));

  const next = await w.person('next');
  const work = await w.mustClaim(next, ['implementer'], named(22));
  assert.equal(work.task_id, last.task, 'control: anybody can go on with it');
  assert.ok(work.feedback.length > 0, 'control: they are told that somebody objected');
  assert.ok(!JSON.stringify(work).includes(CANARY), JSON.stringify(work.feedback));

  const second = await w.changeset('Second', { baseline_commit: work.task.baseline.commit });
  assert.equal((await w.submitCandidate(next, work, second)).status, 200);
  const look = await w.mustClaim(await w.person('dora'), ['security'], { repositories: [REPO] });
  assert.equal(look.task_id, last.task, 'control');
  assert.ok(!JSON.stringify(look).includes(CANARY), JSON.stringify(look.earlier));
});

test('an approval does not tell everybody about code that is already merged either', async () => {
  const w = await split([21, 22], { webhook_secret: 'webhook-secret' });
  await finishOutside(w, 21, 101, ['docs/x21.md']);
  const last = await w.candidate(22);
  const [cleo, carl, tess, volunteer] = await w.people('cleo', 'carl', 'tess', 'volunteer');
  const finding: Omit<Finding, 'path'> = {
    ...{ severity: 'medium', category: 'data_exposure', line: null },
    summary: `${CANARY}: since the part before, everybody can read the logs.`,
  };
  const about: Partial<Predicate> = { verdict: 'pass', unread: [] };
  const work = await w.mustClaim(cleo!, ['security'], { repositories: [REPO] });
  const named = [{ ...finding, path: 'docs/x21.md' }];
  assert.equal((await w.submitReview(cleo!, work, { ...about, findings: named })).status, 422, 'control');
  const answer = await w.submitReview(cleo!, work, { ...about, findings: [{ ...finding, path: null }] });
  if (answer.status === 422) return;
  await w.submitReview(carl!, await w.mustClaim(carl!, ['correctness']));
  await w.submitReview(tess!, await w.mustClaim(tess!, ['test_run']));
  assert.ok(!(await textOf(w, last.author, last.task)).includes(CANARY), 'the text of the pull request');
  assert.deepEqual(await whoReads(w, last, { anybody: null, 'any volunteer': volunteer! }), []);
});
