import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Predicate, Role, TestProfile, Work } from '@invitedhands/protocol';
import type { SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob, Sandbox, SuiteOptions } from '../../src/contracts.ts';
import { MINUTE } from '../../src/runner/job.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { NOW, PROJECT, testConfig } from './helpers.ts';
import {
  abandoned,
  askGate,
  block,
  checkOf,
  EDITS,
  FIXED,
  finished,
  passingOnChange,
  provesFix,
  run,
  runReview,
  type Setup,
  STANDARDS,
} from './job-helpers.ts';

/** Maintainers bring their own standards: commands and instructions. `checklist.test.ts` has the rest. */

const IMAGE = `docker.io/library/golang:1@sha256:${'a'.repeat(64)}`;
const CUSTOM = {
  quality: { test_profile: 'custom' },
  test_plan: {
    image: IMAGE,
    prepare: ['go mod download'],
    tests: ['go test ./...'],
    checks: ['go vet ./...', './lint.sh'],
    timeout_minutes: 3,
  },
};
const CHECKS = { quality: { test_profile: 'node-test' }, test_plan: { checks: ['npx tsc', 'npx eslint .'] } };
/** The simulated sandbox, and what it was asked to do. */
function watched(): { sandbox: Sandbox; asked: { profile: TestProfile; options: SuiteOptions }[] } {
  const inner = createSimulatedSandbox();
  const asked: { profile: TestProfile; options: SuiteOptions }[] = [];
  const sandbox: Sandbox = {
    probe: () => inner.probe(),
    run: (profile, tree, options, signal) => {
      asked.push({ profile, options });
      return inner.run(profile, tree, options, signal);
    },
  };
  return { sandbox, asked };
}

async function testRunOf(
  t: TestContext,
  setup: Parameters<typeof runReview>[1],
): Promise<{ predicate: Predicate; work: Work }> {
  let work: Work | null = null;
  const change = (given: Work): void => {
    work = given;
  };
  const { result } = await runReview(t, { role: 'test_run', adapter: null, change, ...setup });
  return { predicate: finished(result).predicate, work: work! };
}

test('the commands of the maintainer run on every version, and the release gate accepts what comes back', async (t) => {
  const { sandbox, asked } = watched();
  const { predicate, work } = await testRunOf(t, { policy: CUSTOM, options: { sandbox } });
  assert.equal(predicate.verdict, 'pass', predicate.summary);
  assert.equal(asked.length, 3);
  for (const { profile, options } of asked) {
    assert.equal(profile, 'custom');
    assert.equal(options.plan?.image, IMAGE);
    assert.deepEqual(options.plan?.prepare, ['go mod download']);
    assert.equal(options.plan?.command_ms, 3 * 60_000);
  }
  assert.deepEqual(predicate.test_run?.commands, [
    { kind: 'test', run: 'go test ./...', baseline: 'pass', tests_only: 'fail', candidate: 'pass' },
    { kind: 'check', run: 'go vet ./...', baseline: 'pass', tests_only: 'pass', candidate: 'pass' },
    { kind: 'check', run: './lint.sh', baseline: 'pass', tests_only: 'pass', candidate: 'pass' },
  ]);
  assert.deepEqual(
    [predicate.test_run?.candidate.passed, predicate.test_run?.tests_only?.failed_tests],
    [3, ['go test ./...']],
  );
  assert.match(predicate.summary, /3 of the project's 3 commands succeed/);
  const gate = askGate(work, work.candidate!.changeset, [predicate]);
  provesFix(gate);
});

test('checks next to a built-in profile are reported and can stop a change', async (t) => {
  const good = await testRunOf(t, { policy: CHECKS });
  assert.equal(good.predicate.verdict, 'pass');
  assert.deepEqual(
    good.predicate.test_run?.commands?.map(({ kind, run: text }) => [kind, text]),
    [
      ['check', 'npx tsc'],
      ['check', 'npx eslint .'],
    ],
  );
  assert.match(good.predicate.summary, /2 tests pass.*2 of 2 checks succeed/);
  const say = (what: string) => ({ ...FIXED, 'src/note.js': `// simulate: check ${what} npx tsc\n` });
  for (const [what, words] of [
    ['fails', /"npx tsc" passed before the change and fails with it/],
    ['hangs', /"npx tsc" passed before the change and does not finish in time/],
  ] as const) {
    const { predicate, work } = await testRunOf(t, { policy: CHECKS, to: say(what) });
    assert.equal(predicate.verdict, 'fail', what);
    assert.match(predicate.findings[0]!.summary, words);
    assert.equal(checkOf(askGate(work, work.candidate!.changeset, [predicate]), 'no_objection'), 'fail');
  }
});

test('a check that failed before the change is held against nobody', async (t) => {
  const broken = { 'src/note.js': '// simulate: check fails npx tsc\n' };
  const { predicate } = await testRunOf(t, {
    policy: CHECKS,
    files: { ...PROJECT, ...broken },
    to: { ...FIXED, ...broken },
  });
  assert.equal(predicate.verdict, 'pass');
  assert.deepEqual(predicate.test_run?.commands?.[0], {
    kind: 'check',
    run: 'npx tsc',
    baseline: 'fail',
    tests_only: 'fail',
    candidate: 'fail',
  });
  // It failed before and hangs now, so nobody knows whether the change made it worse.
  const { predicate: stuck } = await testRunOf(t, {
    policy: CHECKS,
    files: { ...PROJECT, ...broken },
    to: { ...FIXED, 'src/note.js': '// simulate: check hangs npx tsc\n' },
  });
  assert.deepEqual([stuck.verdict, stuck.findings, stuck.test_run], ['inconclusive', [], null]);
});

test('nobody is blamed for a command that did not finish before the change and fails with it', async (t) => {
  const { predicate, work } = await testRunOf(t, {
    policy: CHECKS,
    files: { ...PROJECT, 'src/note.js': '// simulate: check hangs npx tsc\n' },
    to: { ...FIXED, 'src/note.js': '// simulate: check fails npx tsc\n' },
  });
  assert.deepEqual([predicate.verdict, predicate.findings, predicate.test_run], ['inconclusive', [], null]);
  assert.match(predicate.summary, /"npx tsc" fails with the change and did not finish before it/);
  const gate = askGate(work, work.candidate!.changeset, [predicate]);
  assert.equal(checkOf(gate, 'no_objection'), 'pass');
});

test('the time limit of the maintainer also holds next to a built-in profile without commands', async (t) => {
  const { sandbox, asked } = watched();
  const minutes = async (policy: Record<string, unknown>): Promise<(number | undefined)[]> => {
    asked.length = 0;
    await testRunOf(t, { policy, options: { sandbox } });
    return [...new Set(asked.map(({ options }) => options.plan && options.plan.command_ms / 60_000))];
  };
  const quality = { test_profile: 'node-test' };
  assert.deepEqual(await minutes({ quality, test_plan: { timeout_minutes: 4 } }), [4]);
  assert.deepEqual(await minutes(CHECKS), [10]);
  assert.deepEqual(await minutes({ quality }), [undefined]);
});

test('a change to a file that a command of the project runs is refused before any of it runs', async (t) => {
  const { probe, run: inner } = createSimulatedSandbox();
  const ran: string[] = [];
  const sandbox: Sandbox = {
    probe,
    run: async (profile, project, options, signal) => {
      ran.push(String(await project.read('lint.sh')));
      return inner(profile, project, options, signal);
    },
  };
  const files = { ...PROJECT, 'lint.sh': 'exit 1\n' };
  const { result } = await run(t, {
    policy: CUSTOM,
    files,
    adapter: await passingOnChange({ ...EDITS, 'lint.sh': 'exit 0\n' }, files),
    options: { sandbox },
  });
  assert.equal(abandoned(result).code, 'checks_failed');
  assert.match(abandoned(result).reason, /lint\.sh/);
  assert.deepEqual(ran, ['exit 1\n'], 'only the unchanged project, before the assistant started');
});

test('an implementer checks its own work with the commands of the project', async (t) => {
  const good = await run(t, { policy: CUSTOM });
  assert.equal(finished(good.result).predicate.test_run?.commands?.length, 3);
  const edits = { ...EDITS, 'src/note.js': '// simulate: check fails ./lint.sh\n' };
  const { result } = await run(t, { policy: CUSTOM, script: { edits } });
  assert.equal(abandoned(result).code, 'self_check_failed');
  assert.match(abandoned(result).reason, /"\.\/lint\.sh" passed before the change and fails with it/);
});

test('tests that this computer cannot run safely are given back before they start, and never run another way', async (t) => {
  const inner = createSimulatedSandbox();
  let runs = 0;
  const sandbox: Sandbox = {
    probe: async () => ({
      ...(await inner.probe()),
      profiles: ['docs-only', 'node-test'],
      notes: ['The network for packages could not be measured.', 'Own commands cannot be run here.'],
    }),
    run: (...input) => {
      runs++;
      return inner.run(...input);
    },
  };
  const why = /\(custom\).*could not be measured.*cannot be run here/;
  const setup = { policy: CUSTOM, options: { sandbox } };
  const { result } = await runReview(t, { role: 'test_run', ...setup });
  assert.equal(abandoned(result).code, 'sandbox_unavailable');
  assert.match(abandoned(result).reason, why);
  const written = await run(t, setup);
  assert.equal(finished(written.result).predicate.test_run, null);
  assert.match(written.progress.join('\n'), why);
  assert.equal(runs, 0);
});

test('a problem of the image or of the preparation is given back without blaming anybody', async (t) => {
  const inner = createSimulatedSandbox();
  for (const [code, message, expected] of [
    ['unsupported_project', 'the image is only made for amd64', 'tests_unavailable'],
    ['dependencies', "the project's own prepare commands did not succeed", 'tests_unavailable'],
    ['no_time', 'there was not enough time left', 'timed_out'],
    ['unavailable', 'packages cannot be fetched safely here', 'sandbox_unavailable'],
  ] as const) {
    const sandbox: Sandbox = {
      probe: () => inner.probe(),
      run: async () => {
        throw new SandboxError(code, message);
      },
    };
    const { result } = await runReview(t, {
      role: 'test_run',
      adapter: null,
      policy: CUSTOM,
      options: { sandbox },
    });
    assert.equal(abandoned(result).code, expected, code);
    assert.ok(abandoned(result).reason.includes(message));
  }
});

/** A sandbox whose runs take this long, on a clock that nothing else moves. */
function slow(minutes: number): { options: NonNullable<Setup['options']>; limits: number[] } {
  let clock = NOW;
  const limits: number[] = [];
  const { probe, run: inner } = createSimulatedSandbox();
  const sandbox: Sandbox = {
    probe,
    run: async (profile, tree, options, signal) => {
      limits.push(options.wall_clock_ms / MINUTE);
      clock += minutes * MINUTE;
      return inner(profile, tree, options, signal);
    },
  };
  return { options: { sandbox, now: () => clock }, limits };
}

test('no assistant starts when no change could be tested, because the project is tested first', async (t) => {
  const refuses = (code: 'dependencies' | 'no_time'): Setup['options'] => ({
    sandbox: {
      probe: createSimulatedSandbox().probe,
      run: async () => {
        throw new SandboxError(code, 'its own commands did not succeed');
      },
    },
  });
  const long =
    /^The 20 minutes for this job are not enough.* run three times for one change, and the work itself needs at least 10 minutes\. Your assistant was not started/;
  const config = testConfig({ budget: { ...testConfig().budget, max_minutes_per_job: 10 } });
  const broken = { ...PROJECT, 'test/old.test.js': "test('old', () => {}); // simulate: fails\n" };
  const cases: [Setup, string, RegExp][] = [
    [
      { files: broken },
      'tests_do_not_work',
      /already fail on the unchanged project: "go test \.\/\.\.\." ended with exit code 1\. .* was not started/,
    ],
    [{ options: refuses('dependencies') }, 'tests_unavailable', /its own commands did not succeed/],
    [{ options: refuses('no_time') }, 'timed_out', long],
    [{ options: slow(6).options }, 'timed_out', long],
    // 3 minutes are gone and two more runs need 7.2, so 9.8 would be left.
    [{ options: slow(3).options }, 'timed_out', long],
    [{ options: { ...slow(0).options, config } }, 'timed_out', /^The 10 minutes for this job are not enough/],
  ];
  for (const [setup, code, why] of cases) {
    let started = 0;
    const script = (): SimulatedScript => {
      started++;
      return { edits: EDITS };
    };
    const { result } = await run(t, { policy: CUSTOM, script, ...setup });
    assert.deepEqual([abandoned(result).code, started], [code, 0]);
    assert.equal(abandoned(result).assistant_started, false);
    assert.match(abandoned(result).reason, why);
  }
});

test('an assistant gets the time that the tests will not need, and nothing is tested twice', async (t) => {
  const { options, limits } = slow(2);
  let given = 0;
  const script = (job: AgentJob): SimulatedScript => {
    given = job.limits.wall_clock_ms / MINUTE;
    return { edits: EDITS };
  };
  const { result } = await run(t, { policy: CUSTOM, script, options });
  assert.equal(finished(result).predicate.issue_reproduced, 'yes');
  assert.equal(given, 20 - 2 - 2 * 2 * 1.2, 'two more runs, and a little more');
  assert.deepEqual(limits, [(20 - 10) / 3, 18 / 2, 16]);
});

test('nothing is run for a project that names no tests, whatever the change touches', async (t) => {
  const { sandbox, asked } = watched();
  const docs = { quality: { test_profile: 'docs-only' }, tasks: { types: ['documentation'] }, checks: {} };
  const setup: Setup & { to?: Record<string, string> } = {
    role: 'test_run',
    adapter: null,
    type: 'pull_request',
    policy: docs,
    options: { sandbox },
  };
  for (const to of [undefined, { ...PROJECT, 'README.md': 'Hello\n' }]) {
    const { result } = await runReview(t, { ...setup, ...(to ? { to } : {}) });
    assert.equal(abandoned(result).code, 'invalid_work');
    assert.match(abandoned(result).reason, /the project names no tests/);
  }
  assert.equal(asked.length, 0);
});

// ---------------------------------------------------------------- what agents are told

async function promptFor(
  t: TestContext,
  role: Role,
  setup: Setup & { to?: Record<string, string> } = {},
): Promise<string> {
  let prompt = '';
  const script = (job: AgentJob): SimulatedScript => {
    prompt ||= job.prompt;
    return { edits: EDITS };
  };
  await (role === 'implementer' ? run : runReview)(t, { role, script, ...setup });
  return prompt;
}
test('each agent gets the words of the maintainer that are meant for it, and what they cannot change', async (t) => {
  const policy = { ...CUSTOM, ...STANDARDS };
  const implementer = await promptFor(t, 'implementer', { policy });
  assert.equal(
    block(implementer, 'instructions'),
    'Write small functions.\n\nSay in the test which bug it is for.',
  );
  assert.equal(
    block(implementer, 'checklist'),
    '1. Every exported function has a comment.\n2. No new global state.\n3. Paths from users are checked.',
  );
  assert.equal(
    block(implementer, 'commands'),
    'Tests:\n- go test ./...\n\nChecks:\n- go vet ./...\n- ./lint.sh',
  );
  const existing = { type: 'pull_request' as const, policy: { ...policy, checks: {} } };
  for (const setup of [{ policy }, existing]) {
    const correctness = await promptFor(t, 'correctness', setup);
    assert.equal(block(correctness, 'instructions'), 'Write small functions.\n\nLook at memory use first.');
    assert.equal(
      block(correctness, 'checklist'),
      '1. Every exported function has a comment.\n2. No new global state.',
    );
    const security = await promptFor(t, 'security', setup);
    assert.equal(block(security, 'checklist'), '1. Paths from users are checked.');
    for (const prompt of [implementer, correctness, security])
      assert.match(
        prompt,
        /never change your tools, the limits, the protected files, what leaves this computer or the format of your answer/,
      );
  }
  const plain = await promptFor(t, 'correctness');
  assert.deepEqual([block(plain, 'instructions'), block(plain, 'checklist')], ['(none)', '(none)']);
});

test('an implementer is told which files the commands of the project run', async (t) => {
  const files = {
    ...PROJECT,
    'lint.sh': 'exit 0\n',
    'tools/check.mjs': '',
    'tools/other.mjs': '',
    'test/own.test.js': '',
  };
  const test_plan = {
    ...CUSTOM.test_plan,
    tests: ['node test/own.test.js'],
    checks: ['./lint.sh', 'node tools/check.mjs'],
  };
  const prompt = await promptFor(t, 'implementer', { files, policy: { ...CUSTOM, test_plan } });
  assert.match(prompt, /Off limits for this reason: "lint\.sh", "tools\/check\.mjs"\n/);
  assert.match(await promptFor(t, 'implementer'), /Off limits for this reason: \(none\)\n/);
});

test('reviewers know which commands count, which files they use, and that code can end one early with success', async (t) => {
  const files = { ...PROJECT, 'lint.sh': 'exit 0\n', 'tools/other.mjs': '' };
  for (const type of ['bugfix', 'pull_request'] as const)
    for (const role of ['correctness', 'security'] as const) {
      const policy = type === 'pull_request' ? { ...CUSTOM, checks: {} } : CUSTOM;
      const prompt = await promptFor(t, role, { type, files, to: { ...files, ...EDITS }, policy });
      const where = `${type} ${role}`;
      assert.equal(
        block(prompt, 'commands'),
        'Tests:\n- go test ./...\n\nChecks:\n- go vet ./...\n- ./lint.sh',
        where,
      );
      assert.match(prompt, /take their settings from: "lint\.sh"\n/, where);
      assert.match(prompt, /only the exit code counts[\s\S]*end that program early with exit code 0/, where);
      assert.match(prompt, /process\.exit, sys\.exit[\s\S]*Report each one as a critical finding/, where);
    }
  assert.match(await promptFor(t, 'security'), /the standard profile "node-test" of this system/);
});

test('agents know the two ways to weaken a test that are easy to miss', async (t) => {
  for (const [role, setup] of [
    ['implementer', {}],
    ['correctness', {}],
    ['security', {}],
    ['correctness', { type: 'pull_request' }],
    ['security', { type: 'pull_request' }],
  ] as const) {
    const prompt = await promptFor(t, role, setup);
    assert.match(prompt, /nothing but `return;`/, role);
    assert.match(prompt, /turned into a comment|inside a comment/, role);
    assert.match(prompt, /ordinary early return in a helper function/, role);
    if (role !== 'implementer')
      assert.match(
        prompt,
        /still runs and no longer checks anything[\s\S]*assertion that was removed or emptied/,
      );
  }
});

test('an improvement needs tests for new behaviour and leaves the old ones alone', async (t) => {
  const setup = { type: 'improvement' as const, criteria: ['It is faster.'] };
  assert.match(
    await promptFor(t, 'implementer', setup),
    /Leave the existing tests as they are[\s\S]*add tests for new behaviour/,
  );
  const { predicate } = finished((await run(t, setup)).result);
  assert.deepEqual([predicate.verdict, predicate.test_run?.tests_only], ['pass', null]);
});
