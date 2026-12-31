import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '../src/fake.ts';
import { type GitHubReader, GraphqlGitHub, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

const START = Date.UTC(2026, 11, 1, 10);
const SINCE = Date.UTC(2015, 0, 1);
const iso = (time: number): string => new Date(time).toISOString().replace('.000Z', 'Z');

function reader(answer: unknown): { github: GraphqlGitHub; searches: string[] } {
  const searches: string[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (_url: string, init: RequestInit) => {
      searches.push((JSON.parse(String(init.body)) as { variables: { search: string } }).variables.search);
      return new Response(JSON.stringify(answer));
    }) as typeof fetch,
  });
  return { github, searches };
}
const hit = (name: string, minute: number, over: object = {}): object => ({
  __typename: 'Issue',
  createdAt: iso(START + minute * 60_000),
  repository: {
    ...{ name, isPrivate: false, isFork: false, isArchived: false, isDisabled: false },
    owner: { __typename: 'User', login: 'Org', createdAt: iso(SINCE) },
    policy: { __typename: 'Blob', oid: 'b'.repeat(40) },
    ...over,
  },
});
const page = (nodes: unknown[], hasNextPage = false): object => ({
  data: { search: { pageInfo: { hasNextPage }, nodes } },
});
const names = ({ projects }: Awaited<ReturnType<GitHubReader['findProjects']>>): string[] =>
  projects.map(({ name }) => name);

test('the search asks for open issues or pull requests with our label, by change or by age', async () => {
  const { github, searches } = reader(page([]));
  await github.findProjects('issue', null);
  await github.findProjects('pull_request', START);
  assert.deepEqual(searches, [
    'label:"ai-contribution-welcome" is:issue is:open archived:false sort:updated-desc',
    'label:"ai-check-welcome" is:pr is:open archived:false created:>=2026-12-01T10:00:00Z sort:created-asc',
  ]);
});

test('only public projects with the policy file count, and each of them once', async () => {
  const nodes = [
    ...[hit('one', 1), hit('One', 2), hit('two', 3)],
    hit('label-only', 4, { policy: null }),
    hit('a-folder', 5, { policy: { __typename: 'Tree', oid: 'c'.repeat(40) } }),
    ...['isPrivate', 'isFork', 'isArchived', 'isDisabled'].map((flag) => hit(flag, 6, { [flag]: true })),
    hit('ownerless', 7, { owner: null }),
    ...[null, { __typename: 'Issue' }],
  ];
  const answer = await reader(page(nodes)).github.findProjects('issue', null);
  assert.deepEqual(names(answer), ['One', 'two']);
  assert.deepEqual(answer.projects[1], {
    owner: 'Org',
    name: 'two',
    owner_since: SINCE,
    policy: 'b'.repeat(40),
  });
});

test('the walk goes on where a page ended, and always comes further', async () => {
  const ask = async (more: boolean, minutes: number[], from: number | null) =>
    (
      await reader(
        page(
          minutes.map((minute) => hit('one', minute)),
          more,
        ),
      ).github.findProjects('issue', from)
    ).next_from;
  assert.equal(await ask(true, [1, 2], null), null, 'the newest ones are not a walk');
  assert.equal(await ask(false, [1, 2], START), null);
  assert.equal(await ask(true, [1, 2], START), START + 2 * 60_000);
  // A page full of the same second would come again for ever.
  assert.ok((await ask(true, [0, 0], START))! > START);
});

test('an answer without a search is an error and not an empty list', async () => {
  const limited = { ...page([hit('one', 1)]), errors: [{ type: 'RATE_LIMITED' }] };
  for (const answer of [{ data: {} }, { data: { search: null } }, limited])
    await assert.rejects(reader(answer).github.findProjects('issue', null), UpstreamError);
});

test('a project that GitHub does not show to us does not hide the others', async () => {
  const errors = [{ type: 'FORBIDDEN', path: ['search', 'nodes', 0, 'repository'] }];
  const answer = { ...page([{ ...hit('closed', 1), repository: null }, hit('one', 2)]), errors };
  assert.deepEqual(names(await reader(answer).github.findProjects('issue', null)), ['one']);
});

test('the made-up GitHub walks through all of them in the same way', async () => {
  const github = new FakeGitHub();
  const wanted: string[] = [];
  for (let n = 0; n < 250; n++) {
    const ref = { owner: `o${n}`, name: 'r' };
    github.addRepo({
      ...ref,
      head: 'a'.repeat(40),
      files: { '.github/ai-contributions.yml': 'version: 1\n' },
    });
    github.addIssue(ref, { number: 1, labels: ['ai-contribution-welcome'], created_at: START + n * 1000 });
    wanted.push(ref.owner);
  }
  const seen = new Set<string>();
  let from: number | null = 0;
  let pages = 0;
  for (; from !== null && pages < 10; pages++) {
    const answer: Awaited<ReturnType<GitHubReader['findProjects']>> = await github.findProjects(
      'issue',
      from,
    );
    for (const { owner } of answer.projects) seen.add(owner);
    from = answer.next_from;
  }
  assert.deepEqual([...seen].sort(), wanted.sort());
  assert.equal(pages, 3);
});
