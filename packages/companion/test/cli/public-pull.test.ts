import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BoardClient } from '../../src/client.ts';
import type { Context } from '../../src/context.ts';
import { findOpened } from '../../src/flow/hand-over.ts';
import { publicCopy, publicPull } from '../../src/github-public.ts';
import type { HistoryEntry } from '../../src/state/history.ts';

/** Which pull request counts, when GitHub is asked without a login. */

const REPO = { owner: 'acme', name: 'widgets' };
const pull = (number: number, { base = 'main', owner = 'author', title = 'Fix it', ref = 'fix' } = {}) => ({
  ...{ number, title, body: null },
  head: { ref, sha: 'a'.repeat(40), user: { login: 'author' }, repo: { full_name: `${owner}/widgets` } },
  base: { ref: base },
});

const answering = (all: object[]) => {
  const pages: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const { searchParams } = new URL(String(input));
    pages.push(searchParams.get('page')!);
    const from = (Number(searchParams.get('page')) - 1) * Number(searchParams.get('per_page'));
    return Response.json(all.slice(from, from + Number(searchParams.get('per_page'))));
  };
  return { fetcher, pages };
};
const other = Array.from({ length: 104 }, (_, index) => pull(index + 1, { base: 'old' }));

test('the pull request is found also behind many others from the same branch', async () => {
  const { fetcher, pages } = answering([...other, pull(200)]);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { base: 'main' }), 200);
  assert.deepEqual(pages, ['1', '2']);
});

test('one into another branch or from another copy does not count', async () => {
  const { fetcher } = answering([pull(1, { base: 'old' }), pull(2, { owner: 'somebody' })]);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { base: 'main' }), null);
});

test('of several, the one with our title is meant, and a reworded title still counts', async () => {
  const { fetcher } = answering([pull(1, { title: 'Another' }), pull(2)]);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { title: 'Fix it' }), 2);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { title: 'Reworded' }), 1);
});

test('a pull request or a copy of another account with the same name does not count', async () => {
  const mine = pull(1);
  const { fetcher } = answering([{ ...mine, head: { ...mine.head, user: { login: 'author', id: 7 } } }]);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { account: 7 }), 1);
  assert.equal(await publicPull(fetcher, REPO, 'author', 'fix', { account: 8 }), null);
  const copy: typeof fetch = async () =>
    Response.json({ name: 'widgets', fork: true, parent: { full_name: 'acme/widgets' }, owner: { id: 7 } });
  assert.equal(await publicCopy(copy, REPO, 'author', 7), 'widgets');
  assert.equal(await publicCopy(copy, REPO, 'author', 8), null);
});

test('the base branch is read from its own place in the address of the page', async () => {
  for (const [page, base] of [
    ['https://github.com/acme/compare/compare/release%2F1.0...author:compare:fix?expand=1', 'release/1.0'],
    ['https://github.com/acme/widgets/compare/%...author:widgets:fix', null],
  ] as const) {
    const asked: (string | null)[] = [];
    const ctx = {
      deps: {
        fetch: async (input: string | URL | Request) => {
          asked.push(new URL(String(input)).searchParams.get('base'));
          return Response.json([]);
        },
      },
      sent: { find: () => ({ number: null, page, text: 'Fix it', reported: false }) },
    } as unknown as Context;
    const entry = { ...REPO, issue: 1, candidate: `sha256:${'a'.repeat(64)}` } as unknown as HistoryEntry;
    assert.equal(await findOpened(ctx, {} as BoardClient, { login: 'author' }, entry), null);
    assert.deepEqual(asked, [base], page);
  }
});
