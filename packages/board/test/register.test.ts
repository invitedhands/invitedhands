import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKey, type RepoEntry, RepoListSchema } from '@invitedhands/protocol';
import { createHandler } from '../src/index.ts';
import { type Answer, MINUTE, policyText, REPO, World } from './world.ts';

/** A maintainer adds their own project without joining. GitHub is made up. */

/** Requests without a signature, each from the address that it names. */
function visitors(w: World): (address: string, ref?: unknown) => Promise<Answer> {
  const handle = createHandler(w.service, {
    now: () => w.now,
    anonymousPerMinute: 100_000,
    clientAddress: (request) => request.headers.get('x-test-address'),
    log: (entry) => w.logs.push(entry),
  });
  return async (address, ref = REPO) => {
    const headers = { 'x-test-address': address };
    const response = await handle(await w.sign(null, 'POST', '/v1/repositories', ref, headers));
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
}
const message = ({ body }: Answer): string => (body.error as { message: string }).message;
const project = (w: World, name: string, policy = policyText()) => {
  const ref = { owner: 'beta', name };
  w.addRepo(ref, policy);
  return ref;
};

test('a project is added without an account, and people can work on it at once', async () => {
  const w = await World.create();
  const add = visitors(w);
  const answer = await add('192.0.2.1');
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal((answer.body as unknown as RepoEntry).accepting, true);
  const list = await w.send(null, 'GET', '/v1/repositories');
  assert.deepEqual(RepoListSchema.parse(list.body).repositories.length, 1);
  assert.equal((await w.mustClaim(await w.person('ann'), ['implementer'])).task.issue.number, 1);
  // Once more says the same without reading anything, whoever asks.
  const calls = w.github.calls;
  assert.equal((await add('192.0.2.2')).status, 200);
  assert.equal(w.github.calls, calls);
});

test('it costs GitHub exactly what the same request costs an enrolled person', async () => {
  const costs: number[] = [];
  for (const signed of [true, false]) {
    const w = await World.create();
    const ann = await w.person('ann');
    const before = w.github.calls;
    if (signed) await w.register(ann);
    else assert.equal((await visitors(w)('192.0.2.1')).status, 200);
    costs.push(w.github.calls - before);
  }
  assert.equal(costs[0], costs[1]);
});

test('a wrong signature is refused and not treated as a request without one', async () => {
  const w = await World.create();
  const ann = await w.person('ann');
  const { key: stranger } = await generateKey();
  assert.equal((await w.send(stranger, 'POST', '/v1/repositories', REPO)).status, 401);
  const signed = await w.sign(ann.key, 'POST', '/v1/repositories', REPO);
  for (const name of ['signature', 'signature-input']) {
    const headers = new Headers(signed.headers);
    headers.delete(name);
    const half = new Request(signed.url, { method: 'POST', headers, body: JSON.stringify(REPO) });
    assert.equal((await w.deliver(half)).status, 401, `without ${name}`);
  }
  assert.equal(w.count('repositories'), 0);
});

test('missing and private projects get the same answer, and asking again costs nothing for two minutes', async () => {
  const w = await World.create();
  const add = visitors(w);
  const hidden = project(w, 'hidden');
  w.github.repo(hidden).is_public = false;
  const first = await add('192.0.2.1', hidden);
  const second = await add('192.0.2.1', { owner: 'beta', name: 'nothing' });
  assert.deepEqual([first.status, first.body], [second.status, second.body]);
  assert.equal(first.status, 422);
  assert.match(message(first), /^This project does not exist, or it is not public\./);

  // Remembered for everybody, so nobody can make it cost something by using many addresses, and nobody is counted.
  const calls = w.github.calls;
  for (let n = 0; n < 20; n++) assert.deepEqual((await add(`192.0.2.${n}`, hidden)).body, first.body);
  assert.equal(w.github.calls, calls);
  // Whoever has an account is asked nothing new and gets a fresh look.
  const ann = await w.person('ann');
  w.github.repo(hidden).is_public = true;
  assert.equal((await w.send(ann.key, 'POST', '/v1/repositories', hidden)).status, 200);
});

test('a maintainer who corrects the policy file can try again after two minutes', async () => {
  const w = await World.create();
  const add = visitors(w);
  const ref = project(w, 'gears', policyText('nonsense: true\n'));
  const refused = await add('192.0.2.1', ref);
  assert.equal(refused.status, 422);
  assert.match(message(refused), /nonsense/);
  w.addRepo(ref, policyText());
  w.now += 2 * MINUTE - 1;
  assert.equal((await add('192.0.2.1', ref)).status, 422);
  w.now += 1;
  assert.equal((await add('192.0.2.1', ref)).status, 200);
});

test('five new projects from one address and thirty from everybody in ten minutes, enrolled people aside', async () => {
  const w = await World.create();
  const add = visitors(w);
  let made = 0;
  const next = (address: string) => add(address, project(w, `gears${++made}`));
  for (let n = 0; n < 5; n++) assert.equal((await next('192.0.2.1')).status, 200);
  const calls = w.github.calls;
  const own = await next('192.0.2.1');
  assert.equal(own.status, 429);
  assert.match(message(own), /Wait ten minutes/);
  assert.equal(w.github.calls, calls, 'a refusal reads nothing');
  for (let n = 0; n < 25; n++) assert.equal((await next(`198.51.100.${n}`)).status, 200);
  const late = await next('203.0.113.1');
  assert.equal(late.status, 429);
  assert.match(message(late), /connected computer/);
  // What is listed already still answers, and people with a device have their own limit.
  assert.equal((await add('203.0.113.1', { owner: 'beta', name: 'gears1' })).status, 200);
  const ann = await w.person('ann');
  for (let n = 0; n < 5; n++) await w.register(ann, project(w, `cogs${n}`));
  w.now += 10 * MINUTE;
  assert.equal((await next('192.0.2.1')).status, 200);
});

test('one address with many wrong names cannot use up the limit for everybody else', async () => {
  const w = await World.create();
  const add = visitors(w);
  const codes: number[] = [];
  for (let n = 0; n < 60; n++)
    codes.push((await add('192.0.2.1', { owner: 'beta', name: `none${n}` })).status);
  assert.deepEqual([codes.filter((code) => code === 422).length, codes.at(-1)], [5, 429]);
  assert.equal((await add('198.51.100.1')).status, 200);
});

test('a project that the operator blocked stays blocked, and a pause holds for everybody', async () => {
  const w = await World.create();
  const add = visitors(w);
  await add('192.0.2.1');
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal((await add('192.0.2.1')).status, 403);
  await w.admin({ action: 'kill_switch', work: false, releases: true });
  const calls = w.github.calls;
  assert.equal((await add('192.0.2.1', project(w, 'gears'))).status, 503);
  assert.equal(w.github.calls, calls);
});

test('the address is never stored or logged', async () => {
  const w = await World.create();
  const add = visitors(w);
  await add('2001:db8:1:2::3');
  await add('192.0.2.77', { owner: 'beta', name: 'nothing' });
  const tables = w.driver.exec("SELECT name FROM sqlite_master WHERE type = 'table'");
  const stored = tables.map(({ name }) => JSON.stringify(w.driver.exec(`SELECT * FROM ${name}`))).join();
  for (const address of ['2001:db8', '192.0.2.77'])
    for (const text of [stored, JSON.stringify(w.logs)]) assert.ok(!text.includes(address));
});
