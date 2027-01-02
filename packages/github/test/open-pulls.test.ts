import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '../src/fake.ts';
import { type GitHubReader, GraphqlGitHub, type OpenPull, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

const REPO = { owner: 'org', name: 'project' };
const START = Date.UTC(2026, 11, 1, 10);
const MINUTE = 60_000;
const at = (minute: number): number => START + minute * MINUTE;
const iso = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;
const isUpstream = (error: unknown): boolean => error instanceof UpstreamError;
const commit = (number: number): string => number.toString(16).padStart(40, '0');

interface Sent {
  query: string;
  variables: Record<string, unknown>;
}
type Answer = (sent: Sent) => unknown;

function reader(answer: Answer): { github: GraphqlGitHub; sent: Sent[] } {
  const sent: Sent[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://api.github.com/graphql');
      const request = JSON.parse(String(init.body)) as Sent;
      sent.push(request);
      return new Response(JSON.stringify(answer(request)));
    }) as typeof fetch,
  });
  return { github, sent };
}

const hit = (number: number, more: object = {}): Record<string, unknown> => ({
  __typename: 'PullRequest',
  number,
  state: 'OPEN',
  isDraft: false,
  createdAt: iso(at(number)),
  updatedAt: iso(at(number)),
  headRefOid: commit(number),
  authorAssociation: 'NONE',
  repository: { nameWithOwner: 'Org/Project' },
  author: { __typename: 'User', login: 'someone', databaseId: 42 },
  labels: { totalCount: 1, nodes: [{ name: 'Docs' }] },
  ...more,
});
const found = (nodes: unknown[], hasNextPage = false): object => ({
  data: { repository: { nameWithOwner: 'Org/Project' }, search: { pageInfo: { hasNextPage }, nodes } },
});
const gone = { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'] }] };
const WANTED = { created_from: START, quiet_since: at(1000) };
const list = (nodes: unknown[], more = false, wanted = WANTED) =>
  reader(() => found(nodes, more)).github.listOpenPullRequests(REPO, wanted);

/** The part of GitHub's search that we use. The index holds what was true when it was written. */
function search(index: Record<string, unknown>[], live = index): Answer {
  const now = new Map(live.map((pull) => [pull.number, pull]));
  return ({ variables }) => {
    const words =
      /^repo:org\/project is:pr is:open draft:false created:>=(\S+) updated:<=(\S+) sort:created-asc$/;
    const [, from, until] = words.exec(String(variables.search)) ?? assert.fail(String(variables.search));
    const hits = index
      .filter((pull) => pull.state === 'OPEN' && pull.isDraft === false)
      .filter((pull) => String(pull.createdAt) >= from! && String(pull.updatedAt) <= until!)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return found(
      hits.slice(0, 100).map((pull) => now.get(pull.number) ?? null),
      hits.length > 100,
    );
  };
}

/** What a board does in one round. */
async function round(github: GitHubReader, created_from: number, quiet_since: number): Promise<OpenPull[]> {
  const all = new Map<number, OpenPull>();
  let from: number | null = created_from;
  for (let page = 0; from !== null; page++) {
    assert.ok(page < 20, 'asks forever');
    const { pulls, next_from } = await github.listOpenPullRequests(REPO, { created_from: from, quiet_since });
    assert.ok(pulls.length <= 100);
    assert.ok(next_from === null || next_from > from, 'no progress');
    for (const pull of pulls) all.set(pull.number, pull);
    from = next_from;
  }
  return [...all.values()];
}
const numbers = (pulls: OpenPull[]): number[] => pulls.map(({ number }) => number);
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

test('open pull requests come with one request, and the text of it holds dates in whole seconds', async () => {
  const { github, sent } = reader(() => found([hit(1)]));
  const page = await github.listOpenPullRequests(REPO, { created_from: START + 1, quiet_since: at(5) + 999 });
  assert.equal(page.next_from, null);
  assert.deepEqual(page.pulls, [
    {
      number: 1,
      created_at: at(1),
      head_commit: commit(1),
      author: { login: 'someone', id: 42 },
      author_kind: 'outside',
      labels: ['Docs'],
    },
  ]);
  assert.equal(sent.length, 1);
  assert.equal(
    sent[0]!.variables.search,
    'repo:org/project is:pr is:open draft:false created:>=2026-12-01T10:00:01Z updated:<=2026-12-01T10:05:00Z sort:created-asc',
  );
  assert.doesNotMatch(sent[0]!.query, /\b(?:body|bodyHTML|title|files|text)\b/, 'neither texts nor contents');
});

test('a name that could change the search is never sent', async () => {
  const { github, sent } = reader(() => found([]));
  for (const name of [
    'a is:issue',
    'a"',
    'a\nrepo:b/c',
    'a repo:b/c',
    '',
    '..',
    'a:b',
    'ä',
    'a/b',
    'a\u00a0b',
  ]) {
    const none = await github.listOpenPullRequests({ owner: 'org', name }, WANTED);
    assert.deepEqual(none, { pulls: [], next_from: null }, JSON.stringify(name));
    assert.equal(await github.pullRequestStates({ owner: 'org', name }, [1]), null, JSON.stringify(name));
  }
  for (const owner of ['org author:x', '-org', 'a_b', 'o'.repeat(40)]) {
    const none = await github.listOpenPullRequests({ owner, name: 'project' }, WANTED);
    assert.deepEqual(none, { pulls: [], next_from: null }, owner);
  }
  assert.equal(sent.length, 0);
});

test('an index that lags behind holds a pull request back, but never reports a wrong one', async () => {
  const index = [1, 2, 3, 4, 5, 6].map((number) => hit(number));
  const live = [
    hit(1, { state: 'MERGED' }),
    hit(2, { state: 'CLOSED' }),
    hit(3, { isDraft: true }),
    hit(4, { updatedAt: iso(at(21)), headRefOid: commit(99) }),
    hit(5),
  ];
  const { github } = reader(search(index, live));
  assert.deepEqual(numbers(await round(github, START, at(20))), [5], 'the sixth may no longer be seen');
  assert.deepEqual(numbers(await round(github, START, at(21))), [4, 5]);
  const late = reader(search(index.slice(1), index)).github;
  assert.deepEqual(numbers(await round(late, START, at(20))), [2, 3, 4, 5, 6], 'not in the index yet');
});

test('a page without anything usable still says where to go on', async () => {
  const changed = { updatedAt: iso(at(900)) };
  const many = range(1, 150).map((number) => hit(number));
  const live = many.map((pull) => (Number(pull.number) <= 100 ? { ...pull, ...changed } : pull));
  const { github, sent } = reader(search(many, live));
  const page = await github.listOpenPullRequests(REPO, { created_from: START, quiet_since: at(500) });
  assert.deepEqual(page, { pulls: [], next_from: at(100) });
  assert.deepEqual(numbers(await round(github, START, at(500))), range(101, 150));
  assert.equal(sent.length, 3);
});

test('all pages together hold every pull request in its order, also when many are from one second', async () => {
  const together = (from: number, to: number, minute: number): Record<string, unknown>[] =>
    range(from, to).map((number) => hit(number, { createdAt: iso(at(minute)) }));
  const { github } = reader(
    search([...together(1, 60, 1), ...together(61, 130, 2), ...together(131, 180, 3)]),
  );
  assert.deepEqual(numbers(await round(github, START, at(1000))), range(1, 180));

  const crowd = [hit(1), ...together(2, 251, 5), hit(300)];
  const seen = numbers(await round(reader(search(crowd)).github, START, at(1000)));
  assert.deepEqual(seen, [...range(1, 101), 300], 'comes to an end and reaches the later ones');
  const fewer = [hit(1), ...together(102, 251, 5), hit(300)];
  const next = numbers(await round(reader(search(fewer)).github, START, at(1000)));
  assert.deepEqual(next, [1, ...range(102, 201), 300], 'the others have their turn when the first are gone');
});

test('author and labels are reported as GitHub gives them', async () => {
  const one = async (more: object) => (await list([hit(1, more)])).pulls[0]!;
  const robot = { __typename: 'Bot', login: 'robot', databaseId: 7 };
  assert.deepEqual((await one({ author: robot })).author, { login: 'robot', id: 7 });
  assert.equal((await one({ author: robot, authorAssociation: 'MEMBER' })).author_kind, 'bot');
  assert.equal((await one({ authorAssociation: 'MEMBER' })).author_kind, 'member');
  assert.deepEqual((await one({ author: { __typename: 'Mannequin', login: 'old' } })).author, {
    login: 'old',
    id: null,
  });
  const deleted = await one({ author: null });
  assert.equal(deleted.author, null);
  assert.equal('author_kind' in deleted, false);
});

test('a list that is partial or answers another question is a failure', async () => {
  const wrong: [string, unknown][] = [
    ['an error next to complete data', { ...found([hit(1)]), errors: [{ type: 'FORBIDDEN' }] }],
    ['an error about the search', { ...found([]), errors: [{ type: 'NOT_FOUND', path: ['search'] }] }],
    ['no word about the search', { data: { repository: { nameWithOwner: 'Org/Project' } } }],
    ['no word about the repository', { data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } }],
    ['another repository', found([hit(1, { repository: { nameWithOwner: 'org/other' } })])],
    ['an issue', found([{ __typename: 'Issue', number: 1 }])],
    ['another order', found([hit(2), hit(1)])],
    ['an earlier date than asked for', found([hit(-1, { number: 1 })])],
    ['a time that is none', found([hit(1, { updatedAt: 'yesterday' })])],
    ['some of the labels', found([hit(1, { labels: { totalCount: 2, nodes: [{ name: 'a' }] } })])],
    ['others, but not where', found([null], true)],
  ];
  for (const [what, answer] of wrong)
    await assert.rejects(reader(() => answer).github.listOpenPullRequests(REPO, WANTED), isUpstream, what);
  assert.deepEqual(await reader(() => gone).github.listOpenPullRequests(REPO, WANTED), {
    pulls: [],
    next_from: null,
  });
});

const BOB = { __typename: 'User', login: 'bob', databaseId: 5 };
/** What GitHub says about each time that somebody closed it. */
const closedBy = (...actors: (object | null)[]): object => ({
  pageInfo: { hasPreviousPage: false },
  nodes: actors.map((actor) => ({ actor })),
});
const wrote = (...associations: string[]): object => ({
  pageInfo: { hasPreviousPage: false },
  nodes: associations.map((authorAssociation) => ({ authorAssociation })),
});
const OPENED = {
  ...{ headRepositoryOwner: BOB, author: BOB, authorAssociation: 'CONTRIBUTOR' },
  ...{ closed: closedBy(), comments: wrote(), reviews: wrote() },
};
const state = (number: number, more: object = {}): object => ({
  number,
  state: 'OPEN',
  headRefOid: commit(number),
  baseRefName: 'main',
  title: `Change ${number}`,
  ...OPENED,
  ...more,
});
const notFound = (index: number, type = 'NOT_FOUND'): object => ({ type, path: ['repository', `p${index}`] });

test('the states of up to 100 pull requests come with one request', async () => {
  const { github, sent } = reader(({ variables }) => {
    const asked = Object.entries(variables).filter(([key]) => /^p\d+$/.test(key));
    return { data: { repository: Object.fromEntries(asked.map(([key, n]) => [key, state(Number(n))])) } };
  });
  const all = range(1, 100).reverse();
  const states = await github.pullRequestStates(REPO, [...all, 100, 1]);
  assert.deepEqual(
    states?.map(({ number }) => number),
    all,
    'in the order asked for, each once',
  );
  assert.deepEqual(states?.[0], {
    number: 100,
    state: 'open',
    head_commit: commit(100),
    base_ref: 'main',
    title: 'Change 100',
    account: 5,
    closed_by_opener: false,
  });
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0]!.query, /\b(?:body|bodyHTML|files|text)\b/);
  await assert.rejects(github.pullRequestStates(REPO, range(1, 101)), RangeError, 'nothing is cut silently');
  assert.deepEqual(await github.pullRequestStates(REPO, [0, -1, 1.5, 2 ** 31, Number.NaN]), []);
  assert.deepEqual(await github.pullRequestStates(REPO, []), []);
  assert.equal(sent.length, 1);
});

test('all pull requests from one branch name come with one request, or none', async () => {
  const branch = 'invitedhands/issue-1-abc';
  const from = (number: number, more: object = {}): object => ({
    ...{ number, state: 'CLOSED', headRefName: branch, headRefOid: commit(number), baseRefName: 'main' },
    createdAt: '2026-01-02T03:04:05Z',
    ...OPENED,
    ...more,
  });
  const ask = (nodes: object[], totalCount = nodes.length) => {
    const { github, sent } = reader(() => ({
      data: { repository: { pullRequests: { totalCount, nodes } } },
    }));
    return { answer: github.pullRequestsFrom(REPO, branch), sent };
  };
  const { answer, sent } = ask([
    from(9),
    from(8, { headRepositoryOwner: null, author: { __typename: 'User', login: 'ann', databaseId: 6 } }),
    from(7, { headRepositoryOwner: { __typename: 'Organization', login: 'org' }, author: null }),
  ]);
  assert.deepEqual(
    (await answer)!.map(({ number, state, account }) => [number, state, account]),
    [
      [9, 'closed', 5],
      [8, 'closed', 6],
      [7, 'closed', null],
    ],
  );
  assert.equal(sent[0]!.variables.branch, branch);
  assert.equal(await reader(() => gone).github.pullRequestsFrom(REPO, branch), null);
  await assert.rejects(ask([from(9)], 101).answer, isUpstream, 'one could be missing');
  await assert.rejects(ask([from(9, { headRefName: 'other' })]).answer, isUpstream);
});

test('whoever opened it closed it only when GitHub names nobody else for any time that it was closed', async () => {
  const boss = { __typename: 'User', login: 'boss', databaseId: 1 };
  const gone = { __typename: 'User', login: 'ghost' };
  const older = { pageInfo: { hasPreviousPage: true }, nodes: [{ actor: BOB }] };
  const unseen = { pageInfo: { hasPreviousPage: true }, nodes: [{ authorAssociation: 'NONE' }] };
  for (const [expected, why, more] of [
    [true, 'by whoever opened it', { closed: closedBy(BOB) }],
    [true, 'again and again', { closed: closedBy(BOB, BOB) }],
    [
      true,
      'the copy belongs to somebody else than the author',
      { author: boss, closed: closedBy(boss, BOB) },
    ],
    [true, 'strangers wrote there', { closed: closedBy(BOB), comments: wrote('NONE', 'CONTRIBUTOR') }],
    [false, 'the project wrote there', { closed: closedBy(BOB), comments: wrote('MEMBER', 'NONE') }],
    [false, 'the project reviewed it', { closed: closedBy(BOB), reviews: wrote('COLLABORATOR') }],
    [false, 'whoever opened it is of the project', { closed: closedBy(BOB), authorAssociation: 'OWNER' }],
    [false, 'by the project', { closed: closedBy(boss) }],
    [false, 'by the project before', { closed: closedBy(boss, BOB) }],
    [false, 'GitHub names nobody', { closed: closedBy(null) }],
    [
      false,
      'an account without a number',
      { author: gone, headRepositoryOwner: null, closed: closedBy(gone) },
    ],
    [false, 'there is more than we see', { closed: older }],
    [false, 'older comments are out of sight', { closed: closedBy(BOB), comments: unseen }],
    [false, 'older reviews are out of sight', { closed: closedBy(BOB), reviews: unseen }],
    [false, 'no word about it', {}],
    [false, 'it was opened again', { state: 'OPEN', closed: closedBy(BOB) }],
  ] as const) {
    const one = state(1, { state: 'CLOSED', ...more });
    const { github } = reader(() => ({ data: { repository: { p0: one } } }));
    assert.equal((await github.pullRequestStates(REPO, [1]))![0]!.closed_by_opener, expected, why);
  }
});

test('open, closed and merged are told apart, and only an explicit "not found" leaves a number out', async () => {
  const ask = (repository: object | null, errors?: object[]) =>
    reader(() => ({ data: { repository }, errors })).github.pullRequestStates(REPO, [1, 2, 3]);
  const three = { p0: state(1), p1: state(2, { state: 'CLOSED' }), p2: state(3, { state: 'MERGED' }) };
  assert.deepEqual(
    (await ask(three))?.map((pull) => pull.state),
    ['open', 'closed', 'merged'],
  );
  const without = { ...three, p1: null };
  assert.deepEqual(
    (await ask(without, [notFound(1)]))?.map(({ number }) => number),
    [1, 3],
  );
  assert.equal(await reader(() => gone).github.pullRequestStates(REPO, [1]), null);

  await assert.rejects(ask(without), isUpstream, 'no word about the second');
  await assert.rejects(ask({ p0: state(1), p1: state(2) }), isUpstream, 'no word about the third');
  await assert.rejects(ask(without, [notFound(1, 'FORBIDDEN')]), isUpstream);
  await assert.rejects(ask(without, [notFound(0)]), isUpstream, 'about another one');
  await assert.rejects(ask(three, [notFound(1)]), isUpstream, 'found and not found');
  await assert.rejects(ask(three, [{ type: 'RATE_LIMITED' }]), isUpstream);
  await assert.rejects(ask({ ...three, p1: state(9) }), isUpstream, 'another number');
  await assert.rejects(ask({ ...three, p1: state(2, { headRefOid: 'main' }) }), isUpstream);
  await assert.rejects(ask(null), isUpstream);
});

test('the fake lists and reports pull requests like the real reader', async () => {
  const github = new FakeGitHub();
  const repo = github.addRepo({ ...REPO, head: commit(1) });
  const add = (number: number, minute: number, more: object = {}, snapshot: object = {}) =>
    github.addPullRequest(REPO, { number, snapshot: { created_at: at(minute), ...snapshot }, ...more });
  await add(5, 1, { author: { login: 'robot', is_bot: true } }, { labels: ['Docs'], title: 'Five' });
  await add(4, 2, { updated_at: at(30) });
  await add(3, 2);
  await add(2, 0, { is_draft: true });
  await add(1, 0, { state: 'merged', base_ref: 'next' });
  await add(6, -1);
  github.calls = 0;
  const quiet = await github.listOpenPullRequests(REPO, { created_from: at(0), quiet_since: at(29) });
  assert.equal(github.calls, 1);
  assert.deepEqual(numbers(quiet.pulls), [5, 3]);
  const id = (await github.readPullRequest({ ...REPO, number: 5 }))?.author?.id;
  assert.equal(typeof id, 'number', 'a bot has an account number as well');
  assert.deepEqual(quiet.pulls[0], {
    number: 5,
    created_at: at(1),
    head_commit: 'e'.repeat(40),
    author: { login: 'robot', id },
    author_kind: 'bot',
    labels: ['Docs'],
  });
  assert.deepEqual(numbers(await round(github, at(0), at(30))), [5, 3, 4], 'nothing happened since then');
  assert.deepEqual(numbers(await round(github, 0, at(30))), [6, 5, 3, 4]);

  repo.pulls.set(9, {
    number: 9,
    state: 'closed',
    author: 'x',
    head_ref: 'fix',
    head_commit: commit(9),
    head_owner: 'x',
    base_ref: 'main',
  });
  github.calls = 0;
  const by = (account: number) => ({ account, closed_by_opener: false });
  assert.deepEqual(await github.pullRequestStates(REPO, [9, 5, 77, 1]), [
    { number: 9, state: 'closed', head_commit: commit(9), base_ref: 'main', title: 'Untitled', ...by(1002) },
    { number: 5, state: 'open', head_commit: 'e'.repeat(40), base_ref: 'main', title: 'Five', ...by(1000) },
    {
      number: 1,
      state: 'merged',
      head_commit: 'e'.repeat(40),
      base_ref: 'next',
      title: 'Untitled',
      ...by(1001),
    },
  ]);
  assert.equal(github.calls, 1);
  assert.equal('updated_at' in (await github.readPullRequest({ ...REPO, number: 4 }))!, false);
  const other = { owner: 'org', name: 'other' };
  assert.equal(await github.pullRequestStates(other, [1]), null);
  assert.deepEqual(await github.listOpenPullRequests(other, WANTED), { pulls: [], next_from: null });
  await assert.rejects(github.pullRequestStates(REPO, range(1, 101)), RangeError);

  for (const number of range(100, 349)) await add(number, 40);
  await add(500, 50);
  const crowd = numbers(await round(github, at(40), at(60)));
  assert.deepEqual(crowd, [...range(100, 199), 500], 'comes to an end like the real one');
  github.outage = 'down';
  await assert.rejects(github.listOpenPullRequests(REPO, WANTED), isUpstream);
  await assert.rejects(github.pullRequestStates(REPO, [1]), isUpstream);
});
