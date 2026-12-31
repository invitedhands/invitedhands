import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRODUCT } from '@invitedhands/protocol';
import { programPaths } from '../../src/platform/index.ts';
import { startsWell } from '../../src/program/trial.ts';
import { newFolder } from '../system.ts';

/** `start.mjs` with made-up versions that only say their number. */

const START = fileURLToPath(new URL('../../src/start.mjs', import.meta.url));

interface Said {
  code: number | null;
  out: string;
  err: string;
}

function start(
  file: string,
  args: string[] = [],
  env: Record<string, string> = {},
  input = '',
): Promise<Said> {
  return new Promise((resolve, reject) => {
    const system = { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' };
    const child = spawn(process.execPath, [file, ...args], { env: { ...system, ...env } });
    let [out, err] = ['', ''];
    child.stdout.on('data', (text) => {
      out += text;
    });
    child.stderr.on('data', (text) => {
      err += text;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
    child.stdin.end(input);
  });
}

/** A home folder of its own. The file asks the system for it, so this one question gets another answer here. */
function computer(t: TestContext) {
  const home = newFolder('start-', (remove) => t.after(remove));
  const place = programPaths(process.platform, home);
  const code = readFileSync(START, 'utf8');
  assert.equal(code.split('userInfo().homedir').length, 2, 'control: it asks once');
  const changed = code.replace('userInfo().homedir', () => JSON.stringify(home));
  const put = (folder: string, version: string, needs = '24.0.0'): string => {
    mkdirSync(path.join(folder, 'companion'), { recursive: true });
    writeFileSync(
      path.join(folder, 'package.json'),
      JSON.stringify({ type: 'module', version, engines: { node: `>=${needs}` } }),
    );
    writeFileSync(
      path.join(folder, 'companion/cli.js'),
      `console.log(['${version}', ...process.argv.slice(2)].join(' '));`,
    );
    const file = path.join(folder, 'companion/start.mjs');
    writeFileSync(file, changed);
    return file;
  };
  return {
    home,
    place,
    /** As npm or an assistant installs it. */
    install: (version: string, needs?: string) => put(path.join(home, 'installed', version), version, needs),
    /** As this computer puts a version there that it checked. */
    check: (version: string, needs?: string) => {
      put(path.join(place.folder, version), version, needs);
      writeFileSync(place.which, JSON.stringify({ version }));
      writeFileSync(place.start, changed);
    },
  };
}

test('the newer one of two versions works, and the timer gets the one that was checked', async (t) => {
  const here = computer(t);
  const installed = here.install('1.9.0');
  assert.equal((await start(installed, ['status'])).out, '1.9.0 status', 'nothing was checked yet');
  here.check('1.10.0');
  assert.equal((await start(installed, ['status'])).out, '1.10.0 status', 'ten is more than nine');
  const byHand = here.install('2.0.0');
  assert.equal((await start(byHand)).out, '2.0.0', 'somebody updated because of a hole');
  assert.equal((await start(here.place.start, ['background'])).out, '1.10.0 background');
});

test('a variable names no folder and no version', async (t) => {
  const here = computer(t);
  const installed = here.install('1.0.0');
  const other = computer(t);
  other.check('3.0.0');
  const env = {
    ...{ HOME: other.home, USERPROFILE: other.home, LOCALAPPDATA: path.join(other.home, 'AppData', 'Local') },
    ...{ XDG_STATE_HOME: path.join(other.home, '.local', 'state'), XDG_DATA_HOME: other.home },
  };
  assert.equal((await start(installed, [], env)).out, '1.0.0');
  // Unchanged, it asks the system for the home folder.
  const unchanged = path.join(path.dirname(installed), 'unchanged.mjs');
  copyFileSync(START, unchanged);
  assert.doesNotMatch((await start(unchanged, [], env)).out, /^3\.0\.0/);
});

test('a checked version that is damaged or named in an odd way is not used', async (t) => {
  const here = computer(t);
  const installed = here.install('1.0.0');
  here.check('1.1.0');
  for (const which of [
    '',
    'null',
    '{"version":1}',
    '{"version":"../../../installed/9.0.0"}',
    '{"version":"1.2.0"}',
  ]) {
    writeFileSync(here.place.which, which);
    assert.equal((await start(installed)).out, '1.0.0', which);
  }
  // The folder says another number than the file.
  writeFileSync(here.place.which, '{"version":"1.1.0"}');
  writeFileSync(path.join(here.place.folder, '1.1.0/package.json'), '{"type":"module","version":"1.2.0"}');
  assert.equal((await start(installed)).out, '1.0.0');
  const alone = await start(here.place.start);
  assert.deepEqual([alone.code, alone.out], [1, '']);
  assert.match(alone.err, /is not complete on this computer/);
});

test('a damaged file that names the version is said, and never a crash', async (t) => {
  const here = computer(t);
  const installed = here.install('1.0.0');
  here.check('1.1.0');
  for (const which of ['{', '{"version":["1.1.0"]}', '{"version":[["1.1.0"]]}', 'null']) {
    writeFileSync(here.place.which, which);
    const said = await start(installed, ['status']);
    assert.deepEqual([said.code, said.out], [0, '1.0.0 status'], which);
    assert.match(said.err, /cannot read .*which\.json/, which);
    const alone = await start(here.place.start, ['status']);
    assert.deepEqual([alone.code, alone.out], [1, ''], which);
    assert.match(alone.err, /is not complete on this computer/, which);
  }
  rmSync(here.place.which);
  mkdirSync(here.place.which);
  assert.match((await start(installed)).err, /cannot read/);
});

/** A program that speaks as much as the trial asks. */
const speaks = (version: string): string => `process.stdin.resume().on('end', () => {
  console.log(JSON.stringify({ id: 1, result: { serverInfo: { version: '${version}' } } }));
  console.log(JSON.stringify({ id: 2, result: { tools: [{}] } }));
});`;

/** A new version on a computer that has 1.4.0. `breaks`: only from the folder with its number. */
function toTry(t: TestContext, breaks: boolean): string {
  const here = computer(t);
  here.check('1.4.0');
  writeFileSync(path.join(here.place.folder, '1.4.0/companion/cli.js'), speaks('1.4.0'));
  const folder = path.join(here.place.folder, 'new-000000000000');
  mkdirSync(path.join(folder, 'companion'), { recursive: true });
  writeFileSync(path.join(folder, 'package.json'), '{"type":"module","version":"1.5.0"}');
  copyFileSync(here.place.start, path.join(folder, 'companion/start.mjs'));
  const brick = breaks ? "if (import.meta.url.includes('/1.5.0/')) throw new Error('brick');\n" : '';
  writeFileSync(path.join(folder, 'companion/cli.js'), brick + speaks('1.5.0'));
  return folder;
}

test('the trial starts the new version also as the timer does', async (t) => {
  assert.equal(await startsWell(toTry(t, false), '1.5.0'), true);
  assert.equal(await startsWell(toTry(t, true), '1.5.0'), false);
});

test('a version that needs a newer Node.js waits, and without another one a sentence says so', async (t) => {
  const here = computer(t);
  const installed = here.install('1.0.0');
  here.check('2.0.0', '99.1.0');
  assert.equal((await start(installed)).out, '1.0.0');
  const { code, out, err } = await start(here.place.start, ['status']);
  assert.deepEqual([code, out], [1, '']);
  assert.match(err, /needs Node\.js 99\.1\.0 or newer, and this is \d+\.\d+\.\d+\. The newest is at https:/);
});

test('an assistant hears why nothing works, and gets an answer to every question', async (t) => {
  const here = computer(t);
  const installed = here.install('1.0.0', '99.0.0');
  const lines = [
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}',
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    'no json',
    'null',
    '{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
  ];
  const { code, out } = await start(installed, ['mcp'], {}, `${lines.join('\n')}\n`);
  assert.equal(code, 0);
  const [first, second, ...more] = out.split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(more, []);
  assert.deepEqual([first.id, first.result.protocolVersion], [1, '2025-11-25']);
  assert.match(first.result.instructions, /needs Node\.js 99\.0\.0 or newer/);
  assert.deepEqual([second.id, second.result], [2, undefined]);
  assert.match(second.error.message, /needs Node\.js 99\.0\.0/);
});

test('both files name the same folder on every system', () => {
  const code = readFileSync(START, 'utf8');
  const [, name] = /const NAME = '([^']+)'/.exec(code) ?? [];
  assert.equal(name, PRODUCT.slug);
  for (const [platform, home] of [
    ['linux', '/home/ada'],
    ['darwin', '/Users/ada'],
    ['win32', 'C:\\Users\\ada'],
  ] as const) {
    const { folder } = programPaths(platform, home);
    const parts = folder.slice(home.length + 1).split(/[\\/]/);
    const line = parts.map((part) => (part === name ? 'NAME' : `'${part}'`)).join(', ');
    assert.ok(code.includes(`path.join(home, ${line})`), line);
  }
});
