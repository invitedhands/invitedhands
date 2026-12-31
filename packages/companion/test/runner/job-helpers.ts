import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  type Changeset,
  evaluateGate,
  type GateResult,
  type Participant,
  type Predicate,
  type Work,
} from '@invitedhands/protocol';
import { createClaudeCodeAdapter, createSimulatedAdapter } from '../../src/adapters/index.ts';
import type { AgentAdapter } from '../../src/contracts.ts';
import { runJob, simulatedRecipeDigest } from '../../src/runner/index.ts';
import type { JobResult, RunJobOptions } from '../../src/runner/job.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { collectChangeset } from '../../src/workspace/index.ts';
import {
  type FakeConfig,
  FIX,
  installFake,
  makeWork,
  memory,
  NOW,
  PROJECT,
  REGRESSION_TEST,
  sharedRepo,
  type TestRepo,
  tempDir,
  testConfig,
  type WorkOptions,
} from './helpers.ts';

/** Runs whole jobs for the runner tests. Agents here are fakes or scripts, the sandbox is simulated, and the project is a local repository. */

export const FIXED = { ...PROJECT, 'src/sum.js': FIX, 'test/sum.test.js': REGRESSION_TEST };
export const EDITS = { 'src/sum.js': FIX, 'test/sum.test.js': REGRESSION_TEST };

export interface Setup extends Partial<Omit<WorkOptions, 'role' | 'repo'>> {
  role?: WorkOptions['role'];
  files?: Record<string, string>;
  /** Instead of one that is made from `files`. */
  repo?: TestRepo;
  adapter?: AgentAdapter | null;
  script?: Parameters<typeof createSimulatedAdapter>[0];
  fake?: FakeConfig;
  options?: Partial<RunJobOptions>;
  change?: (work: Work) => void;
}

export interface Outcome {
  result: JobResult;
  progress: string[];
  log: string;
  repo: TestRepo;
  fake: ReturnType<typeof installFake> | null;
}

export async function run(t: TestContext, setup: Setup = {}): Promise<Outcome> {
  const repo = setup.repo ?? sharedRepo(setup.files ?? PROJECT);
  const work = await makeWork({ ...setup, role: setup.role ?? 'implementer', repo });
  setup.change?.(work);
  const progress: string[] = [];
  const fake = setup.fake ? installFake(tempDir(t), 'claude', setup.fake) : null;
  const adapter = fake
    ? createClaudeCodeAdapter({ test_executable: fake.executable })
    : setup.adapter === undefined
      ? createSimulatedAdapter(setup.script ?? { edits: EDITS })
      : setup.adapter;
  const result = await runJob(work, {
    adapter,
    sandbox: createSimulatedSandbox(),
    config: testConfig(),
    now: () => NOW,
    onProgress: (message) => progress.push(message),
    signal: new AbortController().signal,
    attended: true,
    approved_recipes: [await simulatedRecipeDigest()],
    log_dir: join(tempDir(t), 'logs'),
    rehearse_with: repo.url,
    ...setup.options,
  });
  const log = result.local_log_path ? readLogs(result.local_log_path) : '';
  return { result, progress, log, repo, fake };
}

/** The log, and what was written after its fingerprint was taken. */
function readLogs(path: string): string {
  return [path, ...['.signed.log', '.after.log'].map((ending) => path.replace(/\.log$/, ending))]
    .filter(existsSync)
    .map((file) => readFileSync(file, 'utf8'))
    .join('');
}

export function finished(result: JobResult): Extract<JobResult, { outcome: 'finished' }> {
  assert.equal(
    result.outcome,
    'finished',
    result.outcome === 'abandoned' ? `${result.code}: ${result.reason}` : '',
  );
  return result as Extract<JobResult, { outcome: 'finished' }>;
}
export function abandoned(result: JobResult): Extract<JobResult, { outcome: 'abandoned' }> {
  assert.equal(result.outcome, 'abandoned');
  return result as Extract<JobResult, { outcome: 'abandoned' }>;
}

export async function changeOf(
  commit: string,
  to: Record<string, string>,
  from = PROJECT as Record<string, string>,
): Promise<Changeset> {
  const collected = await collectChangeset(memory(from), memory(to), commit);
  assert.ok(collected.kind === 'changed');
  return collected.changeset;
}

/** An adapter that somebody else wrote, which passes on whatever it gets. */
export const passingOn = (given: unknown): AgentAdapter => ({
  ...createSimulatedAdapter(),
  start: (job) => ({
    result: Promise.resolve(typeof given === 'function' ? given(job) : given).then((structured) => ({
      ...{ outcome: 'completed', structured, model: null, duration_ms: 1, error: null },
      usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
    })),
    cancel: async () => undefined,
  }),
});

/** The same with a change that our functions would have sent back. */
export const passingOnChange = async (
  edits: Record<string, string>,
  files: Record<string, string> = PROJECT,
): Promise<AgentAdapter> =>
  passingOn({
    ...{ summary: 'x', give_up_reason: null },
    changeset: await changeOf(sharedRepo(files).commit, { ...files, ...edits }, files),
  });

/** Runs a reviewing role against the good fix, or against `to`. */
export async function runReview(
  t: TestContext,
  setup: Setup & { to?: Record<string, string> },
): Promise<Outcome> {
  const files = setup.files ?? PROJECT;
  const { commit } = setup.repo ?? sharedRepo(files);
  return run(t, { ...setup, changeset: await changeOf(commit, setup.to ?? FIXED, files) });
}

/** What the real release gate says about these statements, each made by another person. */
export function askGate(work: Work, changeset: Changeset, predicates: Predicate[]): GateResult {
  const person = (name: string): Participant => ({
    device_id: `device-${name}`,
    owner: name,
    standing: 'verified',
    revoked: false,
  });
  return evaluateGate({
    task: work.task,
    task_digest: work.task_digest,
    candidate_digest: 'candidate',
    changeset,
    implementer: person('author'),
    attestations: predicates.map((predicate, index) => ({
      candidate: 'candidate',
      predicate,
      by: person(predicate.role === 'implementer' ? 'author' : `person-${index}`),
      assigned_role: predicate.role,
    })),
    approved_recipes: predicates.flatMap((predicate) => predicate.recipe_digest ?? []),
    now: NOW,
  });
}

export const checkOf = (gate: GateResult, id: string): string | undefined =>
  gate.checks.find((check) => check.id === id)?.status;

/** The release gate takes the numbers of the test run as proof that the change fixes something. */
export function provesFix(gate: GateResult): void {
  for (const id of ['test_results', 'regression_proof', 'no_objection'])
    assert.equal(checkOf(gate, id), 'pass', `${id}: ${JSON.stringify(gate.checks)}`);
}

/** What a maintainer may say about how work should look. */
export const STANDARDS = {
  instructions: {
    general: 'Write small functions.',
    bugfix: 'Say in the test which bug it is for.',
    documentation: 'Use British spelling.',
    reviews: 'Look at memory use first.',
  },
  review_checklist: {
    correctness: ['Every exported function has a comment.', 'No new global state.'],
    security: ['Paths from users are checked.'],
  },
};

/** The text of the maintainer in one block of a prompt. */
export const block = (prompt: string, name: string): string =>
  new RegExp(`\\[BEGIN MAINTAINER ${name} [0-9a-f]{32}\\]\\n([\\s\\S]*?)\\n\\[END MAINTAINER ${name} `).exec(
    prompt,
  )?.[1] ?? 'no such block';
