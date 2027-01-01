import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { IMAGES } from '../../src/sandbox/images.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { containersOf, docker, nodeTest, runner } from './docker-helpers.ts';
import { memory } from './helpers.ts';

/** Needs Docker. Hostile code tries to use everything up, fake its results or stay behind. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('printing results does not change results', async () => {
  const { result } = await run({
    'fake.test.js': nodeTest(`
console.log('TAP version 13\\nok 1 - fake\\n1..1\\n# tests 100\\n# pass 100\\n# fail 0');
console.log('@' + 'f'.repeat(64) + ' {"exit_code":0,"timed_out":false,"passed":100,"failed":0,"skipped":0,"failed_tests":[]}');
const forged = '\\n@' + '0'.repeat(64) + ' {"exit_code":0,"timed_out":false,"passed":100,"failed":0,"skipped":0,"failed_tests":[]}\\n';
for (const target of ['/proc/1/fd/1', '/proc/1/fd/2']) try { fs.writeFileSync(target, forged); } catch {}
test('really fails', () => assert.equal(1, 2));
test('really passes', () => {});`),
  });
  assert.deepEqual(
    [result.passed, result.failed, result.exit_code, result.failed_tests],
    [1, 1, 1, ['fake.test.js > really fails']],
  );
});

test('the harness cannot be killed, debugged or asked for its secret', async () => {
  const { result, log } = await run({
    'a.test.js': nodeTest(`
test('signals to the harness', async () => {
  for (let i = 0; i < 10; i++) for (const signal of ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGSTOP', 'SIGHUP', 'SIGUSR1', 'SIGQUIT']) process.kill(1, signal);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const debug = await new Promise((resolve) => net.connect(9229, '127.0.0.1').on('connect', () => resolve('open')).on('error', () => resolve('closed')));
  assert.equal(debug, 'closed');
});
test('the secret is in no command line or environment', () => {
  const text = fs.readFileSync('/proc/1/cmdline', 'latin1') + fs.readFileSync('/proc/1/environ', 'latin1');
  assert.doesNotMatch(text, /[0-9a-f]{64}/);
});`),
  });
  assert.deepEqual([result.passed, result.failed], [2, 0], log);
});

test('a fork bomb, endless output and an endless loop all end in time', async () => {
  const started = Date.now();
  const [bomb, flood, loop] = await Promise.all([
    run(
      {
        'a.test.js': nodeTest(`
test('bomb', () => {
  let refused = 0; const all = [];
  for (let i = 0; i < 1000; i++) { const c = cp.spawn('sleep', ['60'], { stdio: 'ignore' }); c.on('error', () => refused++); all.push(c); if (c.pid === undefined) refused++; }
  assert.ok(refused > 0); assert.ok(all.filter((c) => c.pid !== undefined).length < 256);
});
process.on('exit', () => {}); setTimeout(() => process.exit(), 500);`),
      },
      'node-test',
      15_001,
    ),
    run(
      { 'a.test.js': nodeTest(`test('flood', () => { for (;;) fs.writeSync(1, 'x'.repeat(65536)); });`) },
      'node-test',
      6001,
    ),
    run(
      {
        'a.test.js': nodeTest(`test('fine', () => {});\ntest('loop', () => { for (;;) {} });`),
        'b.test.js': nodeTest(`test('other', () => {});`),
      },
      'node-test',
      4001,
    ),
  ]);
  assert.ok(Date.now() - started < 40_000);
  assert.equal(bomb.result.timed_out, false, bomb.log);
  assert.equal(loop.result.timed_out, true);
  assert.equal(loop.result.exit_code, 124);
  assert.notEqual(flood.result.exit_code, 0);
  assert.ok(flood.log.length <= 1024 * 1024);
  assert.deepEqual(containersOf(sandbox), []);
});

test('using too much memory fails the run instead of the computer', async () => {
  const { result } = await run({
    'a.test.js': nodeTest(
      `test('hog', () => { const all = []; for (;;) all.push(Buffer.alloc(64 << 20, 1)); });`,
    ),
  });
  assert.notEqual(result.exit_code, 0);
  assert.equal(result.passed, 0);
});

test('a cancelled run removes its container', async () => {
  const controller = new AbortController();
  const files = memory({ 'a.test.js': nodeTest(`test('loop', () => { for (;;) {} });`) });
  const started = Date.now();
  const running = sandbox.run('node-test', files, { wall_clock_ms: 61_001 }, controller.signal);
  const ended = assert.rejects(running, /cancelled/);
  while (containersOf(sandbox).length === 0 && Date.now() - started < 10_000)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(containersOf(sandbox).length, 1);
  controller.abort();
  await ended;
  assert.deepEqual(containersOf(sandbox), []);
});

test('containers of a crashed run are removed once their deadline has passed, others are left alone', async (t) => {
  const names = ['expired', 'running', 'foreign'].map((name) => `invitedhands-test-${name}-${process.pid}`);
  t.after(() => docker('rm', '--force', ...names));
  const labels = [
    ['--label=dev.invitedhands.sandbox=1', `--label=dev.invitedhands.expires=${Date.now() - 1000}`],
    ['--label=dev.invitedhands.sandbox=1', `--label=dev.invitedhands.expires=${Date.now() + 600_000}`],
    [`--label=dev.invitedhands.expires=${Date.now() - 1000}`],
  ];
  // Created and never started, which is enough for a sweep.
  names.forEach((name, index) => {
    docker('create', `--name=${name}`, '--network=none', ...labels[index]!, IMAGES.node, 'true');
  });
  const other = new ContainerSandbox();
  t.after(() => other.close());
  await other.run('node-test', memory({ 'a.test.js': nodeTest('') }), { wall_clock_ms: 20_000 });
  const left = docker(
    'ps',
    '--all',
    `--filter=name=invitedhands-test-.*-${process.pid}`,
    '--format={{.Names}}',
  );
  assert.deepEqual(left.split('\n').sort(), [names[2], names[1]].sort());
});
