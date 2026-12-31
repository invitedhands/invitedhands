import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, HOUR, MINUTE, policyText, REPO, World } from '../../../packages/board/test/world.ts';
import { CLAIM_WORDS } from '../../../packages/protocol/src/index.ts';

/**
 * Whoever writes "I'm on it" under an issue goes before volunteers' assistants, and a draft that is being written ends.
 * Anybody with a GitHub account can write that, and take the comment away again. GitHub is a stand-in.
 */

const OFTEN = policyText('tasks: {types: [documentation], max_active: 9}\n').replace(
  'per_week: 1',
  'per_week: 9',
);

async function start(): Promise<World> {
  const w = await World.create({ policy: OFTEN });
  w.github.now = () => w.now;
  await w.register(await w.person('founder'));
  return w;
}
const say = (w: World, login: string): void =>
  w.github.addComment(REPO, 1, { login, text: `${CLAIM_WORDS}.`, at: w.now });
/** The stand-in cannot do this by itself. */
const takeAway = (w: World): void => {
  (w.github as unknown as { comments: Map<string, unknown> }).comments.clear();
};

/** Somebody starts, `meanwhile` happens after five minutes, and their computer asks again twenty minutes later. */
async function draft(w: World, login: string, meanwhile = (): void => {}): Promise<string> {
  const person = await w.person(login);
  const { work, reasons } = await w.claim(person, ['implementer'], { repositories: [REPO], issue: 1 });
  if (!work) return reasons.join('; ');
  w.now += 5 * MINUTE;
  meanwhile();
  w.now += 21 * MINUTE;
  const { id, fence } = work.lease;
  await w.send(person.key, 'POST', `/v1/leases/${id}/renew`, { fence });
  return w.state(work.task_id);
}

test('control: a draft goes on when nobody writes anything, and ends when somebody wants the issue', async () => {
  assert.equal(await draft(await start(), 'ben'), 'implementing');
  const w = await start();
  assert.equal(await draft(w, 'ben', () => say(w, 'ann')), 'cancelled');
  assert.match(await draft(w, 'zoe'), /^Somebody is already working on this issue/);
  w.now += 8 * DAY;
  assert.equal(await draft(w, 'yann'), 'implementing', 'after a week without a word it is free again');
});

test('one account cannot end one draft after the other with a comment that it takes away again', async () => {
  const w = await start();
  const ended = [];
  for (const login of ['v1', 'v2', 'v3', 'v4']) {
    ended.push(await draft(w, login, () => say(w, 'mallory')));
    takeAway(w);
    w.now += HOUR;
  }
  const lost = ended.filter((state) => state === 'cancelled').length;
  assert.ok(lost <= 1, `${lost} volunteers wrote for nothing`);
});

test('whoever says under the issue that they are on it can use their own assistant for it', async () => {
  const w = await start();
  assert.equal(await draft(w, 'ben', () => say(w, 'ben')), 'implementing');
  const other = await start();
  say(other, 'ann');
  other.now += MINUTE;
  assert.equal(await draft(other, 'ann'), 'implementing');
});
