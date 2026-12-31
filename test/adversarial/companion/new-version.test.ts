import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { System } from '../../../packages/companion/src/background/timer.ts';
import type { Deps } from '../../../packages/companion/src/context.ts';
import { programPaths } from '../../../packages/companion/src/platform/index.ts';
import { ProgramPlace } from '../../../packages/companion/src/program/place.ts';
import { ANY, helper, YES_BY_ITSELF } from '../../../packages/companion/test/cli/by-itself.ts';
import { reviewWaiting } from '../../../packages/companion/test/cli/helpers.ts';
import { madeUp } from '../../../packages/companion/test/program/made-up.ts';
import { keyFrom, newSeed } from '../../../tools/publisher/keys.ts';

/**
 * A version that has arrived must always be able to fetch the next one. Its trial runs in an empty home folder, so it
 * says nothing about the files of the person. The timer, GitHub and the versions are made up here.
 */

const HOUR = 60 * 60 * 1000;

/** A computer that helps by itself. `asked`: how often it asked GitHub for the list of versions. */
async function helping(t: TestContext) {
  const { world } = await reviewWaiting(t);
  const { person, timer } = helper(t, world);
  const place = new ProgramPlace(programPaths(process.platform, person.home));
  await place.put(madeUp('1.4.0'));
  const system: Partial<System> = { place, settle: async () => {} };
  Object.assign(timer, system);
  await person.join(world, [], [[/Should this computer/, { pick: /No, ask me/ }]]);
  assert.equal((await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY])).code, 0);
  const [daily, paper] = [await keyFrom(newSeed()), await keyFrom(newSeed())];
  const { fetch } = person.deps();
  let asked = 0;
  const over: Partial<Deps> = {
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.host !== 'raw.githubusercontent.com') return fetch(input, init);
      asked++;
      return Response.json({ lines: [] }, { headers: { date: new Date(world.now).toUTCString() } });
    },
    updates: async () => ({
      ...{ keys: { daily: daily.publicKey, paper: paper.publicKey }, running: '1.4.0', node: '24.24.0' },
      ...{ project: { owner: 'tidy', name: 'tidy' }, own: () => madeUp('1.4.0') },
      load: () => Promise.reject(new Error('not in this test')),
      startsWell: async () => true,
    }),
  };
  timer.over = over;
  return {
    ...{ world, person, timer },
    /** One start by the timer, five hours later. */
    looks: async (): Promise<number> => {
      const before = asked;
      world.now += 5 * HOUR;
      await timer.start();
      return asked - before;
    },
  };
}

test('settings that this version cannot read do not keep the next version away', async (t) => {
  const { person, looks } = await helping(t);
  assert.equal(await looks(), 1, 'control');
  const file = person.paths.config;
  const good = readFileSync(file, 'utf8');
  const settings = JSON.parse(good) as Record<string, unknown>;
  for (const [what, text] of [
    ['a rule of a new version that the old file does not meet', JSON.stringify({ ...settings, budget: 7 })],
    ['a file from a version after this one', JSON.stringify({ ...settings, version: 99 })],
    ['half a file after a power failure', good.slice(0, good.length / 2)],
  ] as const) {
    writeFileSync(file, text);
    assert.equal(await looks(), 1, what);
    assert.equal(readFileSync(file, 'utf8'), text, 'and the file stays as it is');
  }
});
