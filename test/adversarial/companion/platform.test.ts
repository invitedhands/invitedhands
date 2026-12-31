import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentEnvironment } from '../../../packages/companion/src/adapters/environment.ts';
import {
  bareEnvironment,
  type Computer,
  HERE,
  hideFolder,
} from '../../../packages/companion/src/platform/index.ts';
import { isAgentFile } from '../../../packages/companion/src/workspace/index.ts';

/**
 * Windows and macOS, seen from Linux. This shows what our code asks of those systems. How they answer, nobody has tried
 * here.
 */

const WINDOWS: Computer = {
  platform: 'win32',
  env: { SYSTEMROOT: 'C:\\Windows', PATH: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\Ada' },
};

test('on Windows, no program is looked for in the project of a stranger', (t) => {
  // Windows looks in the current folder first, unless this variable is there. The agent works in the project.
  const NAME = 'NoDefaultCurrentDirectoryInExePath';
  t.mock.property(HERE, 'platform', 'win32');
  const { env } = agentEnvironment(process.execPath, []);
  assert.ok(env[NAME], 'the agent');
  assert.ok(
    bareEnvironment('C:\\job\\home', WINDOWS)[NAME],
    'Git, Docker and the test of an installed program',
  );
});

test('an agent and a person never get programs or shortcuts out of a project', () => {
  const files = ['git.exe', 'rg.exe', 'node.com', 'tools/version.dll', 'docs/README.lnk', 'docs/desktop.ini'];
  assert.deepEqual(
    [...files, 'a.url', 'a.scf', 'a.library-ms', 'autorun.inf', 'GIT.EXE', 'a.scr'].filter(
      (path) => !isAgentFile(path),
    ),
    [],
  );
});

test('the name of the account does not get into a public text, however a program writes the home folder', () => {
  const on = (platform: NodeJS.Platform): Computer => ({ platform, env: {} });
  const cases: [text: string, folder: string, platform: NodeJS.Platform, name: RegExp][] = [
    ['C:\\Users\\Jörg Müller\\p\\a.ts', 'C:\\Users\\Jörg Müller', 'win32', /J.*rg/],
    ['file:///C:/Users/J%C3%B6rg%20M%C3%BCller/p/a.ts', 'C:\\Users\\Jörg Müller', 'win32', /J.*rg/],
    ['C:\\Users\\JRGMLL~1\\AppData\\Local\\Temp\\x', 'C:\\Users\\Jörg Müller', 'win32', /JRGMLL/],
    ['C:\\Users/Ada/p/a.ts', 'C:\\Users\\Ada', 'win32', /Ada/],
    ['\\\\localhost\\C$\\Users\\Ada\\p', 'C:\\Users\\Ada', 'win32', /Ada/],
    ['file:///home/j%C3%B6rg/p/a.ts', '/home/jörg', 'linux', /j.*rg/],
    ['"/home/j\\303\\266rg/p/a.ts"', '/home/jörg', 'linux', /j.*rg/],
  ];
  const shown = cases
    .map(([text, folder, platform, name]) => ({ text: hideFolder(text, folder, '…', on(platform)), name }))
    .filter(({ text, name }) => name.test(text))
    .map(({ text }) => text);
  assert.deepEqual(shown, []);
});

test('the folder names of an assistant do not give away the account either', () => {
  // Claude Code names the folder of a project like this, and tells the model where it keeps long results.
  const text =
    'saved to C:\\Users\\Ada\\.claude\\projects\\C--Users-Ada-AppData-Local-Temp-x\\tool-results\\1.txt';
  assert.doesNotMatch(hideFolder(text, 'C:\\Users\\Ada', '…', { platform: 'win32', env: {} }), /Ada/);
});
