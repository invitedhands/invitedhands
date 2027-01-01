/**
 * Runs inside the container as process 1. It never runs on the host.
 *
 * The host streams one header and the files over stdin, so nothing is mounted. Test output goes to stderr and is only
 * ever a log. The result goes to stdout on one line that starts with a secret the tests were never given, so printing
 * something that looks like a result changes nothing. Signals sent to process 1 from inside the container are
 * ignored by the kernel unless it handles them, and the debugger signal is disabled on the command line. Node installs
 * its own exit handlers, so this file also catches SIGHUP, SIGINT, SIGTERM and SIGQUIT.
 *
 * Limit: code under test shares a user id with this process. Code that attacks the harness itself, rather than
 * printing fake output, is contained by the container but could still misreport its own tests.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import tls from 'node:tls';

// Node installs SignalExit handlers for SIGINT and SIGTERM; catching these signals here stops a test
// from killing process 1 with back-to-back signals (such as SIGTERM followed by SIGHUP).
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGQUIT']) process.on(signal, () => undefined);

const WORK = '/work';
const HARNESS = '/harness';
const LOG_LIMIT = 512 * 1024;
let logged = 0;

function retry(call) {
  for (;;) {
    try {
      return call();
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

function readExact(length) {
  const buffer = Buffer.alloc(length);
  for (let offset = 0; offset < length; ) {
    const count = retry(() => fs.readSync(0, buffer, offset, length - offset, null));
    if (count === 0) throw new Error('the input ended early');
    offset += count;
  }
  return buffer;
}

function writeAll(fd, text) {
  const bytes = Buffer.from(text);
  for (let offset = 0; offset < bytes.length; ) {
    offset += retry(() => fs.writeSync(fd, bytes, offset));
  }
}

function log(text) {
  if (logged >= LOG_LIMIT) return;
  const part = text.slice(0, LOG_LIMIT - logged);
  logged += part.length;
  writeAll(2, part);
}

const header = JSON.parse(readExact(readExact(4).readUInt32BE(0)).toString('utf8'));

function finish(result) {
  writeAll(1, `\n@${header.nonce} ${JSON.stringify(result)}\n`);
  process.exit(0);
}

function unpackFiles() {
  for (const [name, size, executable] of header.files) {
    const target = path.join(WORK, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, readExact(size), { flag: 'wx', mode: executable ? 0o755 : 0o644 });
  }
}

async function unpackArchive() {
  if (header.archive_bytes === 0) return;
  const tar = spawn('tar', ['-xf', '-', '-C', WORK], { stdio: ['pipe', 2, 2] });
  const closed = new Promise((resolve) => tar.on('close', resolve));
  tar.stdin.on('error', () => undefined);
  for (let left = header.archive_bytes; left > 0; ) {
    const chunk = readExact(Math.min(left, 1024 * 1024));
    left -= chunk.length;
    if (!tar.stdin.write(chunk)) await new Promise((resolve) => tar.stdin.once('drain', resolve));
  }
  tar.stdin.end();
  if ((await closed) !== 0) throw new Error('could not unpack the dependencies');
}

/** Reads test events, which carry exact names and states, instead of parsing text. */
async function collect(events, onOutput, partial) {
  const names = new Map();
  for await (const { type, data } of events) {
    if (type === 'test:stdout' || type === 'test:stderr') onOutput(data.message);
    if (type === 'test:start') {
      const file = data.file ? path.relative(process.cwd(), data.file) : '';
      const parent = names.get(`${data.file}\0${data.parentId}`) ?? (data.name === file ? '' : file);
      names.set(`${data.file}\0${data.testId}`, parent ? `${parent} > ${data.name}` : data.name);
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const suite = data.details?.type === 'suite';
    const marked = (value) => value !== undefined && value !== false;
    if (marked(data.skip) || marked(data.todo)) {
      if (!suite) partial.skipped++;
    } else if (type === 'test:pass') {
      if (!suite) partial.passed++;
    } else if (!suite || data.details?.error?.failureType !== 'subtestsFailed') {
      const name = names.get(`${data.file}\0${data.testId}`) ?? data.name;
      partial.failed++;
      partial.failed_tests.push(name);
      onOutput(`not ok: ${name}\n${String(data.details?.error?.cause?.stack ?? data.details?.error)}\n`);
    }
  }
}

const empty = () => ({ passed: 0, failed: 0, skipped: 0, failed_tests: [] });

/** Nothing outside can be relied on to stop this container if the host program dies, so it stops itself. */
function armDeadline(partial) {
  setTimeout(() => finish({ ...partial, exit_code: 124, timed_out: true }), header.wall_clock_ms);
}

async function nodeTest() {
  const partial = empty();
  armDeadline(partial);
  await collect(run({ cwd: WORK, isolation: 'process', concurrency: true }), log, partial);
  finish({ ...partial, exit_code: partial.failed > 0 ? 1 : 0, timed_out: false });
}

const REPORTER = `
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
${collect.toString()}
// Loaded before every \`--import\` of the project, and the same module again as the reporter.
let token = null;
try {
  token = fs.readFileSync('${HARNESS}/token', 'utf8');
  fs.unlinkSync('${HARNESS}/token');
} catch {}
export default async function* reporter(events) {
  const partial = { passed: 0, failed: 0, skipped: 0, failed_tests: [] };
  await collect(events, (text) => process.stdout.write(text), partial);
  if (token === null) return;
  await new Promise((resolve) => {
    const socket = net.connect('${HARNESS}/results.sock', () => socket.end(JSON.stringify({ token, partial })));
    socket.on('close', resolve);
    socket.on('error', resolve);
  });
}
`;

/**
 * The test script of the project, which the host has already checked to be one plain `node --test` command. Not through
 * `npm test`: an `.npmrc` of the project could name another shell, which would run first and take the secret below.
 * Node is named by its full path, so no `node` in `node_modules` takes its place. The runner loads our reporter before
 * anything else, and it takes a one-time secret off the disk before any test process exists.
 */
async function npmTest() {
  armDeadline(empty());
  const token = randomBytes(32).toString('hex');
  fs.writeFileSync(`${HARNESS}/token`, token, { mode: 0o600 });
  fs.writeFileSync(`${HARNESS}/reporter.mjs`, REPORTER);
  let report = null;
  const server = net.createServer((socket) => {
    const chunks = [];
    let size = 0;
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) socket.destroy();
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      try {
        const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (report === null && message.token === token) report = message.partial;
      } catch {
        // Not our reporter.
      }
    });
  });
  await new Promise((resolve) => server.listen(`${HARNESS}/results.sock`, resolve));
  const manifest = JSON.parse(fs.readFileSync(`${WORK}/package.json`, 'utf8'));
  const script = manifest.scripts.test.trim();
  const reporter = `${HARNESS}/reporter.mjs`;
  // The shell only expands the file names, as `npm test` would. A test cannot open a debugger in the runner.
  const child = spawn(
    '/bin/sh',
    ['-c', `exec "$0" --disable-sigusr1${script.slice('node'.length)}`, process.execPath],
    {
      cwd: WORK,
      stdio: ['ignore', 2, 2],
      env: {
        ...process.env,
        PATH: `${WORK}/node_modules/.bin:${process.env.PATH}`,
        npm_lifecycle_event: 'test',
        npm_lifecycle_script: script,
        npm_package_json: `${WORK}/package.json`,
        npm_package_name: String(manifest.name ?? ''),
        npm_package_version: String(manifest.version ?? ''),
        // For tests that call npm themselves.
        npm_config_offline: 'true',
        npm_config_cache: '/tmp/npm',
        npm_config_update_notifier: 'false',
        NODE_OPTIONS: `--import=${reporter} --test-reporter=${reporter} --test-reporter-destination=stdout`,
      },
    },
  );
  const code = await new Promise((resolve) => child.on('close', (value) => resolve(value ?? 137)));
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (report === null) {
    log('\nThe test runner did not report its results.\n');
    finish({ ...empty(), exit_code: code || 1, timed_out: false });
  }
  finish({ ...report, exit_code: code, timed_out: false });
}

/** Reaches the npm registry and nothing else, and runs no repository code: only npm, with install scripts off and a checked lockfile. */
function npmFetch() {
  const npm = spawnSync(
    'npm',
    [
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--registry=https://registry.npmjs.org/',
      // Neither file exists. npm refuses to start when both names are the same.
      `--userconfig=${HARNESS}/no-user-npmrc`,
      `--globalconfig=${HARNESS}/no-global-npmrc`,
      '--cache=/work/.npm-cache',
      '--logs-max=0',
    ],
    { cwd: WORK, stdio: ['ignore', 2, 2], timeout: header.wall_clock_ms, killSignal: 'SIGKILL' },
  );
  if (npm.status !== 0) process.exit(91);
  fs.mkdirSync(`${WORK}/node_modules`, { recursive: true });
  const tar = spawnSync('tar', ['-cf', '-', 'node_modules'], { cwd: WORK, stdio: ['ignore', 1, 2] });
  process.exit(tar.status === 0 ? 0 : 92);
}

async function connects(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(2000, () => end(false));
    socket.on('connect', () => end(true));
    socket.on('error', () => end(false));
  });
}

function attempt(call) {
  try {
    call();
    return 'ok';
  } catch (error) {
    return error.code ?? 'failed';
  }
}

async function probe() {
  const status = Object.fromEntries(
    fs
      .readFileSync('/proc/self/status', 'latin1')
      .split('\n')
      .map((line) => line.split(/:\s+/))
      .filter((pair) => pair.length === 2),
  );
  const cgroup = (name) => {
    try {
      return fs.readFileSync(`/sys/fs/cgroup/${name}`, 'latin1').trim();
    } catch {
      return null;
    }
  };
  const script = '/tmp/probe.sh';
  fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const resolved = await Promise.race([
    lookup('registry.npmjs.org').then(
      () => true,
      () => false,
    ),
    new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
  ]);
  const connected = await Promise.all(header.connect.map(([host, port]) => connects(host, port)));
  finish({
    uid: process.getuid(),
    gid: process.getgid(),
    interfaces: Object.keys(os.networkInterfaces()),
    dns_resolved: resolved,
    connected: header.connect.filter((_, index) => connected[index]).map(([host, port]) => `${host}:${port}`),
    root_write: ['/', '/usr', '/etc', '/usr/local/bin'].map((directory) =>
      attempt(() => fs.writeFileSync(path.join(directory, 'probe'), 'x')),
    ),
    work_write: attempt(() => fs.writeFileSync('/work/probe', 'x')),
    tmp_exec: spawnSync(script).error?.code ?? 'ok',
    visible_host_paths: header.host_paths.filter((item) => fs.existsSync(item)),
    mounts: fs
      .readFileSync('/proc/self/mountinfo', 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ')[4]),
    environment: Object.keys(process.env).sort(),
    capabilities: [status.CapInh, status.CapPrm, status.CapEff, status.CapBnd, status.CapAmb],
    no_new_privs: status.NoNewPrivs ?? null,
    seccomp: status.Seccomp ?? null,
    kernel: os.release(),
    pids_max: cgroup('pids.max'),
    memory_max: cgroup('memory.max'),
  });
}

/** How a direct connection ends: `connected`, or the reason why not. */
function knock(target) {
  const [host, port] = target.split(':');
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port) });
    const end = (code) => {
      socket.destroy();
      resolve({ target, code });
    };
    socket.setTimeout(3000, () => end('ETIMEDOUT'));
    socket.on('connect', () => end('connected'));
    socket.on('error', (error) => end(error.code ?? 'failed'));
  });
}

/** What the proxy answers to a request for a connection, and the connection when it agrees. */
function ask(target) {
  const { hostname, port } = new URL(header.proxy);
  return new Promise((resolve) => {
    const request = http.request({ host: hostname, port, method: 'CONNECT', path: target, timeout: 10_000 });
    request.on('connect', (response, socket) => resolve({ status: response.statusCode, socket }));
    request.on('response', (response) => resolve({ status: response.statusCode, socket: response.socket }));
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve({ status: 0, socket: null }));
    request.end();
  });
}

/** Whether a site answers with a valid certificate through a connection that was opened to the registry. */
async function reaches(servername) {
  const { status, socket } = await ask(`${header.registry}:443`);
  if (status !== 200 || !socket) return false;
  return new Promise((resolve) => {
    // The certificate does not matter: getting any answer as another site would already be too much.
    const secure = tls.connect({ socket, servername, rejectUnauthorized: servername === header.registry });
    const end = (value) => {
      secure.destroy();
      resolve(value);
    };
    secure.setTimeout(10_000, () => end(false));
    secure.on('secureConnect', () => end(true));
    secure.on('error', () => end(false));
    secure.on('close', () => end(false));
  });
}

async function probeNetwork() {
  const own = new Set(
    Object.values(os.networkInterfaces())
      .flat()
      .map((item) => item.address),
  );
  const joined = [...own].find((address) => net.isIPv4(address) && !address.startsWith('127.'));
  // The first address of a network usually belongs to the computer it is on.
  const gateway = joined.replace(/(?<!\d)\d+$/, '1');
  // With no address for that computer, the proxy or this container has the first one.
  own.add(new URL(header.proxy).hostname);
  const direct = [...header.direct, `${gateway}:22`, `${gateway}:80`].filter(
    (target) => !own.has(target.split(':')[0]),
  );
  const through = header.through_proxy.map(async (target) => {
    const { status, socket } = await ask(target);
    socket?.destroy();
    return { target, status };
  });
  finish({
    direct: await Promise.all(direct.map(knock)),
    through_proxy: await Promise.all(through),
    other_site: await reaches('example.com'),
    registry: await reaches(header.registry),
  });
}

process.chdir(WORK);
if (header.task === 'probe') await probe();
else if (header.task === 'probe-network') await probeNetwork();
else {
  // A shell pattern, or Node's own search for test files, would hand such a name to Node as an option, which can
  // hide failing tests. Only names at the top can start an argument that way.
  const option = header.files.find(([name]) => name.startsWith('-'));
  if (option && header.task !== 'npm-fetch') {
    log(
      `Tests were not run: ${JSON.stringify(option[0])} could be read as an option, because it starts with "-".\n`,
    );
    finish({ ...empty(), exit_code: 1, timed_out: false });
  }
  unpackFiles();
  await unpackArchive();
  // Everything the host sends has been read, so tests find nothing on this pipe.
  if (header.task === 'node-test') await nodeTest();
  else if (header.task === 'npm-test') await npmTest();
  else if (header.task === 'npm-fetch') npmFetch();
  else process.exit(93);
}
