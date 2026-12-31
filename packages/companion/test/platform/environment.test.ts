import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  bareEnvironment,
  type Computer,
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
    usualAddress(on('darwin', { HOME: '/Users/a' }), all),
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
