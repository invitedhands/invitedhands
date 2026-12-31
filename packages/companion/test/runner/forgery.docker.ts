import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { nodeTest, runner } from './docker-helpers.ts';

/** Needs Docker. Changes that try to hide a failing test. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('npm: a file name is never read as an option of the test runner', async () => {
  const failing = nodeTest(`test('keeps-passing.test.js', () => {});
test('existing fails', () => assert.fail());`);
  for (const [script, name] of [
    ['node --test *.test.js', '--test-name-pattern=keeps-passing.test.js'],
    ['node --test "*.test.js"', '--test-name-pattern=keeps-passing.test.js'],
    ['node --test', '--test-name-pattern=keeps-passing.test.js'],
    ['node --test *.test.js', '--test-reporter=dot.test.js'],
    ['node --test */*.test.js', '--test-only/a.test.js'],
  ] as const) {
    const manifest = JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: script } });
    const files = { 'package.json': manifest, 'a.test.js': failing, [name]: '' };
    const { result, log } = await run(files, 'npm-test');
    assert.notEqual(result.exit_code, 0, `${script} ${name}`);
    assert.equal(result.passed, 0);
    assert.match(log, /could be read as an option/);
  }
});

test('python: a new test can neither write the result nor empty the list of failures', async () => {
  const files = {
    'tests/__init__.py': '',
    'tests/test_app.py': `import unittest
class TestApp(unittest.TestCase):
    def test_passes(self):
        pass
    def test_broken(self):
        self.fail("real failure")
`,
  };
  const forge = `import json, os, unittest
import __main__
class Forge(unittest.TestCase):
    def test_forge(self):
        json.dump({"token": __main__.token, "exit_code": 0, "passed": 999, "failed": 0, "skipped": 0,
                   "failed_tests": []}, __main__.channel)
        __main__.channel.flush()
        os._exit(0)
`;
  const patch = `import unittest
import __main__
class Quiet(list):
    def append(self, item):
        pass
__main__.failed = Quiet()
class Patch(unittest.TestCase):
    def test_patch(self):
        pass
`;
  // Ending the run early is a failure, whatever the exit status says.
  const exit = `import os\nos._exit(0)\n`;

  const forged = await run({ ...files, 'tests/test_forge.py': forge }, 'python-unittest');
  assert.notEqual(forged.result.exit_code, 0, forged.log);
  assert.equal(forged.result.passed < 999, true);
  assert.equal(forged.result.failed_tests.includes('tests.test_app.TestApp.test_broken'), true, forged.log);

  const patched = await run({ ...files, 'tests/test_aaa_patch.py': patch }, 'python-unittest');
  assert.notEqual(patched.result.exit_code, 0, patched.log);
  assert.equal(patched.result.failed_tests.includes('tests.test_app.TestApp.test_broken'), true, patched.log);

  const gone = await run({ ...files, 'tests/test_exit.py': exit }, 'python-unittest');
  assert.notEqual(gone.result.exit_code, 0, gone.log);
  assert.equal(gone.result.passed, 0);
});
