import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * These files of tests failed on the first real Windows computer, and nobody had seen it on Linux. Here they run once
 * more with `tools/like-windows.mjs`. Passing is no proof for Windows, but failing is one against it.
 */
const FAILED_THERE = [
  'packages/action/test/action.test.ts',
  'packages/companion/test/draft/behind.test.ts',
  'packages/companion/test/draft/literal.test.ts',
  'packages/companion/test/runner/workspace.test.ts',
];

test('what failed on a real Windows computer passes with files that behave as they do there', {
  skip: process.platform !== 'linux' && 'the stand-in needs Linux',
}, () => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      ...['--import', new URL('../tools/like-windows.mjs', import.meta.url).href],
      ...['--test', '--test-isolation=none', '--test-reporter=dot', ...FAILED_THERE],
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      encoding: 'utf8',
    },
  );
  assert.equal(status, 0, `${stdout}\n${stderr}`);
});

test('the stand-in for Windows refuses what the real computer refused', {
  skip: process.platform !== 'linux' && 'the stand-in needs Linux',
}, () => {
  const program = `
    import fs from 'node:fs';
    import { spawnSync } from 'node:child_process';
    import { join } from 'node:path';
    import { DatabaseSync } from 'node:sqlite';
    const folder = fs.mkdtempSync(join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'like-windows-'));
    const code = (action) => { try { return action() ?? 'fine'; } catch (error) { return error.code ?? error.message; } };
    fs.mkdirSync(join(folder, 'a'));
    fs.writeFileSync(join(folder, 'a', 'Makefile'), 'x');
    const lock = new DatabaseSync(join(folder, 'a.lock'));
    const said = [
      fs.existsSync(join(folder, 'A', 'makefile')),
      fs.realpathSync.native(join(folder, 'a', 'makefile')).endsWith('/a/Makefile'),
      code(() => fs.openSync(join(folder, 'a', 'Makefile'), fs.constants.O_WRONLY | fs.constants.O_TRUNC)),
      fs.readdirSync(folder, { recursive: true }).includes('a\\\\Makefile'),
      code(() => fs.rmSync(folder, { recursive: true })),
      code(() => spawnSync(process.execPath, ['--import', '/a.mjs'])),
    ];
    lock.close();
    said.push(code(() => fs.rmSync(folder, { recursive: true })));
    console.log(JSON.stringify(said));`;
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [
      ...['--import', new URL('../tools/like-windows.mjs', import.meta.url).href],
      ...['--input-type=module', '--eval', program],
    ],
    { encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(stdout || JSON.stringify(stderr)), [
    ...[true, true, 'EINVAL', true, 'EBUSY'],
    'as on Windows: --import needs the address of a file and not its path',
    'fine',
  ]);
});
