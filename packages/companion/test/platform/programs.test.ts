import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  behindShim,
  type Computer,
  type Disk,
  findProgram,
  searchFolders,
  startOf,
  whyMissing,
} from '../../src/platform/index.ts';
import { runManaged } from '../../src/runner/process.ts';
import { tempDir } from '../runner/helpers.ts';
import { NO_MODES } from '../system.ts';

const CRLF = (...lines: string[]): string => `${lines.join('\r\n')}\r\n`;

/** CONSTRUCTED from the source of npm's `cmd-shim`, not copied from a Windows computer. */
const HEAD = [
  ...['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start'],
  ...['SETLOCAL', 'CALL :find_dp0'],
];
const npmNative = (target: string): string => CRLF(...HEAD, `"%dp0%\\${target}"   %*`);
const npmScript = (target: string, program = 'node', flags = ''): string =>
  CRLF(
    ...HEAD,
    '',
    `IF EXIST "%dp0%\\${program}.exe" (`,
    `  SET "_prog=%dp0%\\${program}.exe"`,
    ') ELSE (',
    `  SET "_prog=${program}"`,
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${flags} "%dp0%\\${target}" %*`,
  );
/** CONSTRUCTED from the source of pnpm's `cmd-shim`. */
const pnpmScript = (target: string): string =>
  CRLF(
    '@SETLOCAL',
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ') ELSE (',
    '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
    `  node  "%~dp0\\${target}" %*`,
    ')',
  );

const NPM = 'C:\\Users\\Ada Example\\AppData\\Roaming\\npm';
const CLAUDE = 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
const CODEX = 'node_modules\\@openai\\codex\\bin\\codex.js';

const disk = (files: Record<string, string>): Disk => ({
  isProgram: (file) => Object.hasOwn(files, file),
  read: (file) => files[file]!,
});
const windows = (env: Computer['env']): Computer => ({ platform: 'win32', env });

test('the program behind an npm or pnpm file for Windows is found without running that file', () => {
  const shim = `${NPM}\\x.cmd`;
  assert.equal(behindShim(shim, npmNative(CLAUDE)), `${NPM}\\${CLAUDE}`);
  assert.equal(behindShim(shim, npmScript(CODEX)), `${NPM}\\${CODEX}`);
  assert.equal(behindShim(shim, pnpmScript(`global\\5\\${CODEX}`)), `${NPM}\\global\\5\\${CODEX}`);
  assert.equal(behindShim(`${NPM}\\bin\\x.cmd`, pnpmScript(`..\\${CODEX}`)), `${NPM}\\${CODEX}`);
});

test('a file for Windows that does anything else is not guessed at', () => {
  for (const [what, text] of Object.entries({
    empty: '',
    'another interpreter': npmScript('tool\\run.js', 'deno'),
    'arguments that would be lost': npmScript(CODEX, 'node', '--no-warnings'),
    'arguments before the program': npmNative(CLAUDE).replace('"%dp0%', 'start "%dp0%'),
    'arguments after the program': npmNative(CLAUDE).replace('%*', '--unsafe %*'),
    'no arguments passed on': npmNative(CLAUDE).replace('%*', ''),
    'two programs': npmNative(CLAUDE) + npmNative('other\\claude.exe'),
    'a python script': npmScript('tool\\run.py', 'python'),
    'a place from a variable': CRLF('"%APPDATA%\\npm\\claude.exe" %*'),
    'a variable in the place': npmNative('%X%\\claude.exe'),
    'a remark': CRLF(`REM "%~dp0\\${CLAUDE}" %*`),
  }))
    assert.equal(behindShim(`${NPM}\\x.cmd`, text), null, what);
});

test('on Windows a program is found by its own file or behind the file of npm', () => {
  const here = windows({
    Path: `relative;"C:\\Program Files\\Git\\cmd";${NPM}`,
    USERPROFILE: 'C:\\Users\\a',
  });
  const files = {
    'C:\\Program Files\\Git\\cmd\\git.exe': '',
    [`${NPM}\\claude`]: '#!/bin/sh',
    [`${NPM}\\claude.cmd`]: npmNative(CLAUDE),
    [`${NPM}\\${CLAUDE}`]: '',
    [`${NPM}\\codex.cmd`]: npmScript(CODEX),
    [`${NPM}\\old.bat`]: '',
    [`${NPM}\\gone.cmd`]: npmNative('node_modules\\gone\\gone.exe'),
    'C:\\Users\\a\\.local\\bin\\codex.exe': '',
  };
  const find = (name: string): string | null => findProgram(name, here, disk(files));
  assert.equal(find('git'), 'C:\\Program Files\\Git\\cmd\\git.exe');
  assert.equal(find('claude'), `${NPM}\\${CLAUDE}`);
  // The script behind `codex.cmd` is missing, so the search goes on.
  assert.equal(find('codex'), 'C:\\Users\\a\\.local\\bin\\codex.exe');
  for (const name of ['old', 'gone', 'opencode']) assert.equal(find(name), null, name);
  assert.match(whyMissing('gone', here, disk(files)), /gone\.cmd cannot be started safely.*own website/);
  assert.equal(whyMissing('opencode', here, disk(files)), 'opencode was not found');
});

test('a script is started with this very Node on Windows and by itself elsewhere', () => {
  assert.deepEqual(startOf('C:\\x\\codex.js', windows({})), [process.execPath, ['C:\\x\\codex.js']]);
  assert.deepEqual(startOf('C:\\x\\claude.exe', windows({})), ['C:\\x\\claude.exe', []]);
  assert.deepEqual(startOf('/x/codex.js', { platform: 'linux', env: {} }), ['/x/codex.js', []]);
});

test('relative folders are never searched, and the usual ones of each system are', () => {
  const PATH = ['.', '', 'node_modules/.bin', '/usr/bin'].join(':');
  assert.deepEqual(searchFolders({ platform: 'linux', env: { PATH, HOME: '/home/a' } }), [
    '/usr/bin',
    '/home/a/.local/bin',
  ]);
  assert.deepEqual(searchFolders({ platform: 'linux', env: { PATH, HOME: 'a' } }), ['/usr/bin']);
  const mac = searchFolders({ platform: 'darwin', env: { PATH, HOME: '/Users/a' } });
  assert.equal(mac[0], '/usr/bin', 'what the person chose comes first');
  for (const folder of ['/opt/homebrew/bin', '/Users/a/.docker/bin', '/Users/a/.local/bin'])
    assert.ok(mac.includes(folder), folder);
  // The last three depend on the current drive or its current folder, although Node calls two of them absolute.
  const changing = ['.', '', 'C:', 'x\\y', 'C:tools', '\\tools', '/tools'];
  const fixed = ['D:\\tools', 'd:/more', '\\\\server\\share\\bin'];
  assert.deepEqual(searchFolders(windows({ PATH: [...changing, ...fixed].join(';') })), fixed);
  assert.deepEqual(searchFolders(windows({ PATH: '', USERPROFILE: '\\Users\\a' })), []);
});

test('programs that came with a project are not taken for those of the computer', () => {
  // `npx` and `npm run` put these folders in front of PATH.
  const PATH = '/work/theirs/node_modules/.bin:/work/node_modules/.bin/:/usr/bin';
  assert.deepEqual(searchFolders({ platform: 'linux', env: { PATH } }), ['/usr/bin']);
  const Path = 'C:\\theirs\\node_modules\\.bin;C:\\Git\\cmd';
  assert.deepEqual(searchFolders(windows({ Path })), ['C:\\Git\\cmd']);
});

test('nothing is started by its bare name', async () => {
  const options = { args: ['--version'], cwd: tmpdir(), env: {}, timeout_ms: 1000, max_stdout: 100 };
  for (const file of ['git', './git', ''])
    assert.throws(() => runManaged({ ...options, file }), /not the full path/, file);
});

test('a folder or a file without the right to run is no program', { skip: NO_MODES }, (t) => {
  const [first, second] = [tempDir(t), tempDir(t)];
  mkdirSync(join(first, 'folder'));
  writeFileSync(join(first, 'tool'), '', { mode: 0o644 });
  const here: Computer = { platform: 'linux', env: { PATH: `${first}:${second}` } };
  for (const name of ['folder', 'tool', 'none']) assert.equal(findProgram(name, here), null, name);
  writeFileSync(join(second, 'tool'), '');
  chmodSync(join(second, 'tool'), 0o755);
  assert.equal(findProgram('tool', here), join(second, 'tool'));
});
