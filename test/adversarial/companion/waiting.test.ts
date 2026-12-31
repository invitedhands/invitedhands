import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Context } from '../../../packages/companion/src/context.ts';
import { INIT, Person, proofOnScreen, World } from '../../../packages/companion/test/cli/helpers.ts';

/**
 * Somebody who has shown a gist and is not connected, because the noticeboard was not reached or said no. Nobody waits for
 * an invitation any more, so nothing that is left on the computer may connect it later without a new yes.
 */

const GIST = 'a'.repeat(32);
const ASKED = /Copy the address from your browser and paste it here/;
const saved = (person: Person) => new Context(person.deps()).keys.load();

/** The gist is right, and then the noticeboard is gone. */
async function halfway(t: TestContext): Promise<{ world: World; person: Person }> {
  const world = await World.create();
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now });
  assert.equal((await person.run(INIT, [], false)).code, 0);
  const paste = (seen: string): string => {
    world.github.gists.set(GIST, { owner: 'ada', text: proofOnScreen(seen) });
    return `https://gist.github.com/ada/${GIST}`;
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { method, url } = new Request(input, init);
    if (method === 'POST' && url.endsWith('/v1/devices')) throw new TypeError('fetch failed');
    return world.fetch(input, init);
  };
  const args = ['connect', '--board', world.config.origin, '--login', 'ada'];
  const { code, text } = await person.run(args, [[ASKED, paste]], true, { fetch });
  assert.notEqual(code, 0, text);
  assert.equal((await saved(person))?.enrolled, null);
  return { world, person };
}

test('a try that ended halfway is never finished by itself, neither by a script nor after a disconnect', async (t) => {
  const { world, person } = await halfway(t);
  const there = { board: world.config.origin };
  assert.notEqual((await person.run(['connect'], [], false, there)).code, 0);
  assert.equal((await saved(person))?.enrolled, null);
  assert.equal((await person.run(['disconnect', '--yes'], [], false)).code, 0);
  assert.equal(await saved(person), null);
  assert.notEqual((await person.run(['connect'], [], false, there)).code, 0);
  assert.equal((await saved(person))?.enrolled ?? null, null);
});

test('whoever asks for a simulation is not connected to a real board', async (t) => {
  const { world, person } = await halfway(t);
  const there = { board: world.config.origin };
  const { code, text } = await person.run(['connect', '--simulated'], [], false, there);
  assert.notEqual(code, 0, text);
  assert.equal((await saved(person))?.enrolled ?? null, null);
});
