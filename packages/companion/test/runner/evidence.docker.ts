import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { TestProfile, TestRun } from '@invitedhands/protocol';
import { judgeSuites } from '../../src/runner/judge.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { NO_REPORT } from '../../src/sandbox/result.ts';
import { containersOf, docker, type Files, nodeTest, runner } from './docker-helpers.ts';

/** Needs Docker. Runs without tests, and runs that die. */

const sandbox = new ContainerSandbox();
const run = runner(sandbox);
after(() => sandbox.close());

test('a project without tests is an empty run, not a failed one', async () => {
  const python = { 'src/calc.py': 'def double(a):\n    return a + a\n' };
  const node = {
    'package.json':
      '{ "name": "demo", "version": "1.0.0", "type": "module", "scripts": { "test": "node --test" } }\n',
    'src/sum.js': 'export const sum = (a, b) => a + b;\n',
  };
  const cases: [TestProfile, Files][] = [
    ['python-pytest', python],
    ['python-unittest', python],
    ['node-test', node],
    ['npm-test', node],
  ];
  const results = await Promise.all(
    cases.map(async ([profile, files]) => ({ profile, ...(await run(files, profile)) })),
  );
  for (const { profile, result, log } of results) {
    const { exit_code, passed, failed, skipped } = result;
    assert.deepEqual([exit_code, passed, failed, skipped], [0, 0, 0, 0], `${profile}: ${log}`);
  }
});

test('pytest: the tests are offline, and a module that skips itself is counted', async () => {
  const { result, log } = await run(
    {
      'test_offline.py': `import socket
import pytest

def test_no_connection():
    for host in ["1.1.1.1", "pypi.org"]:
        with pytest.raises(OSError):
            socket.create_connection((host, 443), timeout=2)
`,
      'test_optional.py': 'import pytest\npytest.importorskip("not_installed")\n\ndef test_x():\n    pass\n',
    },
    'python-pytest',
  );
  assert.deepEqual([result.exit_code, result.passed, result.failed, result.skipped], [0, 1, 0, 1], log);
});

test('a run whose harness or test runner dies never looks like evidence', async () => {
  const started = Date.now();
  const loop = { 'a.test.js': nodeTest(`test('loop', () => { for (;;) {} });`) };
  const killed = run(loop, 'node-test', 47_001);
  while (containersOf(sandbox).length === 0 && Date.now() - started < 10_000)
    await new Promise((resolve) => setTimeout(resolve, 100));
  const [name] = containersOf(sandbox);
  // A container can be listed a moment before it runs.
  for (let attempt = 0; ; attempt++) {
    try {
      docker('kill', name!);
      break;
    } catch (error) {
      if (attempt === 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const dead = await killed;
  assert.deepEqual([dead.result.exit_code, dead.result.timed_out, dead.result.failed], [NO_REPORT, false, 0]);
  assert.match(dead.log, /ended without a valid report/);

  const inside = await run({ 'test_a.py': 'import os\nos._exit(0)\n' }, 'python-unittest');
  assert.notEqual(inside.result.exit_code, 0);
  assert.deepEqual(inside.result.failed_tests, []);

  const fine = { ...dead.result, exit_code: 0, passed: 2 };
  const verdict = (baseline: typeof fine, candidate: typeof fine): string =>
    judgeSuites('tests', { profile: 'node-test', baseline, tests_only: null, candidate } as TestRun).verdict;
  assert.equal(verdict(fine, fine), 'pass');
  assert.equal(verdict(dead.result, fine), 'inconclusive');
  assert.equal(verdict(fine, dead.result), 'inconclusive');
  assert.equal(verdict(fine, inside.result), 'fail', 'the same tests ran to the end before the change');
});
