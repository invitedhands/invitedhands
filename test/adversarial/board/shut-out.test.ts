import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proofText } from '@invitedhands/github';
import { generateKey } from '@invitedhands/protocol';
import { World } from '../../../packages/board/test/world.ts';
import { UpstreamError } from '../../../packages/github/src/index.ts';

/**
 * Anybody can connect, so what is left at the door is who is shut out and whose account is too young. Shut out is the
 * account and not its name, and only whoever shows that the account is theirs hears anything about it.
 */

/** With the right proof, unless there is another one. What the board says, or 200. */
async function connect(w: World, login: string, gist?: (text: string) => string): Promise<string | number> {
  const { key } = await generateKey();
  const right = await w.enrolment(login, key);
  const proof = gist && { kind: 'gist', gist_id: gist(proofText(key.deviceId, w.config.origin)) };
  const body = proof ? { ...right, proof } : right;
  const answer = await w.send<{ error?: { says: string } }>(key, 'POST', '/v1/devices', body);
  return answer.body.error?.says ?? answer.status;
}

/** One account that is shut out, one that is too young, and one with which nothing is wrong. */
const NAMES = ['mallory', 'junior', 'alice'];
async function threeAccounts(): Promise<World> {
  const w = await World.create();
  await w.admin({ action: 'revoke_owner', login: 'mallory' });
  w.github.opened.set('junior', new Date(w.now).toISOString());
  return w;
}

test('control: whoever shows their account hears what is wrong with it', async () => {
  const w = await threeAccounts();
  const answers = [];
  for (const login of NAMES) answers.push(await connect(w, login));
  assert.deepEqual(answers, ['account_blocked', 'account_too_young', 200]);
});

test('who was shut out before connecting does not get in with a new name', async () => {
  const w = await World.create();
  w.github.numbers.set('mallory', 7);
  await w.admin({ action: 'revoke_owner', login: 'mallory' });
  w.github.numbers.delete('mallory');
  w.github.numbers.set('mallory-two', 7);
  assert.equal(await connect(w, 'mallory-two'), 'account_blocked');
  assert.equal(w.count('devices'), 0);
});

test('whoever cannot show an account hears nothing about it', async () => {
  const w = await threeAccounts();
  const unreadable = 'e'.repeat(32);
  const { readGist } = w.github;
  w.github.readGist = async (id) => {
    if (id === unreadable) throw new UpstreamError('The answer is too large.');
    return readGist.call(w.github, id);
  };
  const heard = async (gist: (text: string) => string): Promise<Set<string | number>> => {
    const answers = [];
    for (const login of NAMES) answers.push(await connect(w, login, gist));
    return new Set(answers);
  };
  const refused = new Set(['connection_refused']);
  assert.deepEqual(await heard(() => 'f'.repeat(32)), refused, 'a gist that is not there');
  assert.deepEqual(
    await heard((text) => w.gist('somebody-else', text)),
    refused,
    'the right lines, from another account',
  );
  const answers = await heard(() => unreadable);
  assert.equal(answers.size, 1, `a gist that GitHub does not give out: ${[...answers].join(', ')}`);
  assert.ok(!answers.has(200));
  assert.equal(w.count('devices'), 0);
});
