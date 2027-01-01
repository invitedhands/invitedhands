import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPullRequestUrl } from '@invitedhands/github';
import { EvidenceSchema, openRelease } from '@invitedhands/protocol';
import { type Answer, type Person, policyText, REPO, World } from '../../../packages/board/test/world.ts';
import { pullPages } from '../../../packages/github/test/signed-evidence.ts';

/**
 * Whoever runs the board does not like an objection. They cannot change it, because it is signed. But they can block
 * the person who made it, and then ask others. That can be right, so it stays possible. The maintainer has to learn of
 * it where they decide, and not only in a file with the evidence that hardly anybody opens.
 */

const HEAD = 'e'.repeat(40);

async function review(w: World, login: string, role: 'correctness' | 'security' | 'test_run'): Promise<void> {
  const by = await w.person(login);
  assert.equal((await w.submitReview(by, await w.mustClaim(by, [role]))).status, 200);
}
/** GitHub is away for a moment, so something can happen before the decision about the objection. */
async function objectAndGo(w: World, go: (maya: Person) => Promise<unknown>): Promise<string> {
  const maya: Person = await w.person('maya');
  const work = await w.mustClaim(maya, ['security']);
  w.github.outage = 'down';
  await w.submitReview(maya, work, { verdict: 'fail' });
  // Back again first, because a block wants the number of the account.
  w.github.outage = null;
  await go(maya);
  await review(w, 'ann', 'correctness');
  await review(w, 'bob', 'security');
  await review(w, 'cem', 'test_run');
  await review(w, 'dan', 'security');
  return work.task_id;
}
const objectAndBlock = (w: World): Promise<string> =>
  objectAndGo(w, () => w.admin({ action: 'revoke_owner', login: 'maya' }));
const opened = async (w: World, { body }: Answer<unknown>): Promise<string> => {
  const { authorization } = body as { authorization: Parameters<typeof openRelease>[0] };
  return (await openRelease(authorization, w.keys.board.publicKey, w.now))!.body;
};

test('the pull request says that an objection was set aside because its author was blocked', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  assert.equal(await objectAndBlock(w), task);
  assert.equal(w.state(task), 'qualified');
  const text = await opened(w, await w.release(author, task));
  assert.match(text, /objection/i);
});

test('the pull request says that an objection was set aside because its author deleted their data', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const leave = async (maya: Person) =>
    assert.equal((await w.send(maya.key, 'DELETE', '/v1/devices/me')).status, 200);
  assert.equal(await objectAndGo(w, leave), task);
  assert.equal(w.state(task), 'qualified');
  const text = await opened(w, await w.release(author, task));
  assert.match(text, /objection/i);
});

/** A project with nothing but a pull request of somebody else, whose maintainer asked for a look at it. */
async function withPull(w: World): Promise<Person> {
  w.github.repo(REPO).issues.clear();
  await w.addPull(7);
  const founder = await w.person('founder');
  await w.register(founder);
  return founder;
}

test('the list of the maintainer says that an objection was set aside', async () => {
  const w = await World.create({ policy: policyText('checks: {}\n') });
  const founder = await withPull(w);
  await objectAndBlock(w);
  const answer = await w.send(founder.key, 'GET', '/v1/repos/acme/widgets/results');
  const { results } = answer.body as { results: { result: string; notes: string[] }[] };
  assert.deepEqual(
    results.map(({ result }) => result),
    ['no_objection'],
  );
  assert.match(results[0]!.notes.join(), /objection was set aside/);
});

/** What the check of the maintainer says about pull request 7 in a project with these rules. */
async function checkPull(w: World, rules: string): ReturnType<typeof checkPullRequestUrl> {
  const address = `${w.config.origin}/v1/checks/acme/widgets/7/${HEAD}`;
  const evidence = EvidenceSchema.parse(await (await w.handle(new Request(address))).json());
  const pull = { number: 7, body: 'It corrects the second line.', user: { login: 'Dana' } };
  const pages = await pullPages(evidence, { ...pull, rules: policyText(rules) });
  return checkPullRequestUrl('https://github.com/acme/widgets/pull/7', {
    board: w.config.origin,
    board_key: w.keys.board.publicKey,
    fetch: async (input, init) => {
      const url = String(input);
      if (url.startsWith(w.config.origin)) return w.handle(new Request(url, init));
      const { pathname, search } = new URL(url);
      const page = pages.get(pathname + search) ?? pages.get(pathname);
      return page !== undefined
        ? Response.json(page)
        : ((await w.proofAtGitHub(url)) ?? new Response(null, { status: 404 }));
    },
  });
}

test('a report about an existing pull request does not say that nobody objected', async () => {
  const w = await World.create({ policy: policyText('checks: {}\n') });
  await withPull(w);
  await objectAndBlock(w);
  const found = await checkPull(w, 'checks: {}\n');
  assert.equal(found.status, 'checked', found.problems.join());
  assert.equal(found.head_commit, HEAD);
  assert.doesNotMatch(found.summary, /nobody objected/i);
  assert.match(found.notes.join(), /objection/i);
});

test('a report does not say that a change was tested when the project runs its tests itself', async () => {
  const quality = 'checks: {}\nquality: {require_independent_test_run: false, test_profile: node-test}\n';
  const w = await World.create({ policy: policyText(quality) });
  await withPull(w);
  await review(w, 'ann', 'correctness');
  await review(w, 'bob', 'security');
  const found = await checkPull(w, quality);
  assert.equal(found.status, 'checked', found.problems.join());
  assert.doesNotMatch(found.summary, /tested/i);
});
