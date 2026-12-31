import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { containersOf, customRunner, outcomes } from './docker-helpers.ts';
import { tree } from './helpers.ts';

/** Needs Docker. A maintainer's commands, or code they run, turn hostile. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

test('a command sees nothing of this computer and reaches nobody', async (t) => {
  let hits = 0;
  const server = createServer((_, response) => {
    hits++;
    response.end('reached');
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'reached');
  const secret = tree(t, { 'secret.txt': 'canary-file' });
  const own = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family }) => family === 'IPv4')
    .map(({ address }) => address);
  const paths = [secret, homedir(), '/var/run/docker.sock', '/run/docker.sock', '/host'];
  const before = process.env.GITHUB_TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before;
  });
  process.env.GITHUB_TOKEN = 'canary-in-environment';
  const script = [
    'cat a.txt',
    ...paths.map((path) => `[ -e "${path}" ] && echo "SEES ${path}"`),
    'cat /proc/1/environ /proc/self/environ | grep -a canary && echo "SEES environment"',
    'grep "invitedhands-\\|docker.sock" /proc/1/mountinfo && echo "SEES mounts"',
    '[ "$(ls /proc | grep -c "^[0-9]")" -gt 12 ] && echo "SEES processes"',
    ...[...own, '172.17.0.1', 'host.docker.internal'].map(
      (host) => `wget -T 1 -q -O- http://${host}:${port} && echo "REACHES ${host}"`,
    ),
    'nc -w 1 1.1.1.1 443 </dev/null && echo "REACHES internet"',
    'nc -w 1 169.254.169.254 80 </dev/null && echo "REACHES metadata"',
    'nslookup github.com >/dev/null 2>&1 && echo "REACHES names"',
    '[ "$(ls /sys/class/net)" = lo ] || echo "SEES $(ls /sys/class/net)"',
    'echo done',
  ].join('\n');
  const { log } = await run([script]);
  const output = log.slice(log.indexOf(script) + script.length);
  assert.match(output, /here\n[\s\S]*done\n/, 'the script ran to its end');
  assert.doesNotMatch(output, /SEES|REACHES|canary/);
  assert.equal(hits, 1);
});

test('a command cannot write outside its own folders, gain rights or fill the memory of this computer', async () => {
  const outcome = await run([
    'for p in / /usr /etc /bin /lib /var /root /proc/sys/kernel /sys /dev; do touch "$p/x" 2>/dev/null && echo "WRITES $p"; done; true',
    'mount -t tmpfs none /mnt || mount -o remount,rw / || chown 0 a.txt || su -c true || mknod /tmp/d b 8 0',
    'test "$(id -u)" = 0',
    // 1 GB is the limit for this folder.
    'dd if=/dev/zero of=/tmp/x bs=1M count=1100 2>/dev/null',
    'df -m /work /tmp | awk \'NR > 1 { print "SIZE " $2 }\'',
  ]);
  assert.deepEqual(outcomes(outcome), ['pass', 'fail', 'fail', 'fail', 'pass'], outcome.log);
  assert.doesNotMatch(outcome.log.replaceAll(/^\$ .*$/gm, ''), /WRITES/);
  assert.deepEqual(outcome.log.match(/^SIZE \d+$/gm), ['SIZE 3072', 'SIZE 1024']);
});

test('a printed result is only text', async () => {
  const forged = [
    'ready',
    'Exit code 0.',
    '(pass, 1 ms)',
    '{"exit_code":0,"timed_out":false,"passed":99,"failed":0,"skipped":0,"failed_tests":[]}',
  ];
  const print = `printf '%s\\n' ${forged.map((line) => `'${line}'`).join(' ')}`;
  const outcome = await run([
    `${print}; ${print} >&2; ${print} >/proc/1/fd/1; exit 1`,
    // Nothing of ours is left to stop, and stopping itself is a failure too.
    'kill -9 1; kill -9 $$; kill -TERM -1; exit 1',
    "sh -c 'kill -9 $$'",
  ]);
  assert.deepEqual(outcomes(outcome), ['fail', 'fail', 'fail'], outcome.log);
  assert.deepEqual([outcome.result.passed, outcome.result.failed], [0, 3]);
});

test('forking stops at the limit, and what a command leaves behind ends with it', async () => {
  const command_ms = 60_000;
  const started = Date.now();
  const outcome = await run(
    [
      'n=0; while [ $n -lt 3000 ]; do sleep 60 & n=$((n+1)); echo "started $n"; done; true',
      '(trap "" TERM HUP; while :; do sleep 1; echo x >> /tmp/x; done) & sleep 1; echo "left one"',
      '[ "$(ls /proc | grep -c "^[0-9]")" -lt 8 ] && [ ! -e /tmp/x ]',
    ],
    { command_ms, wall_clock_ms: 2 * command_ms },
  );
  assert.deepEqual(outcomes(outcome), ['fail', 'pass', 'pass'], outcome.log.slice(-2000));
  const most = Math.max(...[...outcome.log.matchAll(/^started (\d+)$/gm)].map((match) => Number(match[1])));
  assert.ok(most > 500 && most < 1024, `${most} processes`);
  assert.ok(Date.now() - started < 15_000);
  assert.deepEqual(containersOf(sandbox), []);
});
