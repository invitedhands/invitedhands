import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '../src/fake.ts';
import { GraphqlGitHub, UpstreamError } from '../src/index.ts';

/** Answers are constructed from the public schema and documentation. They were not recorded from GitHub. */

function ask(answer: object, logins: string[]) {
  const sent: { query: string; variables: Record<string, string> }[] = [];
  const github = new GraphqlGitHub({
    token: () => 'test-token',
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(answer));
    }) as typeof fetch,
  });
  return { sent, accounts: github.readAccounts(logins) };
}
const missing = (key: string, type = 'NOT_FOUND') => ({ type, path: [key], message: 'Could not resolve' });
const SINCE = '2020-01-01T00:00:00Z';
const maya = { login: 'Maya', databaseId: 7, createdAt: SINCE };

test('one request says who has the names today, and a name that nobody has is left out', async () => {
  const { sent, accounts } = ask({ data: { u0: maya, u1: null }, errors: [missing('u1')] }, ['maya', 'gone']);
  assert.deepEqual(await accounts, [{ login: 'Maya', id: 7, since: SINCE }]);
  assert.equal(sent.length, 1);
  // A name is never a part of the question itself.
  assert.doesNotMatch(sent[0]!.query, /maya|gone/);
  assert.deepEqual(sent[0]!.variables, { u0: 'maya', u1: 'gone' });
});

test('an answer with a gap is no answer', async () => {
  for (const answer of [
    { data: { u0: maya, u1: null } },
    { data: { u0: maya } },
    { data: { u0: maya, u1: null }, errors: [missing('u1', 'FORBIDDEN')] },
    { data: { u0: { login: 'maya' }, u1: null }, errors: [missing('u1')] },
    { data: null, errors: [missing('u0')] },
  ])
    await assert.rejects(ask(answer, ['maya', 'gone']).accounts, UpstreamError);
});

test('GitHub is not asked for what cannot be a name, and never for more than 100', async () => {
  for (const login of ['', '-maya', 'a'.repeat(40), 'app[bot]', '../user', 'org/team']) {
    const { sent, accounts } = ask({}, [login]);
    assert.deepEqual([await accounts, sent.length], [[], 0], login);
  }
  await assert.rejects(
    ask(
      {},
      Array.from({ length: 101 }, (_, n) => `a${n}`),
    ).accounts,
    RangeError,
  );
});

test('the made-up GitHub answers the same way', async () => {
  const github = new FakeGitHub();
  github.nobody.add('gone');
  github.numbers.set('zoe', 5);
  assert.deepEqual(await github.readAccounts(['maya', 'Gone', 'Zoe']), [
    { login: 'maya', id: 1000, since: SINCE },
    { login: 'Zoe', id: 5, since: SINCE },
  ]);
});
