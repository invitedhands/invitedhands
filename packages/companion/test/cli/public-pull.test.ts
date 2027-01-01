import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicPull } from '../../src/github-public.ts';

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
