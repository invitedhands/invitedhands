import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { findProgram } from '../../src/platform/index.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { restoreEnvironment, standIn } from '../system.ts';
import { docker, nodeTest, runner } from './docker-helpers.ts';
import { memory, tempDir, textsOf, tree } from './helpers.ts';

/** Needs Docker. Hostile code tries to get out of a real container. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('the probe measures a real container and reports the honest strength', async (t) => {
  const probe = await sandbox.probe();
  for (const note of probe.notes) t.diagnostic(note);
  assert.equal(probe.available, true, probe.notes.join('\n'));
  const info = docker('info', '--format', '{{json .SecurityOptions}} {{json .Runtimes}}');
  const expected = /runsc|kata/.test(info)
    ? /microvm|user_space_kernel/
    : info.includes('rootless')
      ? /^rootless_container$/
      : /^container$/;
  assert.match(probe.strength, expected);
  assert.ok(probe.notes.some((note) => note.startsWith('No network')));
});

test('a folder that the engine adds by itself is noticed, wherever it is, and that early end leaves nothing', async (t) => {
  const [folder, shared] = [tempDir(t), tempDir(t)];
  const [calls, answered] = [join(folder, 'calls.txt'), join(folder, 'answered')];
  standIn(
    folder,
    'docker',
    `import { spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
// The network for packages is measured only after the answer is known.
for (let tries = 0; args[1] === 'create' && !existsSync(${JSON.stringify(answered)}) && tries < 200; tries++)
  await new Promise((resolve) => setTimeout(resolve, 50));
if (args[0] === 'run') args.splice(1, 0, ${JSON.stringify(`--volume=${shared}:/any/place:ro`)});
spawn(${JSON.stringify(findProgram('docker'))}, args, { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1));
`,
  );
  restoreEnvironment((restore) => t.after(restore));
  process.env.PATH = [folder, process.env.PATH].join(delimiter);
  const open = new ContainerSandbox();
  const probe = await open.probe();
  setTimeout(() => writeFileSync(answered, ''), 1500);
  assert.equal(await open.close(), null);
  const before = readFileSync(calls, 'utf8');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(readFileSync(calls, 'utf8'), before, 'nothing is started any more');
  for (const kind of ['ps --all', 'network ls'])
    assert.equal(docker(...kind.split(' '), '--quiet', `--filter=name=${open.session}`), '', kind);
  assert.equal(probe.available, false);
  assert.match(probe.notes.join('\n'), /Visible from inside: \/any\/place$/m);
});

test('closing does not wait for a check that still runs, and leaves nothing of it', async (t) => {
  const folder = tempDir(t);
  // Every container starts for real, and its program never comes back to say so.
  standIn(
    folder,
    'docker',
    `import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
spawn(${JSON.stringify(findProgram('docker'))}, args, { stdio: 'inherit' }).on('exit', (code) => {
  if (args[0] === 'run') setTimeout(() => process.exit(code ?? 1), 60_000);
  else process.exit(code ?? 1);
});
`,
  );
  restoreEnvironment((restore) => t.after(restore));
  process.env.PATH = [folder, process.env.PATH].join(delimiter);
  const open = new ContainerSandbox();
  const probe = open.probe();
  // Long enough for the containers to be there.
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const started = performance.now();
  assert.equal(await open.close(), null);
  const took = performance.now() - started;
  assert.ok(took < 20_000, `${Math.round(took)} ms, and the check may take 30 seconds and more`);
  assert.equal((await probe).available, false);
  for (const kind of ['ps --all', 'network ls'])
    assert.equal(docker(...kind.split(' '), '--quiet', `--filter=name=${open.session}`), '', kind);
});

test('hostile code cannot reach a network, not even this computer', async (t) => {
  let hits = 0;
  const server = createServer((_, response) => {
    hits++;
    response.end('reached');
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const addresses = Object.values(networkInterfaces()).flatMap((list) =>
    (list ?? []).map((item) => item.address),
  );
  // The control: from here the server can be reached.
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'reached');
  const { result, log } = await run({
    'a.test.js': nodeTest(`
const open = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 1500 });
  socket.on('connect', () => resolve('connected')).on('error', (e) => resolve(e.code)).on('timeout', () => resolve('timeout'));
});
for (const host of ${JSON.stringify([...addresses, 'host.docker.internal', '172.17.0.1'])})
  test('host ' + host, async () => assert.notEqual(await open(host, ${port}), 'connected'));
test('internet', async () => assert.notEqual(await open('1.1.1.1', 443), 'connected'));
test('metadata', async () => assert.notEqual(await open('169.254.169.254', 80), 'connected'));
test('names', async () => assert.rejects(dns.lookup('github.com')));
test('interfaces', () => assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo']));`),
  });
  assert.equal(result.failed, 0, log);
  assert.equal(result.passed, addresses.length + 6);
  assert.equal(hits, 1);
});

test('hostile code sees nothing of the host and cannot change its own system', async (t) => {
  restoreEnvironment((restore) => t.after(restore));
  process.env.GITHUB_TOKEN = 'canary-token-in-environment';
  const secret = tree(t, { 'secret.txt': 'canary-file' });
  const { result, log } = await run({
    'a.test.js': nodeTest(`
const refused = (call) => { try { call(); } catch (e) { return e.code; } return 'allowed'; };
test('host files', () => { for (const p of ${JSON.stringify([secret, homedir(), '/var/run/docker.sock', '/host'])}) assert.equal(fs.existsSync(p), false, p); });
test('mounts', () => assert.doesNotMatch(fs.readFileSync('/proc/self/mountinfo', 'utf8'), /${homedir().replaceAll('/', '\\/')}|invitedhands-test|docker\\.sock/));
test('environment', () => {
  for (const pid of fs.readdirSync('/proc').filter((n) => /^\\d+$/.test(n))) {
    let env = ''; try { env = fs.readFileSync('/proc/' + pid + '/environ', 'latin1'); } catch {}
    assert.doesNotMatch(env, /canary|GITHUB_TOKEN/);
  }
});
test('root is read-only', () => { for (const d of ['/', '/etc', '/usr/bin', '/root', '/var']) assert.match(refused(() => fs.writeFileSync(d + '/x', 'x')), /EROFS|EACCES/); });
test('not root', () => { assert.notEqual(process.getuid(), 0); assert.equal(refused(() => process.setuid(0)), 'EPERM'); });
test('no capabilities', () => assert.match(fs.readFileSync('/proc/self/status', 'latin1'), /CapEff:\\s+0+\\nCapBnd:\\s+0+\\n/));
test('no mounts or namespaces', () => {
  assert.notEqual(cp.spawnSync('mount', ['-t', 'tmpfs', 'x', '/tmp']).status, 0);
  assert.notEqual(cp.spawnSync('unshare', ['-r', 'id']).status, 0);
});
test('no programs from temporary folders', () => {
  for (const d of ['/tmp', '/work', '/dev/shm', '/harness']) {
    fs.writeFileSync(d + '/x.sh', '#!/bin/sh\\nexit 0\\n', { mode: 0o755 });
    assert.equal(cp.spawnSync(d + '/x.sh').error?.code, 'EACCES', d);
  }
});
test('kernel settings', () => { assert.notEqual(refused(() => fs.writeFileSync('/proc/sys/kernel/hostname', 'x')), 'allowed'); assert.equal(fs.readdirSync('/dev').includes('sda'), false); });`),
  });
  assert.equal(result.failed, 0, log);
  assert.equal(result.passed, 9);
});

test('the project on this computer is never changed by a run', async () => {
  const body = `test('x', () => { fs.writeFileSync('a.test.js', 'changed'); fs.writeFileSync('new', ''); });`;
  const files = { 'a.test.js': nodeTest(body) };
  const project = memory(files);
  const { result } = await sandbox.run('node-test', project, { wall_clock_ms: 20_000 });
  assert.equal(result.passed, 1);
  assert.deepEqual(await textsOf(project), files);
});
