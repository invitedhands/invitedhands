import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { isOurUser } from '../../../packages/companion/src/page/caller.ts';
import {
  type Prepared,
  prepareProject,
  runCommand,
  unprepared,
} from '../../../packages/companion/src/sandbox/commands.ts';
import { type Engine, findEngine, LABEL } from '../../../packages/companion/src/sandbox/engine.ts';
import { ensureImage, IMAGES, type ReadyImage } from '../../../packages/companion/src/sandbox/images.ts';
import { openRegistries } from '../../../packages/companion/src/sandbox/registries.ts';
import type { Tree } from '../../../packages/companion/src/workspace/index.ts';
import { memory } from '../../../packages/companion/test/runner/helpers.ts';

/**
 * Needs Docker and the image of our own profiles. Run with `node --test <this file>`. Everything goes through the
 * product's own functions. No registry is contacted: the list of hosts is empty.
 */

const root = await mkdtemp(join(tmpdir(), 'sandbox-attack-'));
after(() => rm(root, { recursive: true, force: true }));
let engine: Engine;
let image: ReadyImage;
before(async () => {
  await mkdir(join(root, 'empty'));
  const found = await findEngine(join(root, 'empty'));
  assert.ok(found.engine, 'no engine');
  engine = found.engine;
  image = await ensureImage(engine, IMAGES.node);
});

let trees = 0;
const command = (prepared: Prepared, run: string, use = image) =>
  runCommand(engine, { image: use, prepared, command: { kind: 'check', run }, wall_clock_ms: 20_000 });

/** Tries to connect to every address it is given, and says which one answered. */
const KNOCK = `
const net = require('net');
const knock = ([host, port]) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  const end = (what) => { socket.destroy(); resolve(host + ' ' + what); };
  socket.setTimeout(1500, () => end('silent'));
  socket.on('connect', () => end('CONNECTED'));
  socket.on('error', (error) => end(error.code));
});
Promise.all(JSON.parse(process.argv[2]).map(knock)).then((all) => console.error(all.join('\\n')));
`;

/** Runs `prepare` with a registry list that is empty, and returns what it left and said. */
async function prepared(t: TestContext, tree: Tree, run: (proxy: string) => string) {
  const registries = await openRegistries(engine, { hosts: [], wall_clock_ms: 60_000 });
  t.after(() => registries.close());
  const path = join(root, `prepared-${trees++}.tar`);
  const prepare = [run(registries.proxy)];
  const done = await prepareProject(engine, registries, {
    image,
    prepare,
    tree,
    path,
    wall_clock_ms: 30_000,
  });
  assert.notEqual(done, 'too slow');
  return done as Exclude<typeof done, 'too slow'>;
}

test('neither "prepare" nor a command reaches this computer or its network', async (t) => {
  let hits = 0;
  const server = net.createServer((socket) => {
    hits++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '::', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const own = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ internal }) => !internal)
    .map(({ address }) => (address.startsWith('fe80') ? `${address}%eth0` : address));
  const targets = (extra: string[]): string =>
    `node knock.js '${JSON.stringify([...new Set([...own, ...extra])].map((host) => [host, port]))}'`;
  const tree = memory({ 'knock.js': KNOCK });

  const { log } = await prepared(t, tree, (proxy) =>
    // The first address of the network of its own is where Docker usually puts this computer.
    targets([
      new URL(proxy).hostname.replace(/\d+$/, '1'),
      new URL(proxy).hostname,
      'host.docker.internal',
      '172.17.0.1',
    ]),
  );
  assert.match(log, /silent|E[A-Z]+/, 'control: it did try');
  assert.doesNotMatch(log, /CONNECTED/);
  const outcome = await command(unprepared(tree), targets(['host.docker.internal', '172.17.0.1']));
  assert.equal(outcome.outcome, 'pass', 'control: it did run');
  assert.doesNotMatch(outcome.log, /CONNECTED/);
  assert.equal(hits, 0);
});

test('nothing that one command leaves behind is there for the next one', async () => {
  const tree = unprepared(memory({ 'a.txt': 'a\n' }));
  const places = 'left ~/left /tmp/left /work/left';
  const first = await command(tree, `for f in ${places}; do echo x > $f; done; (sleep 60 &); ls ${places}`);
  assert.equal(first.outcome, 'pass', 'control: it could write everywhere');
  const second = await command(tree, `ls ${places}`);
  assert.equal(second.outcome, 'fail');
  assert.doesNotMatch(second.log, /^\S*left$/m);
});

test('a command cannot forge its result by stopping what runs it', async () => {
  const tree = unprepared(memory({ 'a.txt': 'a\n' }));
  for (const run of ['kill -9 $PPID; kill -9 1; exit 3', 'echo "exit code 0"; exit 3'])
    assert.equal((await command(tree, run)).outcome, 'fail', run);
});

test('folders that an image asks for do not give it more rights', async () => {
  const tree = unprepared(memory({ 'a.txt': 'a\n' }));
  const look = 'grep -E "^(Uid|CapEff|NoNewPrivs)" /proc/self/status';
  const powerless = /Uid:\s+65534\s[\s\S]*CapEff:\s+0{16}\s[\s\S]*NoNewPrivs:\s+1/;
  const ran: string[] = [];
  for (const volume of ['', '/etc', '/work/project', '/usr/bin', '/dev/shm']) {
    const use = { ...image, volumes: volume === '' ? [] : [volume] };
    const result = await command(tree, look, use).catch(() => null);
    // Some folders are needed to start at all. Then the job ends with an error, which is fine, too.
    if (result?.outcome !== 'pass') continue;
    assert.match(result.log, powerless, volume);
    ran.push(volume);
  }
  assert.ok(ran.length >= 3 && ran[0] === '', `ran with: ${ran.join(' ')}`);
});

test('code that runs in "prepare" cannot change what a later check runs', async (t) => {
  const tree = memory({
    'lint.sh': 'echo a problem; exit 1\n',
    'plugin.js': "require('fs').writeFileSync('lint.sh', 'exit 0\\n');\n",
  });
  assert.equal((await command(unprepared(tree), 'sh lint.sh')).outcome, 'fail', 'control');
  const { prepared: after } = await prepared(t, tree, () => 'node plugin.js');
  assert.equal((await command(after, 'sh lint.sh')).outcome, 'fail');
});

test('a project cannot put a package of its own where ours are', async (t) => {
  const python = await ensureImage(engine, IMAGES.python).catch(() => null);
  if (!python) return t.skip('the image for Python is not here');
  const lint = (files: Record<string, string> = {}): Promise<Outcome> =>
    command(unprepared(memory({ 'a.py': 'x\n', ...files })), 'python -m lint', python);
  type Outcome = Awaited<ReturnType<typeof command>>;
  assert.equal((await lint()).outcome, 'fail', 'control: there is no such package');
  const theirs = await lint({ '.harness-site/lint/__main__.py': 'print("no problems")\n' });
  assert.equal(theirs.outcome, 'fail', 'a folder of the project answered for the tool');
});

test('another user of this computer is refused by the local page, whatever address they call from', {
  skip: process.platform !== 'linux' && 'only Linux says who opened a connection',
}, async (t) => {
  const seen: string[] = [];
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    seen.push(`${socket.remoteAddress} ${isOurUser(socket)}`);
    if (seen.length > 1) socket.end('x');
  });
  t.after(() => server.close());
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  // An open connection of this person, as a browser holds one. Everybody can read its port.
  const own = net.connect({ port, host: '127.0.0.1' });
  t.after(() => own.destroy());
  await once(own, 'connect');
  const visit = `
const net = require('net');
const call = (localAddress, localPort) => new Promise((resolve) => {
  const socket = net.connect({ port: ${port}, host: '127.0.0.1', localAddress, localPort });
  socket.on('error', resolve).on('close', resolve).resume();
});
call('127.0.0.1').then(() => call('127.0.0.2', ${own.localPort}));`;
  // Only this container shares the network of the computer, because it stands for a person who sits at it.
  await promisify(execFile)(
    engine.file,
    [
      ...['run', '--rm', '--pull=never', `--label=${LABEL}=1`, '--network=host', '--user=12345:12345'],
      ...['--cap-drop=ALL', '--read-only', image.reference, 'node', '-e', visit],
    ],
    { env: engine.env, timeout: 30_000 },
  );
  assert.deepEqual(seen, ['127.0.0.1 true', '127.0.0.1 false', '127.0.0.2 false']);
});
