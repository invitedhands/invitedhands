import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphqlGitHub, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

const BEFORE = Date.parse('2025-12-29T00:00:00Z');
const OLD = '2023-05-01T10:00:00Z';

function reader(...answers: object[]) {
  const sent: { query: string; variables: Record<string, string> }[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(answers[sent.length - 1]));
    }) as typeof fetch,
  });
  return { sent, github };
}
const pull = (repo: string, over: object = {}) => {
  const [owner, name] = repo.split('/');
  return {
    mergedAt: OLD,
    author: { login: 'Maya' },
    mergedBy: { login: 'keeper' },
    repository: { name, isPrivate: false, owner: { login: owner } },
    ...over,
  };
};
const maya = (...nodes: object[]) => ({
  data: { user: { login: 'Maya', databaseId: 7, createdAt: '2020-01-01T00:00:00Z' }, search: { nodes } },
});

test('only what others merged for this account long ago counts, once for each owner', async () => {
  const { github, sent } = reader(
    maya(
      pull('tools/hammer'),
      pull('tools/saw'),
      pull('books/atlas'),
      pull('maya/own'),
      pull('mine/by-myself', { mergedBy: { login: 'maya' } }),
      pull('new/late', { mergedAt: '2026-03-01T00:00:00Z' }),
      pull('gone/nobody', { mergedBy: null }),
      pull('else/other', { author: { login: 'mallory' } }),
    ),
  );
  const past = await github.readPast('maya', BEFORE);
  assert.deepEqual(past, {
    id: 7,
    since: Date.parse('2020-01-01T00:00:00Z'),
    merged: [
      { owner: 'tools', name: 'hammer' },
      { owner: 'books', name: 'atlas' },
    ],
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.variables.search!, /is:merged .*author:maya .*-user:maya .*merged:<2025-12-29/);
});

test('somebody with hundreds of changes in one project is asked about again, without its owner', async () => {
  const { github, sent } = reader(
    maya(...Array.from({ length: 100 }, () => pull('tools/hammer'))),
    maya(pull('books/atlas')),
  );
  const past = await github.readPast('maya', BEFORE);
  assert.deepEqual(
    past!.merged.map(({ owner }) => owner),
    ['tools', 'books'],
  );
  assert.match(sent[1]!.variables.search!, /-user:tools/);
});

test('a project shows when it got its first star and since when people had something merged there', async () => {
  const user = (login: string, mergedAt = OLD) => ({ mergedAt, author: { __typename: 'User', login } });
  const hammer = {
    stargazers: { edges: [{ starredAt: '2021-02-03T00:00:00Z' }] },
    pullRequests: {
      nodes: [
        user('ann', '2024-01-01T00:00:00Z'),
        user('Ann'),
        user('bob'),
        { mergedAt: OLD, author: { __typename: 'Bot', login: 'updates' } },
        { mergedAt: OLD, author: { __typename: 'Mannequin', login: 'imported' } },
        { mergedAt: OLD, author: null },
      ],
    },
  };
  const empty = { stargazers: { edges: [] }, pullRequests: { nodes: [] } };
  const { github } = reader({ data: { r0: hammer, r1: empty } });
  const repos = [
    { owner: 'tools', name: 'hammer' },
    { owner: 'books', name: 'atlas' },
  ];
  assert.deepEqual(await github.readProjects(repos), [
    {
      repo: repos[0],
      first_star: Date.parse('2021-02-03T00:00:00Z'),
      authors: [Date.parse(OLD), Date.parse(OLD)],
    },
    { repo: repos[1], first_star: null, authors: [] },
  ]);
});

test('an answer in another shape is no answer, so nobody becomes known by it', async () => {
  await assert.rejects(
    reader({ data: { user: { login: 'maya' } } }).github.readPast('maya', BEFORE),
    UpstreamError,
  );
  const { github } = reader({ data: { r0: { stargazers: null } } });
  await assert.rejects(github.readProjects([{ owner: 'tools', name: 'hammer' }]), UpstreamError);
});
