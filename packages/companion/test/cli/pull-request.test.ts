import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import {
  type CheckReport,
  type ClaimResponse,
  digestOf,
  type Evidence,
  generateKey,
  type RepoEntry,
  taskDigest,
  type Work,
} from '@invitedhands/protocol';
import {
  BOARD,
  bundleOf,
  pullPages,
  rulesFile,
  HEAD as SIGNED_HEAD,
  pages as signedPages,
  reported as signReport,
  taskFor,
  team,
} from '../../../github/test/signed-evidence.ts';
import { offerProblem } from '../../src/offer.ts';
import { wanted } from '../../src/repositories.ts';
import {
  contribute,
  DAY,
  finished,
  HEAD,
  NOW,
  offline,
  Person,
  POLICY,
  put,
  REPO,
  reviewWaiting,
  World,
  YES,
} from './helpers.ts';

/** Checks of pull requests that already exist, whoever made them. */

const COMMIT = 'c'.repeat(40);
const LINK = 'https://github.com/acme/widgets/pull/5';
const SENTENCE = 'This pull request already exists. You check it, you do not change it.';

/** Turns a review job into the check of a pull request, with matching fingerprints. */
async function asPullRequest(work: Work): Promise<void> {
  const { task } = work;
  task.type = 'pull_request';
  task.pull_request = { head_commit: COMMIT, author: 'dana' };
  task.issue.number = 5;
  task.acceptance_criteria = [];
  task.untrusted = { title: 'Add a thing', body: 'It adds a thing.' };
  work.task_digest = await taskDigest(task);
}

/**
 * A board that has such a job. The real one hands out the review, this changes what it is about, and it accepts
 * the upload in its place.
 */
function aboutPullRequests(world: World, uploads: string[]): { fetch: typeof fetch } {
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'POST' && request.url.includes('/attestation')) {
      uploads.push(await request.text());
      return Response.json({});
    }
    const answer = await world.fetch(request);
    if (!request.url.endsWith('/v1/claims')) return answer;
    const body = (await answer.json()) as ClaimResponse;
    if (body.work) await asPullRequest(body.work);
    return Response.json(body, { status: answer.status });
  };
  return { fetch: fetcher };
}

async function checkWaiting(t: TestContext) {
  const { world, person } = await reviewWaiting(t);
  const uploads: string[] = [];
  return { world, person, uploads, over: aboutPullRequests(world, uploads) };
}

test('an offer says that the pull request exists already, with its link and commit', async (t) => {
  const { person, over } = await checkWaiting(t);
  const { text } = await person.run(['work'], [[/Do this job now/, 'no']], true, over);
  for (const part of [
    `Pull request: #5  ${LINK}`,
    `Commit: ${COMMIT}`,
    SENTENCE,
    'a public report for the maintainers',
    'receives the pull request text and code',
  ])
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  assert.doesNotMatch(text, /\/issues\/|Issue:/);
  assert.equal(person.runs.length, 0);
});

test('after the upload the person learns where the report will be, now and in the status', async (t) => {
  const { person, uploads, over } = await checkWaiting(t);
  const runner = {
    adapters: async () => (await person.deps().runner()).adapters(),
    sandbox: async () => (await person.deps().runner()).sandbox(),
    profiles: async () => ['docs-only' as const],
    close: async () => undefined,
    run: (work: Work) => finished(work, NOW, { issue_reproduced: 'not_applicable' }),
  };
  const { code, text } = await person.run(['work'], YES, true, { ...over, runner: async () => runner });
  assert.equal(code, 0, text);
  assert.equal(uploads.length, 1);
  assert.doesNotMatch(text, /Issue reproduced/);
  assert.match(text, /before everyone is done[\s\S]*nobody pushes another commit/);
  assert.ok(text.includes(`check ${LINK}`));

  // As if the same person had run the tests too. The status still names it once.
  const done = readFileSync(person.paths.history, 'utf8');
  put(person.paths.history, done + done);
  const status = await person.run(['status', '--offline'], [], false, { fetch: offline });
  assert.ok(status.text.includes(`acme/widgets pull request #5 at ${COMMIT.slice(0, 12)}`), status.text);
  assert.equal(status.text.split(`check ${LINK}`).length, 2);
  assert.match((await person.run(['history'])).text, /acme\/widgets pull request #5 at c{12}/);
});

test('an issue in the history is still called an issue, also in a list from before this existed', async (t) => {
  const person = new Person(t, 'ada');
  put(
    person.paths.history,
    `${JSON.stringify({
      ...{ v: 1, at: NOW, board: 'https://board.test', owner: 'acme', name: 'widgets', issue: 3 },
      ...{ role: 'security', task_id: 't', outcome: 'uploaded', detail: 'verdict pass', candidate: null },
      ...{ minutes: 1, simulated: false, log: null },
    })}\n`,
  );
  const { text } = await person.run(['history']);
  assert.match(text, /acme\/widgets #3 /);
  assert.doesNotMatch(text, /pull request|could not be read/);
});

test('nobody is asked to write a change for a pull request that already exists', async (t) => {
  const world = await World.create();
  const writer = await new Person(t, 'grace', { fetch: world.fetch }).join(world);
  await writer.run(['projects', 'register', 'acme/widgets']);
  const over = aboutPullRequests(world, []);
  const { text } = await writer.run(['work', '--role', 'implementer'], [], true, over);
  assert.match(text, /was refused, because it asks for a change to a pull request that already exists/);
  assert.match(text, /was given back/);
  assert.equal(writer.runs.length, 0);
});

test('a job about an existing pull request is accepted for every other role', async (t) => {
  const { person, over } = await checkWaiting(t);
  await person.run(
    ['work'],
    [
      [/Do this job now/, 'yes'],
      [/Send .* to https/, { pick: /No, throw/ }],
    ],
    true,
    over,
  );
  const { work } = person.runs[0]!;
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const request = { roles: [role], repositories: [], profiles: ['docs-only' as const] };
    assert.equal(await offerProblem({ ...work, lease: { ...work.lease, role } }, request, NOW), null);
  }
});

test('the list of projects names checks of pull requests next to the rest', () => {
  const entry = (reviews: number, checks: number, changes: number) =>
    ({
      accepting: true,
      reviews_wanted: reviews,
      checks_wanted: checks,
      implementations_wanted: changes,
    }) as RepoEntry;
  assert.equal(wanted(entry(0, 1, 0)), 'wants 1 check of a pull request');
  assert.equal(wanted(entry(2, 0, 1)), 'wants 2 reviews and 1 change to write');
  assert.equal(wanted(entry(1, 2, 3)), 'wants 1 review, 2 checks of pull requests and 3 changes to write');
  assert.equal(wanted(entry(0, 0, 0)), 'has nothing to do right now');
});

test('with the real board, three people check a pull request and anyone can read the report', async (t) => {
  const world = await World.create();
  const rules = `${POLICY}checks: {}\n`;
  world.addProject(REPO, rules);
  await world.github.addPullRequest(REPO, {
    number: 5,
    head_commit: COMMIT,
    merge_base: HEAD,
    author: { login: 'dana', is_bot: false },
    before: { 'docs/guide.md': 'one\ntwo\nthree\n' },
    after: { 'docs/guide.md': 'one\nTWO\nthree\n' },
    snapshot: {
      title: 'Correct the guide',
      labels: ['ai-check-welcome'],
      label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: NOW - DAY }],
    },
  });
  const pull = { number: 5, state: 'open', author: 'dana', head_ref: 'change', head_commit: COMMIT } as const;
  world.github.repos.get('acme/widgets')!.pulls.set(5, { ...pull, head_owner: 'dana', base_ref: 'main' });
  const options = { fetch: world.fetch, now: () => world.now };
  const people = [
    ['ada', 'correctness'],
    ['bo', 'security'],
    ['cy', 'test_run'],
  ] as const;
  for (const [login, role] of people) {
    const person = await new Person(t, login, options).join(world);
    if (login === 'ada') await person.run(['projects', 'register', 'acme/widgets']);
    const { text } = await contribute(person, role);
    assert.ok(text.includes(SENTENCE) && text.includes(`Commit: ${COMMIT}`), text);
    assert.equal(person.runs[0]!.work.task.type, 'pull_request');
  }
  const board = `${world.config.origin}/v1/checks/acme/widgets/5/${COMMIT}`;
  const evidence = (await (await world.fetch(board)).json()) as Evidence;
  const about = { number: 5, body: 'Just a fix.', user: { login: 'dana' }, rules };
  const pages = await pullPages(evidence, about);
  const visitor = new Person(t, 'visitor', {
    fetch: async (input, init) => {
      const { origin, pathname, search } = new URL(String(input));
      const page =
        origin === world.config.origin ? undefined : (pages.get(pathname + search) ?? pages.get(pathname));
      return page === undefined ? world.fetch(input, init) : Response.json(page);
    },
  });
  const trust = ['--board', world.config.origin, '--board-key', world.config.key.publicKey];
  const { code, text } = await visitor.run(['check', LINK, ...trust], [], false);
  assert.equal(code, 0, text);
  assert.match(text, /^Checked\. Independent accounts .*nobody objected\.[\s\S]*\nThat does not mean/);
});

// ---------------------------------------------------------------- the report, read by anyone

/** GitHub with one pull request without a code, and a board with a signed report about its commit. */
async function reported(
  t: TestContext,
  result: CheckReport['result'] | null,
  over: Partial<CheckReport> = {},
) {
  const { key } = await generateKey();
  const rules = 'checks: {}\n';
  const issue = { number: 5, content_digest: await digestOf('x') };
  const pull_request = { head_commit: SIGNED_HEAD, author: 'dana' };
  const task = await taskFor({ type: 'pull_request', pull_request, issue }, rules);
  const failed = { id: 'no_objection', status: 'fail', detail: 'security: high: leaks a \u001b[31mtoken' };
  const bundle = await bundleOf({
    task,
    seats: (await team('ann', 'bob')).slice(1),
    ...(result === 'objections' && {
      gate: { decision: 'changes_requested', checks: [failed as Evidence['gate']['checks'][number]] },
    }),
  });
  const report = await signReport(key, bundle, over);
  const about = { number: 5, body: 'Just a fix.', user: { login: 'dana' }, rules: rulesFile(rules) };
  const pages = new Map([...(await pullPages(report, about)), ...signedPages()]);
  const fetcher: typeof fetch = async (input) => {
    const { origin, hostname, pathname, search } = new URL(String(input));
    if (origin === BOARD) {
      assert.equal(pathname, `/v1/checks/org/project/5/${SIGNED_HEAD}`);
      return result === null ? Response.json({}, { status: 404 }) : Response.json(report);
    }
    assert.equal(hostname, 'api.github.com');
    const page = pages.get(pathname + search) ?? pages.get(pathname);
    return page === undefined ? Response.json({}, { status: 404 }) : Response.json(page);
  };
  const visitor = new Person(t, 'maintainer', { fetch: fetcher });
  const trust = ['--board', BOARD, '--board-key', key.publicKey];
  return visitor.run(['check', 'https://github.com/org/project/pull/5', ...trust], [], false);
}

test('a report without objections succeeds, and says what that does not mean', async (t) => {
  const { code, text } = await reported(t, 'no_objection');
  assert.equal(code, 0, text);
  assert.match(text, /^Checked\./);
  assert.ok(text.includes(`It is about commit ${SIGNED_HEAD.slice(0, 12)}, and about main as it was`), text);
  assert.match(text, /After another push it needs the label again/);
  assert.match(text, /does not mean it is free of mistakes, wanted by the project or approved for merging/);
  assert.doesNotMatch(text, /genuine|Verified on/i);
});

test('objections fail the command and are shown with their reasons', async (t) => {
  const { code, text } = await reported(t, 'objections');
  assert.equal(code, 1, text);
  assert.match(
    text,
    /^Objections\.[\s\S]*leaks a \S*token[\s\S]*opinion of AI\. It blocks nothing, and the maintainers decide/,
  );
  assert.doesNotMatch(text, /\u001b|No objection stands/);
});

test('a missing report is no judgement, and one for another branch does not count', async (t) => {
  const none = await reported(t, null);
  assert.equal(none.code, 1);
  assert.match(none.text, /No verification code and no report\. This says nothing about the quality/);
  const other = await reported(t, 'no_objection', { base_branch: 'release' });
  assert.equal(other.code, 1);
  assert.match(other.text, /checked for the branch release, not for main/);
  assert.doesNotMatch(other.text, /No objection stands/);
});
