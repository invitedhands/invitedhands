import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  bareEnvironment,
  type Computer,
  contextVariables,
  gitSettings,
  isOnThisComputer,
  neutralFolder,
  onlyInstalled,
  pick,
  usualAddress,
  variable,
} from '../../src/platform/index.ts';

const WINDOWS: Computer = {
  platform: 'win32',
  env: {
    SystemRoot: 'D:\\Windows',
    ProgramFiles: 'D:\\Program Files',
    Temp: 'D:\\Temp',
    USERPROFILE: 'C:\\Users\\ada',
    APPDATA: 'C:\\Users\\ada\\AppData\\Roaming',
    GITHUB_TOKEN: 'canary',
  },
};
const on = (platform: NodeJS.Platform, env: Computer['env'] = {}): Computer => ({ platform, env });

test('names of variables ignore letter case on Windows only', () => {
  assert.equal(variable('SYSTEMROOT', WINDOWS), 'D:\\Windows');
  assert.equal(variable('SYSTEMROOT', { ...WINDOWS, platform: 'linux' }), undefined);
  assert.deepEqual(pick(['SYSTEMROOT', 'TEMP', 'NOT_SET'], WINDOWS), {
    SYSTEMROOT: 'D:\\Windows',
    TEMP: 'D:\\Temp',
  });
});

test('a bare environment leads nowhere near the real home folder', () => {
  const home = 'C:\\Users\\ada\\AppData\\Local\\Temp\\invitedhands-x\\home';
  const env = bareEnvironment(home, WINDOWS);
  assert.equal(env.SYSTEMROOT, 'D:\\Windows');
  assert.equal(env.PROGRAMFILES, 'D:\\Program Files');
  assert.ok(env.PATH!.startsWith('D:\\Windows\\System32;D:\\Windows;'), env.PATH);
  // Node fills these in from our own environment when they are missing, see `deps/uv/src/win/process.c`.
  assert.equal(env.USERPROFILE, home);
  assert.equal(`${env.HOMEDRIVE}${env.HOMEPATH}`, home);
  for (const [name, value] of Object.entries(env)) {
    assert.ok(!value.includes('canary'), name);
    if (name !== 'HOMEPATH') assert.ok(!value.replaceAll(home, '').includes('ada'), `${name}: ${value}`);
  }
  assert.deepEqual(bareEnvironment('/tmp/h', on('linux', { HOME: '/home/ada', TOKEN: 'canary' })), {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp/h',
  });
  const mac = bareEnvironment('/tmp/h', on('darwin'), ['/opt/node/bin', '/usr/bin']);
  assert.match(mac.PATH!, /^\/opt\/node\/bin:\/usr\/bin:\/opt\/homebrew\/bin:/);
});

test('on Windows, what we start does not take programs out of the current folder', () => {
  const NAME = 'NoDefaultCurrentDirectoryInExePath';
  assert.ok(bareEnvironment('C:\\job', WINDOWS)[NAME]);
  assert.ok(onlyInstalled(WINDOWS)[NAME]);
  assert.deepEqual(onlyInstalled(on('linux')), {});
});

test('a program with a bare environment starts on this very system and does not see our home folder', () => {
  const script = 'console.log(JSON.stringify([require("os").homedir(), process.env]))';
  const home = process.platform === 'win32' ? 'C:\\nowhere' : '/nowhere';
  const { stdout, status } = spawnSync(process.execPath, ['-e', script], { env: bareEnvironment(home) });
  assert.equal(status, 0);
  const [seen, env] = JSON.parse(stdout.toString());
  assert.equal(seen, home);
  assert.equal(env.HOME, home);
});

test('programs start in a folder that no other user can fill', () => {
  assert.equal(neutralFolder(on('linux')), '/');
  assert.equal(neutralFolder(on('darwin')), '/');
  assert.equal(neutralFolder(WINDOWS), 'D:\\Windows');
  assert.equal(neutralFolder(on('win32', { SYSTEMROOT: 'relative' })), 'C:\\Windows');
});

test('Git looks for hooks where nobody can leave any', () => {
  assert.deepEqual(gitSettings('/usr/bin/git', on('linux')), ['core.hooksPath=/dev/null']);
  const settings = gitSettings('C:\\Program Files\\Git\\cmd\\git.exe', WINDOWS);
  assert.ok(settings.includes('core.hooksPath=C:\\Program Files\\Git\\cmd\\no-hooks'));
  assert.ok(settings.includes('http.sslBackend=schannel'));
});

test('the usual address of Docker is known for each system, and only this computer counts', () => {
  const none = (): boolean => false;
  const all = (): boolean => true;
  assert.equal(usualAddress(on('linux', { HOME: '/home/a' }), all), 'unix:///var/run/docker.sock');
  assert.equal(usualAddress(on('darwin', { HOME: '/Users/a' }), none), 'unix:///var/run/docker.sock');
  assert.equal(
    usualAddress(on('darwin', { HOME: '/Users/a' }), all, '/work/project', null),
    'unix:///Users/a/.docker/run/docker.sock',
  );
  assert.equal(usualAddress(WINDOWS, none), 'npipe:////./pipe/docker_engine');
  for (const address of [
    'unix:///var/run/docker.sock',
    'npipe:////./pipe/docker_engine',
    'npipe:////./pipe/dockerDesktopLinuxEngine',
  ])
    assert.ok(isOnThisComputer(address), address);
  for (const address of [
    'tcp://127.0.0.1:2375',
    'ssh://me@server',
    'npipe:////server/pipe/docker_engine',
    '',
  ])
    assert.ok(!isOnThisComputer(address), address);
});

test('a socket with the name of a computer, or in the project, does not count', () => {
  const here = on('linux', { HOME: '/home/a' });
  const is = (address: string): boolean => isOnThisComputer(address, here, '/work/project', '/home/a');
  assert.ok(is('unix:///var/run/docker.sock'));
  assert.ok(is('unix:///home/a/.docker/run/docker.sock'));
  assert.ok(!is('unix://server/var/run/docker.sock'));
  assert.ok(!is('unix://docker.sock'));
  assert.ok(!is('unix:///work/project/docker.sock'));
});

test('a link or a file in the account is no socket', { skip: process.platform === 'win32' }, async (t) => {
  // Short, because the name of a socket has a limit.
  const home = mkdtempSync('/tmp/ih-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const socket = join(home, 'docker.sock');
  const server = createServer();
  await new Promise<void>((done) => server.listen(socket, done));
  t.after(() => server.close());
  writeFileSync(join(home, 'file.sock'), '');
  symlinkSync(socket, join(home, 'link.sock'));
  const here: Computer = { platform: process.platform, env: {} };
  const is = (name: string): boolean =>
    isOnThisComputer(`unix://${join(home, name)}`, here, '/work/project', home);
  assert.ok(is('docker.sock'));
  assert.ok(is('not-there.sock'));
  assert.ok(!is('file.sock'));
  assert.ok(!is('link.sock'));
});

test('Docker is not asked with settings from the project', () => {
  const here = on('linux');
  const context = (env: Record<string, string>) => contextVariables(env, here, '/work/project', '/home/a');
  const own = { HOME: '/home/a', DOCKER_CONFIG: '/home/a/.docker', DOCKER_CONTEXT: 'rootless' };
  assert.deepEqual(context(own), own);
  assert.deepEqual(context({ ...own, DOCKER_CONFIG: '/work/project/docker' }), { HOME: '/home/a' });
  assert.deepEqual(
    context({ HOME: '/work/project', USERPROFILE: '/work/project/u', DOCKER_CONTEXT: 'other' }),
    { HOME: '/home/a', USERPROFILE: '/home/a' },
  );
  assert.equal(
    usualAddress(on('darwin', { HOME: '/work/project' }), () => true, '/work/project', '/Users/a'),
    'unix:///Users/a/.docker/run/docker.sock',
  );
});

test('only the places of the system and of this account count for a socket or a pipe', () => {
  const here = on('linux', { HOME: '/home/a' });
  const is = (address: string): boolean => isOnThisComputer(address, here, '/work/project', '/home/a');
  for (const address of [
    'unix:///run/user/1000/docker.sock',
    'unix:///run/podman/podman.sock',
    'npipe:////./pipe/dockerDesktopLinuxEngine',
    'npipe:////./pipe/podman-machine-default',
  ])
    assert.ok(is(address), address);
  for (const address of [
    'unix:///tmp/docker.sock',
    'unix:///home/b/docker.sock',
    'unix:///home/a/../b/docker.sock',
    'unix:///run/../tmp/docker.sock',
    'npipe:////./pipe/other',
    'npipe:////./pipe/docker_engine/../other',
  ])
    assert.ok(!is(address), address);
});

test('Docker is not asked with settings or a socket from outside of the account', () => {
  const context = (env: Record<string, string>) =>
    contextVariables(env, on('linux'), '/work/project', '/home/a');
  assert.deepEqual(context({ HOME: '/tmp/h', DOCKER_CONFIG: '/tmp/h/.docker', DOCKER_CONTEXT: 'other' }), {
    HOME: '/home/a',
  });
  for (const DOCKER_HOST of ['unix:///work/project/docker.sock', 'unix:///tmp/docker.sock'])
    assert.deepEqual(context({ DOCKER_HOST }), {}, DOCKER_HOST);
  // One of another machine is refused later and said, not silently replaced.
  for (const DOCKER_HOST of ['unix:///var/run/docker.sock', 'tcp://server:2375'])
    assert.deepEqual(context({ DOCKER_HOST }), { DOCKER_HOST }, DOCKER_HOST);
  assert.equal(
    usualAddress(on('darwin', { HOME: '/tmp/h' }), () => true, '/work/project', '/Users/a'),
    'unix:///Users/a/.docker/run/docker.sock',
  );
});
