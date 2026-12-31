import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { nodeTest, runner } from './docker-helpers.ts';

/** Needs Docker and the npm registry. A project with dependencies. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('npm: dependencies are fetched without scripts, then the tests run offline', async () => {
  const integrity =
    'sha512-XI5MPzVNApjAyhQzphX8BkmKsKUxD4LdyK24iZeQGinBN9yTQT3bFlCBy/aVx2HrNcqQGsdot8ghrjyrvMCoEA==';
  const manifest = {
    name: 'demo',
    version: '1.0.0',
    type: 'module',
    scripts: { test: 'node --test' },
    dependencies: { 'left-pad': '1.3.0' },
  };
  const lock = {
    name: 'demo',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'demo', version: '1.0.0', dependencies: { 'left-pad': '1.3.0' } },
      'node_modules/left-pad': {
        version: '1.3.0',
        resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz',
        integrity,
      },
    },
  };
  const files = {
    'package.json': JSON.stringify(manifest),
    'package-lock.json': JSON.stringify(lock),
    'a.test.js': nodeTest(`import pad from 'left-pad';
console.log('# pass 100');
test('uses the dependency', () => assert.equal(pad('7', 3, '0'), '007'));
test('is offline', async () => assert.rejects(dns.lookup('registry.npmjs.org')));
test('cannot find the reporter secret', () => assert.equal(fs.existsSync('/harness/token'), false));
test('cannot forge a report', async () => {
  const answer = JSON.stringify({ token: 'guess', partial: { passed: 100, failed: 0, skipped: 0, failed_tests: [] } });
  await new Promise((resolve) => net.connect('/harness/results.sock').on('close', resolve).end(answer));
});
test('fails', () => assert.fail());`),
  };
  const good = await run(files, 'npm-test');
  assert.deepEqual(
    [good.result.passed, good.result.failed, good.result.failed_tests],
    [4, 1, ['a.test.js > fails']],
    good.log,
  );
  assert.notEqual(good.result.exit_code, 0);
  assert.equal(good.network, 'none', 'the tests above checked that');
  assert.match(good.tool_versions.packages ?? '', /registry\.npmjs\.org before the tests/);
  lock.packages['node_modules/left-pad'].integrity = `sha512-${'A'.repeat(86)}==`;
  await assert.rejects(
    run({ ...files, 'package-lock.json': JSON.stringify(lock) }, 'npm-test'),
    /could not be downloaded/,
  );
  await assert.rejects(
    run(
      { ...files, 'package.json': JSON.stringify({ ...manifest, scripts: { test: 'mocha' } }) },
      'npm-test',
    ),
    /exact results/,
  );
});
