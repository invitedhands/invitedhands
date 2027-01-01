import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createClaudeCodeAdapter, createSimulatedAdapter } from '../../src/adapters/index.ts';
import type { AgentAdapter, Sandbox, SandboxProbe } from '../../src/contracts.ts';
import { AFTERWARDS } from '../../src/runner/alone.ts';
import type { RunJobOptions } from '../../src/runner/job.ts';
import { isFull, whyNoRoom } from '../../src/runner/room.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { type FakeConfig, installFake, NOW, tempDir, testConfig } from './helpers.ts';
import { abandoned, EDITS, finished, type Outcome, run, runReview, type Setup } from './job-helpers.ts';

/** Work while nobody is at the computer: what may start then, and how it ends without anybody to ask. */

const allowed = testConfig({
  consent: { ...testConfig().consent, unattended: NOW },
  schedule: { enabled: true },
});
const scripted = createSimulatedAdapter({ edits: EDITS });
const capable: AgentAdapter = {
  ...scripted,
  support: { ...scripted.support, unattended: 'untested_live', unattended_logins: ['unknown'] },
};
const alone = (t: TestContext, options: Partial<RunJobOptions> = {}, setup: Setup = {}): Promise<Outcome> =>
  run(t, { adapter: capable, ...setup, options: { attended: false, config: allowed, ...options } });

function sandboxWith(probe: Partial<SandboxProbe>): { sandbox: Sandbox; runs: () => number } {
  const base = createSimulatedSandbox();
  let runs = 0;
  return {
    sandbox: {
      probe: async () => ({ ...(await base.probe()), ...probe }),
      run: (...input) => {
        runs++;
        return base.run(...input);
      },
    },
    runs: () => runs,
  };
}

test('without a person, work needs the word of that person and an assistant that can do it', async (t) => {
  const { consent, schedule } = allowed;
  for (const config of [testConfig(), testConfig({ consent }), testConfig({ schedule })]) {
    const { code, reason, assistant_started } = abandoned((await alone(t, { config })).result);
    assert.deepEqual([code, assistant_started], ['not_allowed', false]);
    assert.match(reason, /not turned it on/);
  }
  const { code, reason } = abandoned((await alone(t, {}, { adapter: scripted })).result);
  assert.equal(code, 'not_allowed');
  assert.match(reason, /prepared answer/, 'the adapter says itself why not');
  const { unattended_logins: _, ...support } = capable.support;
  const silent = await alone(t, {}, { adapter: { ...capable, support } });
  assert.equal(abandoned(silent.result).code, 'not_allowed', 'it names no login that may work alone');
});

test('a review and a change need no container without a person, but tests need a kernel of their own', async (t) => {
  for (const strength of ['none', 'container', 'rootless_container'] as const) {
    const { sandbox, runs } = sandboxWith({ strength });
    const written = await alone(t, { sandbox });
    const { predicate } = finished(written.result);
    assert.deepEqual([predicate.test_run, runs()], [null, 0], strength);
    assert.match(predicate.summary, /The author ran no tests\./);
    assert.match(written.progress.join('\n'), /Without you, tests need gVisor/);

    const options = { attended: false, config: allowed, sandbox };
    finished((await runReview(t, { role: 'security', adapter: capable, options })).result);
    const refused = abandoned((await runReview(t, { role: 'test_run', adapter: null, options })).result);
    assert.equal(refused.code, 'sandbox_unavailable');
    assert.match(refused.reason, /shares its kernel with this computer/);
    assert.equal(runs(), 0, strength);
  }
  for (const strength of ['microvm', 'user_space_kernel'] as const) {
    const { sandbox, runs } = sandboxWith({ strength });
    assert.notEqual(finished((await alone(t, { sandbox })).result).predicate.test_run, null);
    assert.ok(runs() > 0, strength);
  }
});

test('an image that the project chose is never started without a person', async (t) => {
  const policy = {
    quality: { test_profile: 'custom' },
    test_plan: { image: `docker.io/library/node@sha256:${'a'.repeat(64)}`, tests: ['npm test'] },
  };
  const { sandbox, runs } = sandboxWith({ strength: 'microvm', profiles: ['custom'] });
  const { result, progress } = await alone(t, { sandbox }, { policy });
  assert.deepEqual([finished(result).predicate.test_run, runs()], [null, 0]);
  assert.match(progress.join('\n'), /brings its own image for tests/);
});

const withPlan = (with_plan: boolean | null | undefined) => ({
  ...allowed,
  consent: { ...allowed.consent, with_plan },
});

test('Claude Code works without a person with a known login, and with a key only up to an amount', async (t) => {
  const start = (login: FakeConfig['login'], config = allowed): Promise<Outcome> =>
    runReview(t, {
      ...{ role: 'correctness', fake: login ? { login } : {} },
      options: { attended: false, config },
    });
  const noAmount = {
    ...withPlan(false),
    budget: { ...allowed.budget, max_estimated_usd_per_job: null },
  };
  const [plan, unknown, key, unlimited, nullPlan, nullKey, legacyPlan] = await Promise.all([
    start('claude.ai', withPlan(true)),
    start('something_new', withPlan(true)),
    start('api_key', withPlan(false)),
    start('api_key', noAmount),
    start('claude.ai', withPlan(null)),
    start('api_key', withPlan(null)),
    start('claude.ai', allowed),
  ]);
  for (const { result, fake } of [unknown!, unlimited!, nullPlan!, nullKey!, legacyPlan!]) {
    assert.deepEqual([abandoned(result).code, abandoned(result).assistant_started], ['not_allowed', false]);
    assert.ok(!fake!.calls().some(({ args }) => args.includes('--print')), 'it never got a job');
  }
  assert.match(abandoned(unknown!.result).reason, /do not say clearly/);
  assert.match(abandoned(unlimited!.result).reason, /needs an amount/);
  for (const item of [nullPlan!, nullKey!, legacyPlan!])
    assert.match(abandoned(item.result).reason, /does not say whether jobs use your plan or an API key/);
  finished(plan!.result);
  finished(key!.result);
  const { args } = key!.fake!.calls().find((call) => call.args.includes('--print'))!;
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '2');
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none');
});

test('without a person, a warning about the allowance ends the job, whatever the person chose for themselves', async (t) => {
  const events = [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } }];
  const work = async (attended: boolean): Promise<Outcome> => {
    // Without a person the assistant must be ended. Windows takes a moment for that, in which a quick one could still
    // hand in an answer, and that would count. So that one hands in nothing.
    const fake: FakeConfig = attended ? { events } : { events, behaviour: 'hang' };
    const { executable } = installFake(tempDir(t), 'claude', fake);
    const adapter = createClaudeCodeAdapter({ test_executable: executable, ignore_allowance_warning: true });
    return runReview(t, { role: 'correctness', adapter, options: { attended, config: withPlan(true) } });
  };
  const [here, away] = await Promise.all([work(true), work(false)]);
  finished(here!.result);
  const { code } = abandoned(away!.result);
  assert.deepEqual([code, AFTERWARDS[code]], ['quota_exhausted', 'wait']);
});

/** A real error of the system where there is a way to get one without filling a disk. */
const fullDisk = async (): Promise<never> => {
  if (platform() === 'linux') await writeFile('/dev/full', 'x');
  throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
};

test('what a person would have to solve ends the job quietly, with a reason, and after one attempt', async (t) => {
  const config = { ...withPlan(false), budget: { ...allowed.budget, max_turns_per_job: 5 } };
  const options = { attended: false, config };
  const withFake = (fake: FakeConfig): Promise<Outcome> =>
    runReview(t, { role: 'correctness', fake: { login: 'api_key', ...fake }, options });
  let starts = 0;
  const filling: AgentAdapter = {
    ...capable,
    start: () => {
      starts++;
      return { result: fullDisk(), cancel: async () => undefined };
    },
  };
  const cases: [string, Promise<Outcome>, string, RegExp, string][] = [
    ['signed out', withFake({ behaviour: 'signed_out_status' }), 'signed_out', /is not signed in/, 'ask'],
    [
      'login gone during the job',
      withFake({ behaviour: 'signed_out' }),
      'signed_out',
      /not signed in/,
      'ask',
    ],
    ['allowance used up', withFake({ behaviour: 'quota' }), 'quota_exhausted', /plan allowance/, 'wait'],
    [
      'own limit',
      withFake({ result: { subtype: 'error_max_budget_usd', is_error: true } }),
      ...(['agent_limit_reached', /limit you set for one job/, 'go_on'] as const),
    ],
    [
      'disk full',
      runReview(t, { role: 'correctness', adapter: filling, options }),
      ...(['disk_full', /disk of this computer is full/, 'ask'] as const),
    ],
  ];
  for (const [name, outcome, code, reason, afterwards] of cases) {
    const { result, fake } = await outcome;
    const ended = abandoned(result);
    assert.equal(ended.code, code, `${name}: ${ended.reason}`);
    assert.match(ended.reason, reason, name);
    assert.equal(AFTERWARDS[ended.code], afterwards, name);
    const jobs = fake ? fake.calls().filter(({ args }) => args.includes('--print')).length : starts;
    assert.equal(jobs, name === 'signed out' ? 0 : 1, `${name}: no second attempt`);
  }
});

test('a job does not start on a disk that is nearly full, and a full one is recognised in every form', async (t) => {
  assert.equal(await whyNoRoom(1), null);
  assert.match((await whyNoRoom(Number.MAX_SAFE_INTEGER))!, /^Only \d+ MB are free/);
  await assert.rejects(fullDisk, (error) => isFull(error));
  assert.ok(isFull(new Error('fatal: write error: No space left on device')));
  assert.ok(!isFull(new Error('something else')));
  const words = { edits: {}, implementation: { give_up_reason: 'No space left on device.' } };
  const { code } = abandoned((await run(t, { script: words })).result);
  assert.equal(code, 'gave_up', 'words of an assistant do not decide this');
});

test('a job whose log cannot be written ends before anything starts', async (t) => {
  const file = join(tempDir(t), 'file');
  await writeFile(file, 'x');
  const { result } = await run(t, { options: { log_dir: join(file, 'logs') } });
  const { code, assistant_started, local_log_path } = abandoned(result);
  assert.deepEqual([code, assistant_started, local_log_path], ['internal_error', false, null]);
});
