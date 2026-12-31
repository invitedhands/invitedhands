import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { runJob } from '../../src/runner/index.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { wholeJob } from './docker-helpers.ts';
import { makeWork, plainRepo } from './helpers.ts';
import { askGate, changeOf, finished, provesFix } from './job-helpers.ts';

/** Needs Docker. A whole pytest job whose numbers go to the real release gate. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
after(() => sandbox.close());

test('the first test of a project can prove a fix, and the release gate accepts the numbers', async (t) => {
  const before = { 'src/calc.py': 'def double(a):\n    return a * a\n' };
  const after_ = {
    'src/calc.py': 'def double(a):\n    return a + a\n',
    'tests/test_calc.py': 'from calc import double\n\ndef test_doubles():\n    assert double(3) == 6\n',
  };
  const repo = plainRepo(t, before);
  const changeset = await changeOf(repo.commit, after_, before);
  const policy = { quality: { test_profile: 'python-pytest' } };
  const work = await makeWork({ role: 'test_run', repo, changeset, policy });
  const result = await runJob(work, await wholeJob(t, sandbox, repo));
  const { predicate } = finished(result);
  assert.equal(predicate.verdict, 'pass', predicate.summary);
  assert.deepEqual(predicate.test_run?.tests_only?.failed_tests, ['tests/test_calc.py::test_doubles']);
  assert.equal(predicate.test_run?.sandbox.network, 'none');
  const gate = askGate(work, changeset, [predicate]);
  provesFix(gate);
});
