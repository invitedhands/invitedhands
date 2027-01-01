import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ClaimResponse, RepoEntry } from '@invitedhands/protocol';
import type { BoardClient } from '../../src/client.ts';
import { type Claimed, waitsForOthers } from '../../src/flow/claim.ts';
import { content, Program } from './agent-program.ts';
import { Person, type PersonOptions, reviewWaiting, World, withRole } from './helpers.ts';

/** "There is no job" says when projects wait for a kind of help that this person did not choose. */

const WRITING = 'Projects are waiting for someone to write changes right now.';
const REVIEWS = 'Projects are waiting for reviews right now.';
const HINT = /Projects are waiting/;

async function volunteer(t: TestContext, world: World, part: string, options: PersonOptions = {}) {
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now, ...options });
  await person.join(world, [...withRole(part), '--board', world.config.origin]);
  return person;
}

/** A project with one issue that somebody can begin now. */
async function issueWaiting(): Promise<World> {
  const world = await World.create();
  const other = world.fetch(`${world.config.origin}/v1/repositories`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ owner: 'acme', name: 'widgets' }),
  });
  assert.ok((await other).ok);
  return world;
}

test('somebody who only reviews hears that changes wait to be written, also in the assistant', async (t) => {
  const world = await issueWaiting();
  const person = await volunteer(t, world, 'review');
  const { text } = await person.run(['work']);
  assert.match(text, new RegExp(`${WRITING} To allow that too, run: invitedhands setup`));

  const program = await new Program(person).start();
  const reply = content(await program.call('next_session'));
  await program.close();
  assert.equal(reply.outcome, 'no_job');
  assert.match(String(reply.note), new RegExp(WRITING));

  const plugin = { env: { ...person.env, CLAUDE_PLUGIN_ROOT: '/plugin' } };
  assert.match((await person.run(['work'], [], true, plugin)).text, /type: \/invitedhands:setup/);
  // Whoever asked for one kind of job did not ask what else there is.
  assert.doesNotMatch((await person.run(['work', '--role', 'correctness'])).text, HINT);
});

test('somebody who only writes hears that changes wait for reviews', async (t) => {
  const { world } = await reviewWaiting(t);
  const person = new Person(t, 'grace', { fetch: world.fetch, now: () => world.now });
  await person.join(world, [...withRole('write'), '--board', world.config.origin]);
  const { text } = await person.run(['work']);
  assert.match(text, new RegExp(`no job for you[\\s\\S]*${REVIEWS}`));
});

test('no hint when nothing waits, or when the list of projects cannot be read', async (t) => {
  const empty = await World.create();
  const idle = await volunteer(t, empty, 'review');
  const nothing = await idle.run(['work']);
  assert.match(nothing.text, /There is no job for you/);
  assert.doesNotMatch(nothing.text, HINT);

  const world = await issueWaiting();
  const broken: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET' && request.url.endsWith('/v1/repositories'))
      return new Response('no', { status: 500 });
    return world.fetch(request);
  };
  const person = await volunteer(t, world, 'review', { fetch: broken });
  const { code, text } = await person.run(['work']);
  assert.equal(code, 0, text);
  assert.match(text, /There is no job for you/);
  assert.doesNotMatch(text, HINT);
});

test('a reason of the board, a named check and an ignored project give no hint', async () => {
  const entry = { owner: 'acme', name: 'widgets', implementations_wanted: 1 } as RepoEntry;
  const client = { repositories: async () => [entry] } as unknown as BoardClient;
  const claimed = (over: Partial<Claimed['request']>, says: string[] = []): Claimed => ({
    request: { roles: ['correctness'], repositories: [], profiles: [], ...over },
    answer: { reasons: says.map((one) => ({ says: one })), retry_after_s: 60 } as unknown as ClaimResponse,
    more: () => undefined,
  });
  const ask = (one: Claimed, ignored = false) => waitsForOthers(client, one, () => ignored);
  assert.equal(await ask(claimed({})), WRITING);
  assert.equal(await ask(claimed({}, ['nothing_waiting'])), WRITING);
  assert.equal(await ask(claimed({}, ['enough_today'])), null);
  assert.equal(await ask(claimed({ named: true })), null);
  assert.equal(await ask(claimed({}), true), null);
  // Only the projects that were asked.
  assert.equal(await ask(claimed({ repositories: [{ owner: 'other', name: 'one' }] })), null);
});
