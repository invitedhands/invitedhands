import {
  type Changeset,
  type CommandResult,
  isTestPath,
  type Policy,
  plannedCommands,
  type TestRun,
} from '@invitedhands/protocol';
import type { CommandOutcome, SuiteOptions, SuiteOutcome } from '../contracts.ts';
import { DEFAULT_MINUTES } from '../policy/describe.ts';
import { SandboxError } from '../sandbox/errors.ts';
import { Abandoned, type Job, MINUTE } from './job.ts';
import { failedAlready, hopeless, judgeSuites, type SuiteVerdict } from './judge.ts';

type Version = 'baseline' | 'tests_only' | 'candidate';

/** Runs the tests and the commands of a project on the versions that have to be compared. */

/** What the maintainer wrote in `test_plan`, or nothing when a built-in profile does it all. */
function asPlanned(policy: Policy): Pick<SuiteOptions, 'plan'> {
  if (!policy.test_plan) return {};
  const { image = null, prepare = [], timeout_minutes = DEFAULT_MINUTES } = policy.test_plan;
  return {
    plan: { image, prepare, commands: plannedCommands(policy), command_ms: timeout_minutes * MINUTE },
  };
}

/** One line per command with its outcome on each version of the project, in the order of the policy. */
const compareCommands = (
  policy: Policy,
  outcomes: Partial<Record<Version, readonly CommandOutcome[]>>,
): CommandResult[] =>
  plannedCommands(policy).map(({ kind, run }, index) => ({
    kind,
    run,
    baseline: outcomes.baseline![index]!.outcome,
    tests_only: outcomes.tests_only?.[index]?.outcome ?? null,
    candidate: outcomes.candidate![index]!.outcome,
  }));

interface Step {
  name: Version;
  label: string;
  /** What is new in this version of the project. */
  change: Changeset | null;
}

const UNCHANGED: Step = { name: 'baseline', label: 'the unchanged project', change: null };

const LEAST_FOR_TESTS = 5000;

/** Runs everything once, in its own container on its own copy. */
async function runStep(job: Job, { label, change }: Step, wall_clock_ms: number): Promise<SuiteOutcome> {
  const { options, log, work } = job;
  const { policy } = work.task;
  options.onProgress(`Testing ${label}.`);
  const tree = job.source.tree.copy();
  if (change) await tree.apply(change);
  if (wall_clock_ms < LEAST_FOR_TESTS)
    throw new Abandoned('timed_out', 'There was not enough time left to run the tests.');
  const outcome = await options.sandbox.run(
    policy.quality.test_profile,
    tree,
    {
      wall_clock_ms: Math.round(wall_clock_ms),
      on_progress: options.onProgress,
      ...(options.confirm_download ? { confirm_download: options.confirm_download } : {}),
      ...asPlanned(policy),
    },
    options.signal,
  );
  await log.section(
    `tests: ${label}`,
    `${JSON.stringify({ result: outcome.result, commands: outcome.commands }, null, 2)}\n--- output ---\n${outcome.log}`,
  );
  return outcome;
}

/** What the work itself needs at least. With less, it would only be cut off, and somebody's allowance with it. */
const LEAST_FOR_WORK = 10 * MINUTE;

const failsUnchanged = (seen: string, and = ''): Abandoned =>
  new Abandoned(
    'tests_do_not_work',
    `The tests of this project already fail on the unchanged project: ${seen}. ${and}`.trim(),
  );

export interface Unchanged {
  outcome: SuiteOutcome;
  /** What the tests of the finished change will probably need. */
  reserve_ms: number;
}

const SPARED = 'Your assistant was not started.';

/**
 * Tests the project before an assistant starts. When the project does not work here, or its tests take too long for
 * this job, nobody's allowance is spent on a change that could not be tested.
 */
export async function testUnchanged(job: Job): Promise<Unchanged> {
  const { type, policy } = job.work.task;
  const profile = policy.quality.test_profile;
  const now = job.options.now;
  const later = type === 'bugfix' ? 2 : 1;
  const tooSlow = (): Abandoned =>
    new Abandoned(
      'timed_out',
      `The ${Math.round((job.deadline - job.started_at) / MINUTE)} minutes for this job are not enough on this computer now. The tests of this project run ${later === 2 ? 'three times' : 'twice'} for one change, and the work itself needs at least ${LEAST_FOR_WORK / MINUTE} minutes. ${SPARED}`,
    );
  const started = now();
  const share = (job.deadline - started - LEAST_FOR_WORK) / (later + 1);
  if (share < LEAST_FOR_TESTS) throw tooSlow();
  const outcome = await runStep(job, UNCHANGED, share).catch((error: unknown) => {
    throw error instanceof SandboxError && error.code === 'no_time' ? tooSlow() : error;
  });
  const reason = hopeless(
    profile,
    type,
    outcome.result,
    outcome.commands.map(({ kind, outcome: baseline }) => ({ kind, baseline })),
  );
  if (reason !== null) {
    const seen = failedAlready(profile, outcome);
    throw seen === null
      ? new Abandoned('tests_unavailable', `No change could be tested here: ${reason}. ${SPARED}`)
      : failsUnchanged(seen, SPARED);
  }
  // The new tests come on top, and the computer may have more to do by then.
  const reserve_ms = later * (now() - started) * 1.2;
  if (job.deadline - now() - reserve_ms < LEAST_FOR_WORK) throw tooSlow();
  return { outcome, reserve_ms };
}

/** Baseline, baseline plus new tests, and candidate. What was tested before the work began is not tested again. */
export async function runSuites(
  job: Job,
  changeset: Changeset,
  unchanged: SuiteOutcome | null = null,
): Promise<{ test_run: TestRun; judged: SuiteVerdict }> {
  const { type, policy } = job.work.task;
  const profile = policy.quality.test_profile;
  const steps: Step[] = [UNCHANGED];
  const tests = changeset.files.filter(({ path }) => isTestPath(path));
  if (type === 'bugfix' && tests.length > 0)
    steps.push({
      name: 'tests_only',
      label: 'the new tests without the fix',
      change: { ...changeset, files: tests },
    });
  steps.push({ name: 'candidate', label: 'the change', change: changeset });

  const outcomes: Partial<Record<Version, SuiteOutcome>> = {};
  for (const [index, step] of steps.entries()) {
    const left = job.deadline - job.options.now();
    const known = step === UNCHANGED ? unchanged : null;
    outcomes[step.name] = known ?? (await runStep(job, step, left / (steps.length - index)));
  }
  const [baseline, candidate] = [outcomes.baseline!, outcomes.candidate!];
  const commands = compareCommands(policy, {
    baseline: baseline.commands,
    candidate: candidate.commands,
    ...(outcomes.tests_only ? { tests_only: outcomes.tests_only.commands } : {}),
  });
  const { kind, strength } = job.sandbox;
  const { network, image_digest, tool_versions } = candidate;
  const test_run: TestRun = {
    profile,
    sandbox: { kind, strength, network, image_digest },
    baseline: baseline.result,
    tests_only: outcomes.tests_only?.result ?? null,
    candidate: candidate.result,
    ...(commands.length > 0 ? { commands } : {}),
    tool_versions,
  };
  const judged = judgeSuites(type, test_run);
  // Only now, because a change can also be the one that makes them work.
  const seen = judged.verdict === 'inconclusive' ? failedAlready(profile, baseline) : null;
  if (seen !== null) throw failsUnchanged(seen);
  return { judged, test_run };
}

export function describeRun(run: TestRun, judged: SuiteVerdict): string {
  const { passed, failed, skipped } = run.candidate;
  const checks = (run.commands ?? []).filter(({ kind }) => kind === 'check');
  const fine = checks.filter(({ candidate }) => candidate === 'pass').length;
  const counts =
    run.profile === 'custom'
      ? `With the change, ${passed} of the project's ${passed + failed} commands succeed.`
      : `With the change, ${passed} tests pass, ${failed} fail and ${skipped} are skipped.${
          checks.length > 0 ? ` ${fine} of ${checks.length} checks succeed.` : ''
        }`;
  if (judged.problems.length === 0) return counts;
  const label = judged.verdict === 'fail' ? 'Problems' : 'This proves nothing either way';
  return `${counts} ${label}: ${judged.problems.join('; ')}.`;
}
