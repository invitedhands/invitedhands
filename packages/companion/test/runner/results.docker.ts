import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { nodeTest, runner } from './docker-helpers.ts';

/** Needs Docker. Results of real test runs, name by name. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('node: counts, names and skips are exact, including nested and broken files', async () => {
  const { result, network, image_digest } = await run({
    'test/a.test.js': nodeTest(`import { describe, it } from 'node:test';
test('same name', () => {}); test('same name', () => { throw new Error('x'); });
describe('group', () => { it('inner', () => {}); it('bad', () => { throw new Error('x'); }); it.skip('later', () => {}); it.todo('some day'); });
test('parent', async (t) => { await t.test('child', () => {}); });`),
    'test/broken.test.js': 'import "./missing.js";\n',
    'test/helper.js': 'export {};\n',
  });
  assert.deepEqual(result.failed_tests, [
    'test/a.test.js > group > bad',
    'test/a.test.js > same name',
    'test/broken.test.js',
  ]);
  // As \`node --test\` counts: a file in test/ without tests is one passing test.
  assert.deepEqual([result.passed, result.failed, result.skipped], [5, 3, 2]);
  assert.equal(network, 'none');
  assert.match(image_digest ?? '', /^sha256:[0-9a-f]{64}$/);
});

test('python: unittest and pytest give exact names, and printed summaries are ignored', async () => {
  const files = {
    'src/calc.py': 'def add(a, b):\n    return a + b\n',
    'tests/test_calc.py': `import os, sys, unittest
from calc import add
print("Ran 99 tests\\n\\nOK")
print('{"token": "x", "passed": 99}')
os.write(1, b"OK\\n")
class CalcTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(1, 2), 3)
    def test_wrong(self):
        self.assertEqual(add(1, 2), 4)
    @unittest.skip("later")
    def test_later(self):
        pass
    @unittest.expectedFailure
    def test_known(self):
        self.fail()
`,
    'tests/test_broken.py': 'import missing_module\n',
  };
  const [unit, pytest] = await Promise.all([run(files, 'python-unittest'), run(files, 'python-pytest')]);
  assert.deepEqual(unit.result.failed_tests, [
    'test_calc.CalcTest.test_wrong',
    'unittest.loader._FailedTest.test_broken',
  ]);
  assert.deepEqual([unit.result.passed, unit.result.failed, unit.result.skipped], [1, 2, 2], unit.log);
  assert.deepEqual(pytest.result.failed_tests, [
    'tests/test_broken.py (collection)',
    'tests/test_calc.py::CalcTest::test_wrong',
  ]);
  assert.deepEqual(
    [pytest.result.passed, pytest.result.failed, pytest.result.skipped],
    [1, 2, 2],
    pytest.log,
  );
  assert.deepEqual([unit.network, pytest.network], ['none', 'none']);
  assert.equal(unit.tool_versions.packages, undefined);
  assert.match(pytest.tool_versions.packages ?? '', /pypi\.org before the tests/);
});
