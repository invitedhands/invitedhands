import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { customRunner, nodeTest, outcomes } from './docker-helpers.ts';
import { memory } from './helpers.ts';

/** Needs Docker. Whose time limit ends what. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

test('one time limit holds for all commands together, and what no longer fits counts as too slow', async () => {
  const command_ms = 4000;
  const outcome = await run(['sleep 1', 'trap "" TERM; sleep 60', 'true'], { command_ms });
  assert.deepEqual(outcomes(outcome), ['pass', 'timeout', 'timeout']);
  const [first, second, third] = outcome.commands.map(({ duration_ms }) => duration_ms);
  const both = first! + second!;
  assert.ok(both >= command_ms - 100 && both < command_ms + 5000, `${first} + ${second} ms`);
  assert.equal(third, 0);
  assert.match(outcome.log, /\$ true\nNot started/);
});

test("the volunteer's own limit ends the run without saying anything about the project", async () => {
  await assert.rejects(
    run(['true', 'sleep 60'], { wall_clock_ms: 4000 }),
    (error) => error instanceof SandboxError && error.code === 'no_time',
  );
});

test('checks next to a built-in profile run in its image, after its tests and within the same time', async () => {
  const files = { 'test/a.test.js': nodeTest("test('fine', () => {});") };
  const slow = nodeTest("test('slow', () => new Promise((resolve) => setTimeout(resolve, 20_000)));");
  const plan = {
    image: null,
    prepare: [],
    commands: ['node --version', 'node -e "process.exit(4)"', 'test -e test/a.test.js'].map((text) => ({
      kind: 'check' as const,
      run: text,
    })),
  };
  const [fine, late] = await Promise.all([
    sandbox.run('node-test', memory(files), {
      wall_clock_ms: 25_000,
      plan: { ...plan, command_ms: 20_000 },
    }),
    sandbox.run('node-test', memory({ 'test/a.test.js': slow }), {
      wall_clock_ms: 25_000,
      plan: { ...plan, command_ms: 2500 },
    }),
  ]);
  assert.deepEqual([fine.result.passed, fine.result.failed], [1, 0], fine.log);
  assert.deepEqual(outcomes(fine), ['pass', 'fail', 'pass'], fine.log);
  assert.equal(late.result.timed_out, true, 'the tests used up the time of the maintainer');
  assert.deepEqual(outcomes(late), ['timeout', 'timeout', 'timeout']);
});
