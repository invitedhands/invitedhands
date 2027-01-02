import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import {
  accountHome,
  folderIn,
  partOfWindows,
  windowsFolder,
  windowsHome,
} from '../../src/platform/computer.ts';
import { pick } from '../../src/platform/environment.ts';
import { statePaths, trustedHome } from '../../src/platform/index.ts';

test('each system keeps our files where its other programs do', () => {
  const linux = statePaths({}, 'linux', '/home/a');
  assert.match(linux.key, /^\/home\/a\/\.config\/[\w-]+\/device-key\.json$/);
  assert.match(linux.history, /^\/home\/a\/\.local\/state\/[\w-]+\/history\.jsonl$/);
  const mac = statePaths({ XDG_CONFIG_HOME: '/elsewhere' }, 'darwin', '/Users/a');
  assert.match(mac.key, /^\/Users\/a\/Library\/Application Support\/[\w-]+\/device-key\.json$/);
  const windows = statePaths({}, 'win32', 'C:\\Users\\a');
  assert.match(windows.key, /^C:\\Users\\a\\AppData\\Local\\[\w-]+\\device-key\.json$/);
  assert.match(windows.history, /^C:\\Users\\a\\AppData\\Local\\[\w-]+\\State\\history\.jsonl$/);
});

test('on Windows nothing of ours follows a person to another computer', () => {
  const env = { APPDATA: '\\\\server\\profiles\\a\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\a\\Local' };
  for (const [name, file] of Object.entries(statePaths(env, 'win32', 'C:\\Users\\a')))
    assert.ok(file.startsWith('C:\\Users\\a\\Local\\'), `${name}: ${file}`);
});

test('a home folder outside the one of the account does not count for the real program', () => {
  const account = accountHome()!;
  const outside = path.join(path.parse(account).root, 'made-up-home');
  assert.equal(trustedHome(outside), account);
  assert.equal(trustedHome(path.join(account, 'sub')), path.join(account, 'sub'));
  assert.equal(trustedHome(outside, undefined, null), outside);
});

test('a home folder inside the project does not count for the real program', () => {
  const account = accountHome()!;
  const project = path.join(account, 'project');
  for (const home of [project, path.join(project, 'sub')])
    assert.equal(trustedHome(home, project), account, home);
  for (const [home, cwd] of [
    [account, project],
    [account, account],
    [path.join(account, 'other'), project],
    [project, path.join(project, 'sub')],
  ] as const)
    assert.equal(trustedHome(home, cwd), home, `${home} from ${cwd}`);
});

test('our files stay out of a project that a variable calls the home folder', () => {
  const account = '/home/a';
  const project = `${account}/project`;
  for (const platform of ['linux', 'darwin'] as const) {
    const usual = statePaths({}, platform, account, project, account);
    assert.ok(usual.key.startsWith('/home/a/'), usual.key);
    assert.deepEqual(statePaths({}, platform, account, account, account), usual);
    const env = { XDG_CONFIG_HOME: `${project}/config`, XDG_STATE_HOME: `${project}/state` };
    for (const home of [project, `${project}/sub`])
      assert.deepEqual(statePaths(env, platform, home, project, account), usual, `${platform} ${home}`);
  }
});

test('with the home folder of the account, no folder for settings leads out of it', {
  skip: process.platform !== 'linux' && 'only Linux has these variables',
}, () => {
  const account = accountHome()!;
  const outside = '/made-up-settings';
  const paths = statePaths({ XDG_CONFIG_HOME: outside, XDG_STATE_HOME: outside }, 'linux', account, '/tmp');
  assert.ok(paths.configDir.startsWith(`${account}/.config/`), paths.configDir);
  assert.ok(paths.stateDir.startsWith(`${account}/.local/state/`), paths.stateDir);
  const inside = statePaths({ XDG_CONFIG_HOME: `${account}/settings` }, 'linux', account, '/tmp');
  assert.ok(inside.configDir.startsWith(`${account}/settings/`), inside.configDir);
});

test('a relative folder in the environment is ignored', () => {
  assert.match(statePaths({ XDG_CONFIG_HOME: 'x' }, 'linux', '/home/a').config, /^\/home\/a\/\.config\//);
  assert.match(statePaths({ LOCALAPPDATA: 'x' }, 'win32', 'C:\\Users\\a').config, /^C:\\Users\\a\\AppData/);
});

test('on Windows our files never go to a share or a relative folder', () => {
  const home = 'C:\\Users\\a';
  for (const LOCALAPPDATA of [
    '\\\\attacker\\share',
    '//attacker/share',
    '\\\\?\\UNC\\a\\b',
    'relative',
    'C:x',
    '\\tools',
  ])
    assert.equal(
      statePaths({ LOCALAPPDATA }, 'win32', home).key,
      `${home}\\AppData\\Local\\invitedhands\\device-key.json`,
    );
  assert.equal(
    windowsHome('\\\\attacker\\share', () => 'C:\\Users\\real'),
    'C:\\Users\\real',
  );
  assert.equal(
    windowsHome('relative', () => 'C:\\Users\\real'),
    'C:\\Users\\real',
  );
  assert.doesNotMatch(statePaths({}, 'win32', '\\\\attacker\\share').key, /attacker/);
});

test('a folder of Windows that a project moved to a share is neither used nor handed on', () => {
  for (const bad of ['\\\\attacker\\share', '//attacker/share', 'relative']) {
    const here = {
      platform: 'win32',
      env: { SYSTEMROOT: bad, PROGRAMDATA: bad, LOCALAPPDATA: bad },
    } as const;
    assert.equal(windowsFolder(here), 'C:\\Windows');
    assert.equal(partOfWindows('schtasks.exe', here), 'C:\\Windows\\System32\\schtasks.exe');
    assert.equal(folderIn('ProgramData', here), null);
    assert.deepEqual(pick(['SYSTEMROOT', 'PROGRAMDATA', 'LOCALAPPDATA'], here), {
      SYSTEMROOT: 'C:\\Windows',
    });
  }
});

test('a project cannot name the folder of Windows, so its programs are never started', () => {
  for (const bad of [
    'C:\\Users\\a\\repo\\fakewin',
    'C:\\Users\\a',
    'D:\\repo',
    'C:\\Users\\a\\repo\\Windows',
    'C:\\Windows\\..\\Users\\a\\repo',
  ]) {
    const here = { platform: 'win32', env: { SYSTEMROOT: bad, WINDIR: bad } } as const;
    assert.equal(partOfWindows('schtasks.exe', here), 'C:\\Windows\\System32\\schtasks.exe', bad);
    assert.deepEqual(pick(['SYSTEMROOT', 'WINDIR'], here), {
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
    });
  }
  assert.equal(windowsFolder({ platform: 'win32', env: { SYSTEMROOT: 'D:\\WINNT\\' } }), 'D:\\WINNT\\');
});

test('LOCALAPPDATA only counts inside the home folder and outside of the project', () => {
  const home = 'C:\\Users\\a';
  const usual = `${home}\\AppData\\Local\\invitedhands`;
  const repo = `${home}\\repo`;
  for (const LOCALAPPDATA of [`${repo}\\.local`, repo, 'c:\\users\\A\\REPO\\x', 'D:\\repo\\.local'])
    assert.equal(statePaths({ LOCALAPPDATA }, 'win32', home, repo).configDir, usual, LOCALAPPDATA);
  assert.equal(
    statePaths({ LOCALAPPDATA: `${home}\\Elsewhere` }, 'win32', home, repo).configDir,
    `${home}\\Elsewhere\\invitedhands`,
  );
});

test('a folder for settings inside the folder where the program was started is ignored, without any mark', () => {
  const cwd = '/tmp/download';
  const env = { XDG_CONFIG_HOME: `${cwd}/config`, XDG_STATE_HOME: cwd };
  const paths = statePaths(env, 'linux', '/home/a', cwd);
  assert.match(paths.configDir, /^\/home\/a\/\.config\//);
  assert.match(paths.stateDir, /^\/home\/a\/\.local\/state\//);
  // Elsewhere it counts, and somebody who works in their home folder or above it has no project there.
  assert.match(statePaths(env, 'linux', '/home/a', '/tmp/other').configDir, /^\/tmp\/download\/config\//);
  for (const above of ['/', '/home/a'])
    assert.match(
      statePaths({ XDG_CONFIG_HOME: '/home/a/settings' }, 'linux', '/home/a', above).configDir,
      /^\/home\/a\/settings\//,
    );
});
