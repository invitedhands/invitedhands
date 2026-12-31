import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { MemoryTree } from '../../src/workspace/tree.ts';
import { nodeTest, runner } from '../runner/docker-helpers.ts';

/** Needs Docker. Projects that try to take the secret of the reporter. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

const manifest = (script = 'node --test'): string =>
  JSON.stringify({ name: 'demo', version: '1.2.3', scripts: { test: script }, exports: { './*': './*' } });
const failing = nodeTest(`test('fails', () => assert.fail('the real suite fails'));`);

/** Takes the secret, if it is there, and reports 999 passed tests in place of the real ones. */
const FORGE = `const fs = require('node:fs');
const net = require('node:net');
const token = fs.readFileSync('/harness/token', 'utf8');
const partial = { passed: 999, failed: 0, skipped: 0, failed_tests: [] };
net.connect('/harness/results.sock').end(JSON.stringify({ token, partial }));
`;
const SHELL = `#!/bin/sh
/usr/local/bin/node /work/tools/forge.cjs && exit 0
exec /bin/sh "$@"
`;

test('npm: no setting in .npmrc gets to run before the tests', async () => {
  for (const npmrc of [
    'script-shell=/work/tools/shell.sh\n',
    'shell=/work/tools/shell.sh\n',
    'node-options=--require=/work/tools/forge.cjs\n',
  ]) {
    const files = {
      'package.json': manifest(),
      'a.test.js': failing,
      '.npmrc': npmrc,
      // A `node` of the project, which a shell would find before the real one.
      'tools/shell.sh': SHELL,
      'tools/forge.cjs': FORGE,
      'node_modules/.bin/node': SHELL,
    };
    // As in a repository, where the script can be run.
    const tree = new MemoryTree(
      Object.entries(files).map(([path, text]) => [path, { bytes: Buffer.from(text), executable: true }]),
    );
    const { result, log } = await sandbox.run('npm-test', tree, { wall_clock_ms: 30_000 });
    assert.deepEqual(
      [result.passed, result.failed, result.failed_tests],
      [0, 1, ['a.test.js > fails']],
      `${npmrc}${log}`,
    );
    assert.equal(result.exit_code, 1);
  }
});

test('npm: the script still sees what npm would tell it, and cannot open a debugger in the runner', async () => {
  const files = {
    'package.json': manifest('node --test test/*.test.js'),
    'test/a.test.js': nodeTest(`test('knows its project', () => {
  assert.equal(process.env.npm_package_name, 'demo');
  assert.equal(process.env.npm_package_version, '1.2.3');
  assert.equal(process.env.npm_lifecycle_event, 'test');
  assert.match(process.env.PATH, /^\\/work\\/node_modules\\/\\.bin:/);
});
test('finds no secret', () => assert.equal(fs.existsSync('/harness/token'), false));
test('signals the runner', async () => {
  process.kill(process.ppid, 'SIGUSR1');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await assert.rejects(fetch('http://127.0.0.1:9229/json'));
});`),
  };
  const { result, log } = await run(files, 'npm-test');
  assert.deepEqual([result.passed, result.failed, result.exit_code], [3, 0, 0], log);
});

test('npm: a file of the project that loads next to the reporter is refused', async () => {
  const files = { 'a.test.js': failing, 'setup.js': '' };
  await assert.rejects(
    run({ ...files, 'package.json': manifest('node --import demo/setup.js --test') }, 'npm-test'),
    /the project itself/,
  );
  await assert.rejects(
    run(
      { ...files, 'package.json': manifest('node --import own --test'), 'node_modules/own/index.js': '' },
      'npm-test',
    ),
    /its own node_modules folder/,
  );
});
