import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trial } from './nothing-stays.ts';

/** Needs Docker, which goes on with a download when nobody waits for it any more. Run with `node --test <this file>`. */

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('a download that ends after this program was killed is found as well', async (t) => {
  const ready = Promise.withResolvers<void>();
  const here = await trial(t, ready.promise);
  const { child, until, ended } = here.start('slow\n');
  await until(({ progress }) => progress?.startsWith('Downloading the image') === true);
  await pause(500);
  child.kill('SIGKILL');
  await ended;
  assert.equal(here.left().images, 0, 'control: it is still on its way');
  const early = here.start('', true);
  await early.ended;
  ready.resolve();
  for (let tries = 0; here.left().images === 0 && tries < 100; tries++) await pause(50);
  t.diagnostic(`the engine ${here.left().images > 0 ? 'finished' : 'gave up'} the download`);
  await here.start('', true).ended;
  here.assertNothingStays();
});
