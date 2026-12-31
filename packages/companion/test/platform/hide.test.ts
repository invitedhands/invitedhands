import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hideFolder } from '../../src/platform/index.ts';
import { workOf } from '../system.ts';

const hide = (text: string, folder: string, platform: NodeJS.Platform): string =>
  hideFolder(text, folder, '[x]', { platform, env: {} });

test('a folder of this computer is removed from text in every way that programs write it', () => {
  const ada = 'C:\\Users\\ada';
  for (const [text, clean] of [
    ['at C:\\Users\\ada\\p\\a.js:1', 'at [x]\\p\\a.js:1'],
    ['at c:\\users\\ADA\\p', 'at [x]\\p'],
    ['{"cwd":"C:\\\\Users\\\\ada\\\\p"}', '{"cwd":"[x]\\\\p"}'],
    ['file:///C:/Users/ada/p', 'file:///[x]/p'],
    ['cd /c/Users/ada/p', 'cd [x]/p'],
    ['cd /mnt/c/Users/ada/p', 'cd [x]/p'],
    ['C:\\Users\\bob', 'C:\\Users\\bob'],
  ] as const)
    assert.equal(hide(text, ada, 'win32'), clean);
  assert.equal(hide('/private/var/f/T/a and /var/f/T/a', '/private/var/f/T', 'darwin'), '[x]/a and [x]/a');
  assert.equal(hide('/home/ada/x /HOME/ADA $&', '/home/ada', 'linux'), '[x]/x /HOME/ADA $&');
  assert.equal(hide('a/b', '/', 'linux'), 'a/b', 'the root of the disk names nobody');
  assert.equal(hide('C:\\x', 'C:\\', 'win32'), 'C:\\x');
});

test('a name with other letters than A to Z is removed in every form', () => {
  const windows = 'C:\\Users\\Jörg Müller';
  for (const [text, clean] of [
    ['file:///C:/Users/J%C3%B6rg%20M%C3%BCller/p', 'file:///[x]/p'],
    ['file:///c%3a/Users/j%c3%b6rg%20m%c3%bcller/p', 'file:///[x]/p'],
    ['C%3A%5CUsers%5CJ%C3%96RG%20M%C3%9CLLER%5Cp', '[x]%5Cp'],
    ['{"cwd":"C:\\\\Users\\\\J\\u00f6rg M\\u00FCller\\\\p"}', '{"cwd":"[x]\\\\p"}'],
    ['C:\\Users\\JRGMLL~1\\AppData', '[x]\\AppData'],
    ['\\\\localhost\\C$\\Users\\Jörg Müller\\p', '[x]\\p'],
    ['\\\\?\\C:\\Users\\Jörg Müller\\p', '\\\\?\\[x]\\p'],
    ['C:\\Users/Jörg Müller/p', '[x]/p'],
  ] as const)
    assert.equal(hide(text, windows, 'win32'), clean, text);
  for (const text of ['/home/jörg/p', '/home/jo\u0308rg/p', '/home/j%C3%B6rg/p', '/home/j\\303\\266rg/p'])
    for (const platform of ['linux', 'darwin'] as const)
      assert.equal(hide(text, '/home/jörg', platform), '[x]/p');
  assert.equal(hide('\\\\SRV\\homes\\Ada\\p', '\\\\srv\\homes\\ada', 'win32'), '[x]\\p');
});

test('the folder names that Claude Code makes out of others are removed too', () => {
  for (const [text, folder, platform, clean] of [
    ['p\\C--Users-Ada-AppData-x\\1', 'C:\\Users\\Ada', 'win32', 'p\\[x]-AppData-x\\1'],
    ['p/C--Users-J-rg-M-ller/1', 'C:\\Users\\Jörg Müller', 'win32', 'p/[x]/1'],
    ['p/C--Users-JRGMLL-1-AppData', 'C:\\Users\\Jörg Müller', 'win32', 'p/[x]-AppData'],
    ['p/--srv-homes-ada-p', '\\\\srv\\homes\\ada', 'win32', 'p/[x]-p'],
    ['p/-home-j-rg/1 p/-home-jo-rg-p', '/home/jörg', 'linux', 'p/[x]/1 p/[x]-p'],
    ['p/-private-var-f-T-a p/-var-f-T', '/private/var/f/T', 'darwin', 'p/[x]-a p/[x]'],
    ['p/-home-adam at-home-ada C--Users-Ada', '/home/ada', 'linux', 'p/-home-adam at-home-ada C--Users-Ada'],
    ['docker run --root non-root', '/root', 'linux', 'docker run --root non-root'],
  ] as const)
    assert.equal(hide(text, folder, platform), clean, text);
});

test('other folders stay as they are', () => {
  for (const text of ['src/home/bob.ts', '/home/bob/p', 'https://example.org/home', 'the home of ada'])
    assert.equal(hide(text, '/home/ada', 'linux'), text);
  for (const text of ['C:\\Users\\Bob\\p', 'D:\\Users\\Ada\\p', 'users/ada', 'C:\\Users\\PROGRA~1'])
    assert.equal(hide(text, 'C:\\Users\\Ada', 'win32'), text);
});

test('a long hostile text takes no noticeable time', () => {
  const long = [
    ...['/', '\\', '%5C', '//a', '\\\\a\\', 'C:\\Users\\', 'J~1'].map((part) => part.repeat(50_000)),
  ];
  const [, work] = workOf(() => {
    for (const text of long)
      for (const platform of ['win32', 'linux', 'darwin'] as const)
        hide(text, platform === 'win32' ? 'C:\\Users\\Jörg Müller' : '/home/jörg', platform);
  });
  assert.ok(work < 3000, `${work} ms`);
});
