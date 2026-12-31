import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { type ManagedExit, runManaged } from '../../src/runner/process.ts';

/** More than one piece, and little enough that the program can end before all of it is read. */
const SIZE = 100_000;

/** Runs a program that ends at once, and reads what it wrote slower than the pipes used to stay open. */
async function readSlowly(options: {
  timeout_ms: number;
  signal?: AbortSignal;
}): Promise<[ManagedExit, number]> {
  let read = 0;
  const exit = await runManaged({
    file: process.execPath,
    args: ['-e', `process.stdout.write('x'.repeat(${SIZE}))`],
    cwd: process.cwd(),
    env: {},
    max_stdout: 1,
    ...options,
    consume: async (stdout) => {
      for await (const chunk of stdout as AsyncIterable<Buffer>) {
        if (read === 0) await wait(2600);
        read += chunk.length;
      }
    },
  });
  return [exit, read];
}

test('what a program wrote before it ended is read to the end, also on a slow computer', async () => {
  const [exit, read] = await readSlowly({ timeout_ms: 60_000 });
  assert.deepEqual([exit.reason, exit.code, exit.error], ['exited', 0, null]);
  assert.equal(read, SIZE);
});

test('reading what a program left ends with the job, and never counts as complete', async () => {
  const stop = AbortSignal.timeout(1500);
  const [exit] = await readSlowly({ timeout_ms: 60_000, signal: stop });
  assert.equal(exit.reason, 'cancelled');
  assert.ok(exit.duration_ms < 20_000, `${exit.duration_ms} ms`);
});
