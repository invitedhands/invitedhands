import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Trial, trial } from './nothing-stays.ts';

/** Needs Docker. What stays when a job is stopped or killed. Run with `node --test <this file>`. */

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for the container in which the test of the change runs. */
async function untilRunning({ left }: Trial): Promise<void> {
  for (let tries = 0; left().containers === 0; tries++) {
    assert.ok(tries < 100, 'no container was started');
    await pause(50);
  }
}

test('nothing stays on this computer after Ctrl+C', async (t) => {
  const here = await trial(t);
  const { child, until, ended } = here.start('slow\n');
  await until(({ progress }) => progress === 'Testing the change.');
  await untilRunning(here);
  child.kill('SIGINT');
  assert.equal((await until(({ result }) => result !== undefined)).result, 'cancelled');
  await ended;
  here.assertNothingStays();
});

test('nothing stays after the next start when this program was killed', async (t) => {
  const here = await trial(t);
  const { child, until, ended } = here.start('slow\n');
  await until(({ progress }) => progress === 'Testing the change.');
  await untilRunning(here);
  child.kill('SIGKILL');
  await ended;
  const { images, containers, files } = here.left();
  assert.ok(images > 0 && containers > 0, 'control: without a next start it stays');
  assert.ok(files.some((name) => name.startsWith('temp/')));
  const next = here.start('', true);
  assert.deepEqual((await next.until(({ said }) => said !== undefined)).said, [
    'Removed what earlier jobs had left behind.',
  ]);
  await next.ended;
  here.assertNothingStays();
});
