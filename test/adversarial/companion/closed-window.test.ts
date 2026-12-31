import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';

/**
 * How people stop a program: with Ctrl+C, by ending it, or by closing its window. The assistant is a program of its own
 * and lives on when ours is simply gone. Here a small program that only waits plays the assistant.
 */

const SRC = new URL('../../../packages/companion/src/', import.meta.url).href;
const PROGRAM = `
  const { systemDeps } = await import(${JSON.stringify(`${SRC}system-deps.ts`)});
  const { startManaged } = await import(${JSON.stringify(`${SRC}runner/process.ts`)});
  const stop = new AbortController();
  systemDeps().onInterrupt(() => stop.abort());
  const { done } = startManaged({
    file: process.execPath,
    args: ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'],
    cwd: process.cwd(),
    env: {},
    timeout_ms: 60_000,
    max_stdout: 1000,
    signal: stop.signal,
    on_stdout: (chunk) => process.stdout.write(chunk),
  });
  await done;
`;

const runs = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function outlives(t: TestContext, signal: NodeJS.Signals): Promise<boolean> {
  const home = mkdtempSync(join(tmpdir(), 'closed-window-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ours = spawn(process.execPath, ['--input-type=module', '-e', PROGRAM], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await once(ours.stdout, 'data');
  const assistant = Number(String(line));
  assert.ok(assistant > 0 && runs(assistant), 'the assistant works');
  t.after(() => runs(assistant) && process.kill(assistant, 'SIGKILL'));
  const ended = once(ours, 'exit');
  ours.kill(signal);
  await ended;
  // The system needs a moment to take a program away.
  for (let looks = 0; looks < 20 && runs(assistant); looks++)
    await new Promise((next) => setTimeout(next, 50));
  return runs(assistant);
}

const posix = { skip: process.platform === 'win32' && 'signals of other systems' };

test(
  'control: the assistant ends with our program, with Ctrl+C and when the system ends it',
  posix,
  async (t) => {
    const left = await Promise.all((['SIGINT', 'SIGTERM'] as const).map((signal) => outlives(t, signal)));
    assert.deepEqual(left, [false, false]);
  },
);

test('the assistant ends when the person closes the window', async (t) => {
  assert.equal(await outlives(t, 'SIGHUP'), false, 'it goes on alone, with the allowance of the person');
});
