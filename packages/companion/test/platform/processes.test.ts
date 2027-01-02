import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  browserCommand,
  type Computer,
  endStrays,
  endTree,
  type Running,
  running,
  type Start,
  type SystemPrograms,
  systemPrograms,
  textCommand,
} from '../../src/platform/index.ts';
import { tempDir } from '../runner/helpers.ts';
import { NO_SHELL } from '../system.ts';

const WINDOWS: Computer = { platform: 'win32', env: { SystemRoot: 'D:\\Windows' } };
type Command = Parameters<Start>;

/** Writes down what would be started there and gives the same answer each time. */
function pretend(here: Computer, answer: string | null): { commands: Command[]; system: SystemPrograms } {
  const commands: Command[] = [];
  const system = systemPrograms(here, (...command) => {
    commands.push(command);
    return answer;
  });
  return { commands, system };
}

const startedByUs = (pid: number): number =>
  running({ pid, exitCode: null, signalCode: null, kill: () => true }).pid!;

test('Windows ends the whole tree with its own program, and never by a number that may be somebody else', () => {
  const signals: unknown[] = [];
  const kill = (signal: unknown): boolean => signals.push(signal) > 0;
  const program = (more: Partial<ChildProcess> = {}): Running =>
    running({ ...{ pid: 1234, exitCode: null, signalCode: null }, kill, ...more });
  const works = pretend(WINDOWS, '');
  endTree(program(), 'SIGTERM', works.system);
  assert.deepEqual(works.commands, [['D:\\Windows\\System32\\taskkill.exe', ['/PID', '1234', '/T', '/F']]]);
  assert.deepEqual(signals, []);
  endTree(program(), 'SIGKILL', pretend(WINDOWS, null).system);
  assert.deepEqual(signals, ['SIGKILL'], 'at least the program itself');
  const { commands, system } = pretend(WINDOWS, '');
  endTree(program({ exitCode: 0 }), 'SIGKILL', system);
  endTree(program({ pid: undefined }), 'SIGKILL', system);
  assert.deepEqual(commands, []);
});

test('on Windows only children from the time of the program count as left behind', () => {
  const ended = { pid: startedByUs(1234), from: 1000, until: 2000, marker: 'A=1' };
  const list = '50 999\r\n51 1000\r\n52 2000\r\n53 2001\r\nerror 1500\r\n54 1500 x\r\n1 1500\r\n';
  const { commands, system } = pretend(WINDOWS, list);
  endStrays(ended, system);
  assert.match(commands[0]![0], /^D:\\Windows\\System32\\.*powershell\.exe$/);
  assert.match(commands[0]![1].at(-1)!, /WHERE ParentProcessId=1234'/);
  assert.deepEqual(
    commands.slice(1).map(([, args]) => args[1]),
    ['51', '52'],
  );
});

test('only programs of ours can be ended, and nothing but our own marker is looked for', (t) => {
  const windows = pretend(WINDOWS, '1 1');
  const kill = t.mock.method(process, 'kill', () => true);
  const elsewhere = pretend({ platform: 'linux', env: {} }, null).system;
  startedByUs(4321);
  const odd = [
    0,
    1,
    -1,
    1.5,
    Number.NaN,
    process.pid,
    999_999,
    "4321' -or 1",
    [4321],
    { valueOf: () => 4321 },
  ];
  for (const pid of odd as number[]) {
    assert.equal(windows.system.endTreeOnWindows(pid), false);
    assert.deepEqual(windows.system.childrenOnWindows({ pid, from: 0, until: 1 }), []);
    elsewhere.endOne(pid);
    elsewhere.endGroup(pid, 'SIGKILL');
  }
  elsewhere.endGroup(4321, 'SIGUSR1' as 'SIGTERM');
  assert.deepEqual(windows.commands, []);
  assert.equal(kill.mock.callCount(), 0);
  elsewhere.endGroup(4321, 'SIGTERM');
  assert.deepEqual(kill.mock.calls[0]!.arguments, [-4321, 'SIGTERM']);

  const marker = 'INVITEDHANDS_RUN=0123456789abcdef';
  const list = [
    `  51 node a.js HOME=/Users/a ${marker}`,
    '  52 other TOKEN=secret',
    `  53 b ${marker}0`,
    `  ${process.pid} node ${marker}`,
    `54 c d ${marker} E=f`,
    '',
  ].join('\n');
  const mac = pretend({ platform: 'darwin', env: {} }, list);
  const others = ['', 'T', 'TOKEN=', '=', ' ', 'TERM_PROGRAM=Apple_Terminal', `X${marker}`, [marker]];
  for (const all of others as string[]) {
    assert.deepEqual(mac.system.markedOnMac(all), []);
    assert.deepEqual(elsewhere.markedOnLinux(all), []);
  }
  assert.deepEqual(mac.commands, []);
  // A longer value that only begins with the marker belongs to somebody else, and we never end ourselves.
  assert.deepEqual(mac.system.markedOnMac(marker), [51, 54]);
  assert.equal(mac.commands[0]![0], '/bin/ps');
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function gone(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50 && alive(pid); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  return !alive(pid);
}

const FOREVER = 'setInterval(() => {}, 1000)';
/** Starts another program, says its number and then does `after`. */
const parent = (detached: boolean, after: string): string =>
  `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(FOREVER)}], { detached: ${detached}, stdio: 'ignore' }); c.unref(); console.log(c.pid); ${after}`;

async function started(t: TestContext, script: string, env = process.env): Promise<[ChildProcess, number]> {
  const child = spawn(process.execPath, ['-e', script], {
    detached: process.platform !== 'win32',
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [text] = await once(child.stdout!, 'data');
  const pid = Number(text);
  assert.ok(pid > 0);
  t.after(() => {
    child.kill('SIGKILL');
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  return [child, pid];
}

test('ending a program on this very system also ends what it started', async (t) => {
  const [child, pid] = await started(t, parent(false, FOREVER));
  const exit = once(child, 'exit');
  endTree(running(child), 'SIGKILL');
  await exit;
  assert.ok(await gone(pid));
});

test('what a program left behind on this very system is found and ended', {
  todo: process.platform === 'darwin' && 'not written yet for macOS',
}, async (t) => {
  const from = Date.now();
  const [name, value] = ['INVITEDHANDS_RUN', randomBytes(16).toString('hex')];
  const [child, pid] = await started(t, parent(true, ''), { ...process.env, [name]: value });
  if (child.exitCode === null) await once(child, 'exit');
  assert.ok(alive(pid));
  endStrays({
    pid: running(child).pid!,
    from: from - 100,
    until: Date.now() + 100,
    marker: `${name}=${value}`,
  });
  assert.ok(await gone(pid));
});

test('when our own program ends in the middle of a job, nothing of that job goes on running', {
  todo: process.platform === 'darwin' && 'not written yet for macOS',
}, async (t) => {
  const marker = `INVITEDHANDS_RUN=${randomBytes(16).toString('hex')}`;
  const [name, value] = marker.split('=') as [string, string];
  // The number of the one that left the group, handed on by the program in between.
  const ours = `
import { startManaged } from ${JSON.stringify(new URL('../../src/runner/process.ts', import.meta.url).href)};
const options = { cwd: process.cwd(), env: { ${name}: '${value}' }, marker: '${marker}', timeout_ms: 60_000, max_stdout: 100 };
const args = ['-e', ${JSON.stringify(parent(true, FOREVER))}];
startManaged({ file: process.execPath, args, ...options, on_stdout: (text) => {
  process.stdout.write(text, () => process.exit(1));
} });
`;
  const child = spawn(process.execPath, ['--input-type=module-typescript', '-e', ours], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [text] = await once(child.stdout, 'data');
  const pid = Number(text);
  t.after(() => {
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  assert.ok(pid > 1);
  if (child.exitCode === null) await once(child, 'exit');
  assert.ok(await gone(pid));
});

test('each system opens the page with its own program, and on a Mac nobody else sees the address', () => {
  const page = 'http://127.0.0.1:4711/secret-link';
  const open = (here: Computer) => browserCommand(page, (url) => `/private/leads-to-${url.length}`, here);
  assert.deepEqual(open({ platform: 'darwin', env: {} }), [
    '/usr/bin/open',
    [`/private/leads-to-${page.length}`],
  ]);
  assert.deepEqual(open(WINDOWS), [
    'D:\\Windows\\System32\\rundll32.exe',
    ['url.dll,FileProtocolHandler', page],
  ]);
  for (const url of ['http://127.0.0.1/x', 'http://localhost:1/x', 'file:///etc/passwd', `${page}/../x`])
    assert.equal(browserCommand(url, String, WINDOWS), null, url);
});

test('on Linux the page only opens where there is a screen', { skip: NO_SHELL }, (t) => {
  const folder = tempDir(t);
  writeFileSync(join(folder, 'xdg-open'), '#!/bin/sh\n');
  chmodSync(join(folder, 'xdg-open'), 0o755);
  const page = 'http://127.0.0.1:4711/secret-link';
  const open = (env: Computer['env']) =>
    browserCommand(page, String, { platform: 'linux', env: { PATH: folder, ...env } });
  assert.equal(open({}), null);
  assert.deepEqual(open({ DISPLAY: ':0' }), [join(folder, 'xdg-open'), [page]]);
  assert.deepEqual(open({ WAYLAND_DISPLAY: 'wayland-0' }), [join(folder, 'xdg-open'), [page]]);
});

test('a page to read opens in the default browser, and an old text file in an editor', () => {
  const page = 'C:\\Users\\A Person\\read-012345.html';
  assert.deepEqual(textCommand(page, WINDOWS), [
    'D:\\Windows\\System32\\rundll32.exe',
    ['url.dll,FileProtocolHandler', page],
  ]);
  assert.match(textCommand('read-012345.txt', WINDOWS)![0], /notepad\.exe$/);
  const mac: Computer = { platform: 'darwin', env: {} };
  assert.deepEqual(textCommand('/x/read-012345.html', mac), ['/usr/bin/open', ['/x/read-012345.html']]);
  assert.deepEqual(textCommand('/x/read-012345.txt', mac), ['/usr/bin/open', ['-t', '/x/read-012345.txt']]);
  assert.equal(textCommand('/x/read-012345.html', { platform: 'linux', env: {} }), null);
});
