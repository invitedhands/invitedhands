import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { newFolder } from '../../../packages/companion/test/system.ts';

/** What somebody types into `tools/publisher.mjs`. The words and the key are made up. */

const WORDS = 'kettle orbit velvet hammer jigsaw';
const CHILD = path.join(import.meta.dirname, 'publisher.child.ts');

/** A made-up terminal. Types the answer, the passphrase, and after a moment what else is given; prints what stood there. */
const TERMINAL = `
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:4])
out = b''
def read(until, most):
    global out
    end = time.time() + most
    while time.time() < end and until not in out:
        if select.select([fd], [], [], 0.05)[0]:
            try: more = os.read(fd, 65536)
            except OSError: return
            if not more: return
            out += more
words, later = os.environ['WORDS'].encode(), os.environ['LATER'].encode()
read(b'assphrase', 15); read(b'\\0', 0.2); os.write(fd, words + b'\\r')
time.sleep(0.15); os.write(fd, later)
read(b'commit and push it now', 15); read(b'\\0', 0.3)
sys.stdout.buffer.write(out)
`;
const HAS_TERMINAL =
  process.platform !== 'win32' && spawnSync('python3', ['-I', '-c', 'import pty']).status === 0;

async function screenOf(t: TestContext, later: string): Promise<string> {
  const folder = newFolder('publisher-', (remove) => t.after(remove));
  const child = spawn('python3', ['-I', '-c', TERMINAL, process.execPath, CHILD, folder], {
    env: { PATH: process.env.PATH, HOME: folder, TERM: 'xterm', WORDS, LATER: later },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let screen = '';
  for await (const part of child.stdout.setEncoding('utf8')) screen += part;
  assert.match(screen, /Signed\./, screen);
  return screen;
}
const real = HAS_TERMINAL ? {} : { skip: 'needs python3 for a made-up terminal' };

test('the passphrase does not show', real, async (t) => {
  assert.ok(!(await screenOf(t, '')).includes('kettle'));
});

test(
  'it does not show either when somebody types it again because nothing seems to happen',
  real,
  async (t) => {
    assert.ok(!(await screenOf(t, `${WORDS}\r`)).includes('kettle'));
  },
);
