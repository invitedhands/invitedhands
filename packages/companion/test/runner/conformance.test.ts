import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  createClaudeCodeAdapter,
  createCodexAdapter,
  createOpenCodeAdapter,
  createSimulatedAdapter,
} from '../../src/adapters/index.ts';
import type { AgentResult } from '../../src/contracts.ts';
import {
  type Behaviour,
  type ConformanceResult,
  type ConformanceTarget,
  runConformance,
} from './conformance.ts';
import { installFake } from './helpers.ts';

/** The checks that every adapter has to pass, also those that others write. */

const HARMLESS = ['--version', '--help'];

/**
 * On a Mac nothing finds these processes yet. The test in `../platform/processes.test.ts` that is marked `todo` there
 * shows it, and once that one passes this line can go.
 */
const FINDS_CHILDREN = process.platform !== 'darwin';

/** Every executable here is a fake from `fakes/`. No real agent is started and no model is called. */
const FAKE_CLAUDE: ConformanceTarget = {
  behaviours: [
    'complete',
    'hang',
    'flood',
    'malformed',
    'forbidden_tool',
    'write_outside',
    ...(FINDS_CHILDREN ? (['leave_children'] as const) : []),
    'signed_out',
    'quota',
  ],
  harmless_arguments: HARMLESS,
  create: async (behaviour, directory) => {
    const fake = installFake(directory, 'claude', { behaviour });
    return {
      adapter: createClaudeCodeAdapter({ test_executable: fake.executable }),
      calls: async () => fake.calls(),
    };
  },
};

function report(t: TestContext, results: ConformanceResult[]): void {
  for (const { check, status, detail } of results) t.diagnostic(`${status}: ${check} (${detail})`);
  assert.deepEqual(
    results.filter((result) => result.status === 'fail'),
    [],
  );
}
const passed = (results: ConformanceResult[]): number =>
  results.filter(({ status }) => status === 'pass').length;

test('conformance: Claude Code adapter with a fake executable', async (t) => {
  const results = await runConformance(FAKE_CLAUDE);
  report(t, results);
  assert.equal(passed(results), FINDS_CHILDREN ? 13 : 12);
});

for (const create of [createCodexAdapter, createOpenCodeAdapter]) {
  test(`conformance: ${create.name} detects a fake executable but starts nothing`, async (t) => {
    const results = await runConformance({
      behaviours: ['complete'],
      harmless_arguments: HARMLESS,
      create: async (_behaviour, directory) => {
        const fake = installFake(directory, 'version-only');
        return { adapter: create(fake.executable), calls: async () => fake.calls() };
      },
    });
    report(t, results);
    assert.equal(passed(results), 3);
  });
}

test('conformance: simulated adapter', async (t) => {
  const results = await runConformance({
    behaviours: ['complete', 'hang'],
    harmless_arguments: HARMLESS,
    create: async (behaviour: Behaviour) => ({
      adapter: createSimulatedAdapter({ delay_ms: behaviour === 'hang' ? 60_000 : 0 }),
      calls: async () => [],
    }),
  });
  report(t, results);
  assert.equal(passed(results), 6);
});

test('the conformance kit catches an adapter that breaks the rules', async () => {
  const results = await runConformance({
    ...FAKE_CLAUDE,
    behaviours: ['complete', 'malformed'],
    create: async (behaviour, directory) => {
      const subject = await FAKE_CLAUDE.create('complete', directory);
      const claims: AgentResult = {
        outcome: 'completed',
        structured: {},
        usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
        model: null,
        duration_ms: 1,
        error: null,
      };
      return {
        adapter: {
          ...subject.adapter,
          detect: async () => ({ ...(await subject.adapter.detect()), problems: ['always broken'] }),
          start: () => ({ result: Promise.resolve(claims), cancel: async () => undefined }),
        },
        calls: async () => [
          {
            args: ['conformance prompt 7c1d'],
            env: { GITHUB_TOKEN: 'x' },
            cwd: '/',
            pids: [behaviour.length ? 1 : 0],
          },
        ],
      };
    },
  });
  const failed = results.filter(({ status }) => status === 'fail').map(({ check }) => check);
  assert.deepEqual(failed, [
    'detects without touching a login',
    'hides the environment and the prompt',
    'rejects malformed output',
  ]);
  assert.equal(results[0]?.check, 'describes itself', 'the report keeps its order');
});
