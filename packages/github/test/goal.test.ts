import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '../src/fake.ts';
import { type GitHubReader, GraphqlGitHub, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

const REPO = { owner: 'org', name: 'project' };
const HERE = { nameWithOwner: 'Org/Project' };
const ELSEWHERE = { nameWithOwner: 'org/other' };
const isUpstream = (error: unknown): boolean => error instanceof UpstreamError;

interface Sent {
  query: string;
  variables: Record<string, unknown>;
}

function reader(answer: (sent: Sent) => unknown): { github: GraphqlGitHub; sent: Sent[] } {
  const sent: Sent[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as Sent;
      sent.push(request);
      return new Response(JSON.stringify(answer(request)));
    }) as typeof fetch,
  });
  return { github, sent };
}

const pull = (number: number, state = 'MERGED', repository = HERE) => ({ number, state, repository });
const closedBy = (closer: object | null) => ({ __typename: 'ClosedEvent', closer });
const byPull = (...args: Parameters<typeof pull>) =>
  closedBy({ __typename: 'PullRequest', ...pull(...args) });
const part = (number: number, over: object = {}) => ({
  ...{ number, state: 'CLOSED', repository: HERE, assignedActors: { totalCount: 0 } },
  ...{ closing: { nodes: [] }, closed: { nodes: [] }, ...over },
});
const goal = (nodes: unknown[], totalCount = nodes.length) => ({
  data: { repository: { issue: { subIssues: { totalCount, nodes } } } },
});
const partsOf = (nodes: unknown[], totalCount?: number) =>
  reader(() => goal(nodes, totalCount)).github.goalParts(REPO, 10);

test('the parts of a goal: which are open, which are taken, and which pull requests finished them', async () => {
  const { github, sent } = reader(() =>
    goal([
      part(11, { closed: { nodes: [byPull(31)] } }),
      part(12, { closed: { nodes: [closedBy(null), closedBy({ __typename: 'ProjectV2' })] } }),
      // A squashed commit whose message closes the issue.
      part(13, {
        closed: {
          nodes: [
            byPull(33),
            closedBy({ __typename: 'Commit', associatedPullRequests: { nodes: [pull(34), pull(33)] } }),
            closedBy({ __typename: 'Commit', associatedPullRequests: null }),
          ],
        },
      }),
      part(14, { state: 'OPEN' }),
      part(15, { state: 'OPEN', assignedActors: { totalCount: 1 } }),
      part(16, { state: 'OPEN', closing: { nodes: [pull(36, 'OPEN')] } }),
      // Neither of these says anything about work here.
      part(17, { state: 'OPEN', closing: { nodes: [pull(37, 'CLOSED'), pull(38, 'OPEN', ELSEWHERE)] } }),
      part(18, { closed: { nodes: [byPull(39, 'CLOSED'), byPull(40, 'MERGED', ELSEWHERE)] } }),
      part(14, { state: 'OPEN', repository: ELSEWHERE }),
    ]),
  );
  const found = await github.goalParts(REPO, 10);
  assert.deepEqual(
    found!.map(({ number, open, taken, pulls }) => [number, open, taken, pulls]),
    [
      [11, false, false, [31]],
      [12, false, false, []],
      [13, false, false, [33, 34]],
      [14, true, false, []],
      [15, true, true, []],
      [16, true, true, []],
      [17, true, false, []],
      [18, false, false, []],
      [null, true, false, []],
    ],
  );
  assert.deepEqual(sent[0]!.variables, { owner: 'org', name: 'project', goal: 10 });
});

test('a goal that GitHub does not show in full is an error, and one that does not exist is none', async () => {
  await assert.rejects(partsOf([part(11)], 2), isUpstream);
  await assert.rejects(partsOf([part(11), null]), isUpstream);
  await assert.rejects(partsOf([part(11, { closed: { nodes: [{ __typename: 'Other' }] } })]), isUpstream);
  await assert.rejects(partsOf([part(11, { closed: { nodes: [closedBy({ __typename: 'New' })] } })]));
  const empty = { data: { repository: { issue: null } } };
  await assert.rejects(reader(() => empty).github.goalParts(REPO, 10), isUpstream);
  const gone = { ...empty, errors: [{ type: 'NOT_FOUND', path: ['repository', 'issue'] }] };
  assert.equal(await reader(() => gone).github.goalParts(REPO, 10), null);
});

const changed = (number: number, over: object = {}) => ({
  ...{ number, state: 'MERGED', changedFiles: 1 },
  ...{ author: { __typename: 'User', login: 'someone', databaseId: 42 } },
  ...{ files: { nodes: [{ path: `docs/${number}.md` }] }, ...over },
});
/** Answers each question about these pull requests, and about any other with the smallest possible one. */
const files = (known: Record<number, object>) =>
  reader(({ variables }) => {
    const asked = Object.entries(variables).filter(([name]) => /^p\d+$/.test(name)) as [string, number][];
    return {
      data: {
        repository: Object.fromEntries(asked.map(([name, number]) => [name, changed(number, known[number])])),
      },
    };
  });

test('the files of merged pull requests are named, and those that did not fit are counted', async () => {
  const many = Array.from({ length: 100 }, (_, n) => ({ path: `a/${n}` }));
  const { github, sent } = files({
    2: { state: 'CLOSED' },
    3: { changedFiles: 140, files: { nodes: many }, author: null },
    4: { changedFiles: 0, files: { nodes: [] } },
  });
  const numbers = Array.from({ length: 30 }, (_, n) => n + 1);
  const found = await github.changedFiles(REPO, numbers);
  assert.equal(sent.length, 2, 'a few of them in each request');
  assert.equal(found.length, 29, 'one was closed without merging');
  assert.deepEqual(found[0], {
    ...{ number: 1, author: { login: 'someone', id: 42 }, files: ['docs/1.md'], more: 0 },
  });
  const [, large, nothing] = found;
  assert.deepEqual([large!.author, large!.files.length, large!.more], [null, 100, 40]);
  assert.deepEqual([nothing!.files, nothing!.more], [[], 0]);
  assert.deepEqual(await github.changedFiles(REPO, []), []);
  assert.equal(sent.length, 2, 'and none for nothing');
});

test('a list of files with a gap is an error, or a review would seem to cover more than it does', async () => {
  for (const over of [
    { changedFiles: 2 },
    { changedFiles: 200 },
    { files: null },
    { files: { nodes: [null] } },
    { number: 9 },
  ])
    await assert.rejects(files({ 1: over }).github.changedFiles(REPO, [1]), isUpstream, JSON.stringify(over));
  const gone = {
    data: { repository: { p0: null } },
    errors: [{ type: 'NOT_FOUND', path: ['repository', 'p0'] }],
  };
  await assert.rejects(reader(() => gone).github.changedFiles(REPO, [1]), isUpstream);
});

test('the fake answers the same questions', async () => {
  const github = new FakeGitHub();
  const fake: GitHubReader = github;
  github.addRepo({ ...REPO, head: 'a'.repeat(40) });
  assert.equal(await fake.goalParts(REPO, 10), null);
  github.addIssue(REPO, { number: 10 });
  github.addIssue(REPO, { number: 11, part_of: 10 });
  github.addIssue(REPO, { number: 12, part_of: 10, assignees: ['someone'] });
  github.addIssue(REPO, { number: 13 });
  const author = { login: 'dana', is_bot: false };
  await github.addPullRequest(REPO, { number: 31, author, state: 'merged', after: { 'a.md': 'new\n' } });
  await github.addPullRequest(REPO, { number: 32, author, state: 'closed', after: { 'b.md': 'new\n' } });
  github.closeIssue(REPO, 11, [31, 32]);
  assert.deepEqual(await fake.goalParts(REPO, 10), [
    { number: 11, open: false, taken: false, pulls: [31] },
    { number: 12, open: true, taken: true, pulls: [] },
  ]);
  const found = await fake.changedFiles(REPO, [31, 32]);
  assert.deepEqual(
    found.map(({ number, author, files, more }) => [number, author!.login, files, more]),
    [[31, 'dana', ['a.md'], 0]],
  );
});
