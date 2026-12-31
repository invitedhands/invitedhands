import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Excerpt } from '../../src/sandbox/commands.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { customRunner, outcomes } from './docker-helpers.ts';

/** Needs Docker. A command that prints without end. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

test('1 GB of output takes neither memory nor disk, and its end is kept', async (t) => {
  const before = process.memoryUsage().rss;
  // How fast that goes is not the question here, and a busy computer needs more than the usual 20 seconds.
  const time = { command_ms: 80_000, wall_clock_ms: 90_000 };
  const outcome = await run(['dd if=/dev/zero bs=1M count=954; echo; echo the end; exit 5'], time);
  assert.deepEqual(outcomes(outcome), ['fail'], 'a flood is no reason to believe in success or in failure');
  assert.ok(outcome.log.length < 3 * Excerpt.PART, `${outcome.log.length} characters`);
  assert.match(outcome.log, /bytes left out[\s\S]*the end\n\nExit code 5\./);
  const grown = (process.memoryUsage().rss - before) / 1e6;
  assert.ok(grown < 300, `${Math.round(grown)} MB more memory`);
  t.diagnostic(`${outcome.commands[0]!.duration_ms} ms`);
});
