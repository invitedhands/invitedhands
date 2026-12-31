import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trial } from './nothing-stays.ts';

/** Needs Docker. After a job, this computer is as it was before. Run with `node --test <this file>`. */

for (const [ending, value, expected] of [
  ['good', 'better\n', 'finished'],
  ['refused', 'bad\n', 'self_check_failed'],
] as const)
  test(`nothing stays on this computer after a job with a ${ending} end`, async (t) => {
    const { start, assertNothingStays } = await trial(t);
    const { until, ended } = start(value);
    assert.deepEqual((await until(({ during }) => during !== undefined)).during, { image: true, copy: true });
    assert.equal((await until(({ result }) => result !== undefined)).result, expected);
    await ended;
    assertNothingStays();
  });
