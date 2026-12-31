import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { canonicalJson, generateKey, signEnvelope } from '@invitedhands/protocol';
import type { System } from '../../src/background/timer.ts';
import type { Deps } from '../../src/context.ts';
import { programPaths } from '../../src/platform/index.ts';
import { END_TYPE } from '../../src/program/lines.ts';
import { ProgramPlace, settle } from '../../src/program/place.ts';
import { ANY, type FakeTimer, helper, YES_BY_ITSELF } from '../cli/by-itself.ts';
import { type Person, reviewWaiting } from '../cli/helpers.ts';
import { madeUp } from './made-up.ts';

/** What a person sees of the copy that the timer starts. The timer is a stand-in, and the program is made up. */

async function withPlace(t: TestContext) {
  const { world } = await reviewWaiting(t);
  const { person, timer: standIn } = helper(t, world);
  const place = new ProgramPlace(programPaths(process.platform, person.home));
  /** Whether the timer knew the entry at that moment. */
  const seen: boolean[] = [];
  const timer: FakeTimer & Pick<System, 'place' | 'settle'> = Object.assign(standIn, {
    place,
    settle: async () => {
      seen.push(standIn.known);
      await settle(place, madeUp('1.4.0'));
    },
  });
  await person.join(world, [], [[/Should this computer/, { pick: /No, ask me/ }]]);
  return { world, person, timer, place, seen };
}

test('nothing is copied before the yes, and after it the copy is there before the timer knows it', async (t) => {
  const { person, place, seen, timer } = await withPlace(t);
  assert.deepEqual([place.exists, seen], [false, []]);
  const { code, text } = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.equal(code, 0, text);
  assert.deepEqual([place.current?.version, seen, timer.known], ['1.4.0', [false], true]);
});

test('when the copy cannot be written, nothing is switched on, and one sentence says why', async (t) => {
  const { person, timer } = await withPlace(t);
  timer.settle = () => Promise.reject(new Error('no space left on device'));
  const { code, text } = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.equal(code, 1);
  assert.match(text, /could not be put where the timer finds it: no space left on device/);
  assert.deepEqual([person.config().schedule.enabled, timer.known, timer.started.length], [false, false, 0]);
});

test('removing everything names the copy, and takes it away as well', async (t) => {
  const { person, place } = await withPlace(t);
  await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  const mine = path.join(place.paths.folder, 'mine.txt');
  writeFileSync(mine, 'x');
  const { text } = await person.run(['uninstall'], [], false);
  assert.ok(
    text.includes(`The copy of the program that the timer starts would be removed: ${place.paths.folder}`),
  );
  assert.doesNotMatch(text, /1\.4\.0/, 'and not each of its files');
  assert.equal(place.current?.version, '1.4.0');
  await person.run(['uninstall', '--yes'], [], false);
  assert.equal(place.current, null);
  assert.equal(readFileSync(mine, 'utf8'), 'x', 'what is not ours stays');
});

test('nothing of ours is left when the copy was the last thing', async (t) => {
  const { person, place } = await withPlace(t);
  await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  await person.run(['uninstall', '--yes'], [], false);
  assert.equal(existsSync(place.paths.folder), false);
  await settle(place, madeUp('1.4.0'));
  assert.match((await person.run(['uninstall'], [], false)).text, /The copy of the program/);
  await person.run(['uninstall', '--yes'], [], false);
  assert.equal(existsSync(place.paths.folder), false);
  assert.match((await person.run(['uninstall'], [], false)).text, /There is nothing to remove/);
});

/** A version that was ended by whoever publishes it, as the real program would hear it from GitHub. */
async function ended(person: Person): Promise<{ asked: string[]; over: Partial<Deps> }> {
  const [daily, paper] = [(await generateKey()).key, (await generateKey()).key];
  const line = await signEnvelope(
    daily,
    END_TYPE,
    canonicalJson({ ended_versions: ['1.4.0'], ended_keys: [] }),
  );
  const asked: string[] = [];
  const { fetch } = person.deps();
  const over: Partial<Deps> = {
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.host !== 'raw.githubusercontent.com') return fetch(input, init);
      asked.push(url.pathname);
      const date = new Date(person.deps().now()).toUTCString();
      return Response.json({ lines: [line] }, { headers: { date } });
    },
    updates: async () => ({
      ...{ keys: { daily: daily.publicKey, paper: paper.publicKey }, running: '1.4.0', node: '24.24.0' },
      ...{ project: { owner: 'tidy', name: 'tidy' }, own: () => madeUp('1.4.0') },
      load: () => Promise.reject(new Error('not in this test')),
      startsWell: async () => true,
    }),
  };
  return { asked, over };
}

test('an ended version starts no job, neither by itself nor when somebody asks for one', async (t) => {
  const { person, timer, world } = await withPlace(t);
  await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  const { asked, over } = await ended(person);
  const byHand = await person.run(['work'], [], true, over);
  assert.match(byHand.text, /Version 1\.4\.0 of this program must not work any more/);
  assert.deepEqual(asked, ['/tidy/tidy/HEAD/versions.json']);
  timer.over = over;
  world.requests.length = 0;
  world.now += 5 * 60 * 60 * 1000;
  await timer.start();
  assert.ok(
    world.requests.every(({ path }) => path === '/v1/versions'),
    'the board is only asked for the same list',
  );
  assert.match((await person.run(['status'], [], false)).text, /Last look: .*must not work any more/);
  assert.equal(person.runs.length, 0);
  // As long as nobody has made the keys, nothing is asked and nothing is held up.
  asked.length = 0;
  world.now += 5 * 60 * 60 * 1000;
  timer.over = { ...over };
  delete timer.over.updates;
  await timer.start();
  assert.equal(asked.length, 0);
  assert.equal(person.runs.length, 1);
});
