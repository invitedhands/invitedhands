import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { tempDir } from './helpers.ts';

/** Ends the trial while its made-up assistant works, in every way that a person has. */

const PROGRAM = join(import.meta.dirname, 'trial', 'run.ts');

test('however somebody ends the trial, the assistant ends too and the copy of the project is deleted', {
  concurrency: true,
  skip: process.platform === 'win32' && 'signals of other systems',
}, async (t) => {
  // One of them with all three jobs is enough to see that the others do not start.
  const ways: [name: string, signals: NodeJS.Signals[]][] = [
    ['all', ['SIGINT', 'SIGINT']],
    ['correctness', ['SIGTERM']],
    ['correctness', ['SIGHUP']],
  ];
  const all = ways.map(([name, signals]) =>
    t.test(signals.join(' and '), async (t) => {
      const temp = tempDir(t);
      const env = { ...process.env, TMPDIR: temp };
      const program = spawn(process.execPath, [PROGRAM, name, '--small', '--hang'], {
        ...{ env, stdio: ['ignore', 'pipe', 'inherit'] },
      });
      t.after(() => program.kill('SIGTERM'));
      const ended = once(program, 'exit');
      // As with a window that is closed, nobody reads any more. The first words are needed so that the pipe is there.
      await once(program.stdout, 'data');
      const [folder] = readdirSync(temp).filter((name) => name.startsWith('hands-trial-'));
      const calls = join(temp, folder!, 'made-up', 'calls.jsonl');
      const started = (): Call | undefined => linesOf(calls).findLast(({ args }) => args.includes('--print'));
      while (!started() && program.exitCode === null) await wait(50);
      const { pids } = started()!;
      assert.ok(pids.length === 2 && pids.every(runs), 'the assistant and a program that it started');
      if (signals.includes('SIGHUP')) program.stdout.destroy();
      for (const signal of signals) {
        program.kill(signal);
        await wait(200);
      }
      assert.deepEqual(await ended, [0, null], 'it was not killed, it went on until all was cleaned up');
      assert.deepEqual(pids.filter(runs), []);
      assert.deepEqual(readdirSync(join(temp, folder!)).sort(), ['log', 'page.txt']);
      const page = readFileSync(join(temp, folder!, 'page.txt'), 'utf8');
      assert.match(page, /No answer that counts \(cancelled\)/);
      const others = page.match(/not started, because you stopped it/g)?.length ?? 0;
      assert.equal(others, name === 'all' ? 2 : 0);
      const left = readdirSync(temp).filter((name) => name.startsWith('invitedhands-'));
      assert.deepEqual(left, []);
    }),
  );
  await Promise.all(all);
});

interface Call {
  args: string[];
  pids: number[];
}

const linesOf = (file: string): Call[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line) as Call)
    : [];

function runs(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
