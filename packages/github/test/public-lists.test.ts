import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PortCache, type PublicIssuePort } from '@invitedhands/interop';
import { PublicLists, UpstreamError } from '../src/index.ts';

const repo = { owner: 'org', name: 'project' };
const issue = {
  number: 3,
  title: 't',
  body: null,
  user: null,
  labels: ['a', { name: 'b' }],
  updated_at: '2026-12-01T00:00:00Z',
};
const comment = (body: string): object => ({
  body,
  user: { login: 'x' },
  created_at: '2026-12-01T00:00:00Z',
});

function lists(answer: (url: URL) => Response): { port: PublicLists; seen: string[] } {
  const seen: string[] = [];
  const port = new PublicLists({
    fetch: (async (address: string) => {
      const url = new URL(address);
      seen.push(url.pathname + url.search);
      return answer(url);
    }) as typeof fetch,
  });
  return { port, seen };
}

test('open issues come without pull requests, and a longer list is reported as incomplete', async () => {
  const body = JSON.stringify([issue, { ...issue, number: 4, pull_request: {} }]);
  const short = await lists(() => new Response(body)).port.openIssues(repo);
  assert.deepEqual(
    short.items.map((item) => [item.number, item.body, item.author, item.labels]),
    [[3, '', null, ['a', 'b']]],
  );
  assert.equal(short.complete, true);
  const headers = { link: '<https://api.github.com/x?page=2>; rel="next"' };
  assert.equal((await lists(() => new Response(body, { headers })).port.openIssues(repo)).complete, false);
});

/** Like GitHub: the oldest first, 100 on a page. */
function thread(comments: { body: string; hours_ago: number }[]): (url: URL) => Response {
  const all = comments.map(({ body, hours_ago }) => ({
    ...comment(body),
    created_at: new Date(Date.now() - hours_ago * 3_600_000).toISOString(),
  }));
  return ({ searchParams }) => {
    const wanted = all.filter((one) => one.created_at >= (searchParams.get('since') ?? ''));
    const from = (Number(searchParams.get('page') ?? 1) - 1) * 100;
    const next = '<https://api.github.com/x?per_page=100&page=2>; rel="next"';
    const headers = wanted.length > from + 100 ? { link: next } : undefined;
    return new Response(JSON.stringify(wanted.slice(from, from + 100)), headers && { headers });
  };
}

test('a claim of today is read however many older comments there are, and also with a newer one behind it', async () => {
  const old = Array.from({ length: 499 }, () => ({ body: 'old', hours_ago: 900 }));
  const today = [
    { body: 'I claim this', hours_ago: 2 },
    { body: 'Thank you', hours_ago: 1 },
  ];
  const { port, seen } = lists(thread([...old, ...today]));
  const page = await port.comments(repo, 9);
  assert.deepEqual(
    page.items.map(({ body }) => body),
    ['I claim this', 'Thank you'],
  );
  assert.equal(page.complete, true);
  assert.equal(seen.length, 1);
  const busy = lists(thread(Array.from({ length: 101 }, () => ({ body: 'today', hours_ago: 1 }))));
  assert.equal((await busy.port.comments(repo, 9)).complete, false);
});

test('failures are errors with a waiting time, and hostile names never reach the network', async () => {
  const limited = lists(() => new Response('', { status: 429, headers: { 'retry-after': '90' } }));
  await assert.rejects(
    limited.port.openIssues(repo),
    (error: unknown) => error instanceof UpstreamError && error.retry_after_s === 90,
  );
  const yesterday = JSON.stringify([{ ...issue, updated_at: 'yesterday' }]);
  for (const body of ['{}', '[{}]', 'not JSON', yesterday])
    await assert.rejects(lists(() => new Response(body)).port.openIssues(repo), UpstreamError, body);
  const hostile = lists(() => new Response('[]'));
  for (const name of ['..', 'a/b', 'a?b'])
    await assert.rejects(hostile.port.openIssues({ owner: 'org', name }), UpstreamError);
  await assert.rejects(hostile.port.openIssues({ owner: '-org', name: 'project' }), UpstreamError);
  assert.equal(hostile.seen.length, 0);
});

test('it fits the interoperability layer and shares its cache', async () => {
  const { port, seen } = lists(() => new Response(JSON.stringify([issue])));
  const contract: PublicIssuePort = port;
  const cache = new PortCache(contract);
  await Promise.all([1, 2, 3].map((now) => cache.at(now).openIssues(repo)));
  assert.equal(seen.length, 1);
});
