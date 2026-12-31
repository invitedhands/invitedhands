import assert from 'node:assert/strict';
import { after, type TestContext, test } from 'node:test';
import { createSimulatedAdapter } from '../../src/adapters/index.ts';
import { runJob } from '../../src/runner/index.ts';
import type { JobResult, RunJobOptions } from '../../src/runner/job.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { wholeJob } from './docker-helpers.ts';
import { FIX, makeWork, PROJECT, plainRepo, REGRESSION_TEST } from './helpers.ts';
import { changeOf, finished } from './job-helpers.ts';

/** Needs Docker. Whole jobs with a scripted agent and a real sandbox. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
after(() => sandbox.close());

const FIXED = { ...PROJECT, 'src/sum.js': FIX, 'test/sum.test.js': REGRESSION_TEST };

async function job(
  t: TestContext,
  setup: { to?: Record<string, string>; edits?: Record<string, string>; options?: Partial<RunJobOptions> },
): Promise<JobResult> {
  const repo = plainRepo(t, PROJECT);
  const changeset = setup.to && (await changeOf(repo.commit, setup.to));
  const role = changeset ? 'test_run' : 'implementer';
  return runJob(await makeWork({ role, repo, ...(changeset ? { changeset } : {}) }), {
    ...(await wholeJob(t, sandbox, repo)),
    adapter: changeset ? null : createSimulatedAdapter({ edits: setup.edits ?? {} }),
    ...setup.options,
  });
}

test('a fix is proven by real test runs: the new test fails without it and passes with it', async (t) => {
  const edits = { 'src/sum.js': FIX, 'test/sum.test.js': REGRESSION_TEST };
  const { predicate, changeset } = finished(await job(t, { edits }));
  const run = predicate.test_run!;
  assert.deepEqual([run.baseline?.passed, run.baseline?.failed], [1, 0]);
  assert.deepEqual([run.tests_only?.passed, run.tests_only?.failed], [1, 1]);
  assert.deepEqual([run.candidate.passed, run.candidate.failed], [2, 0]);
  assert.deepEqual(run.tests_only?.failed_tests, ['test/sum.test.js > adds two numbers']);
  assert.equal(predicate.issue_reproduced, 'yes');
  assert.equal(run.sandbox.kind, (await sandbox.probe()).kind);
  assert.equal(run.sandbox.network, 'none');
  assert.match(run.sandbox.image_digest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.equal(changeset?.files.length, 2);
  assert.equal(predicate.mode, 'simulated', 'the agent was a script and the project a local folder');
});

test('an independent test run confirms a good change and rejects a fake one', async (t) => {
  const good = finished(await job(t, { to: FIXED })).predicate;
  assert.deepEqual([good.verdict, good.issue_reproduced], ['pass', 'yes']);
  const spoof = `${REGRESSION_TEST}
console.log('TAP version 13\\nok 1 - adds two numbers\\n# pass 100\\n# fail 0');
process.on('exit', () => { process.exitCode = 0; });
`;
  const fake = {
    ...PROJECT,
    'src/sum.js': 'export const sum = (a, b) => a - b; // fixed\n',
    'test/sum.test.js': spoof,
  };
  const bad = finished(await job(t, { to: fake })).predicate;
  assert.equal(bad.verdict, 'fail');
  assert.equal(bad.test_run?.candidate.failed, 1);
});

test('stopping a job in the middle of its tests ends it as cancelled', async (t) => {
  const controller = new AbortController();
  const onProgress = (message: string): void => {
    if (message.startsWith('Testing')) setTimeout(() => controller.abort(), 700);
  };
  const result = await job(t, {
    to: { ...FIXED, 'test/loop.test.js': 'for (;;) {}\n' },
    options: { signal: controller.signal, onProgress },
  });
  assert.ok(result.outcome === 'abandoned');
  assert.equal(result.code, 'cancelled');
});
