import type { CommandResult, Predicate, SuiteResult, TestRun } from './attestation.ts';
import type { Changeset } from './changeset.ts';
import { commandTotals, plannedCommands } from './commands.ts';
import { isDocPath } from './paths.ts';
import { type Policy, untested } from './policy.ts';
import type { TaskEnvelope } from './task.ts';

/** What the results of a test run say, and whether they can be true at all. */

/** Numbers that contradict each other are not evidence, whoever made the mistake. */
export function contradictions(name: string, suite: SuiteResult): string[] {
  const named = new Set(suite.failed_tests).size;
  const problems: string[] = [];
  if (named > suite.failed) problems.push(`${name} names more failures than it counts`);
  if (suite.failed > suite.failed_tests.length) problems.push(`${name} has unnamed failures`);
  if (suite.exit_code === 0 && suite.failed > 0) problems.push(`${name} reports success with failing tests`);
  if (suite.exit_code !== 0 && suite.failed === 0 && !suite.timed_out)
    problems.push(`${name} failed without naming a failing test`);
  return problems;
}

const brokenCommand = (commands: readonly CommandResult[]): string[] =>
  commands
    .filter((entry) => entry.baseline === 'pass' && entry.candidate === 'fail')
    .slice(0, 1)
    .map((entry) => `"${entry.run}" passed before the change and fails with it`);

export function newFailures(run: TestRun): string[] {
  const commands = brokenCommand(run.commands ?? []);
  if (commands.length > 0) return commands;
  if (!run.baseline) return [];
  const known = new Set(run.baseline.failed_tests);
  const broken = [...new Set(run.candidate.failed_tests)].filter((name) => !known.has(name));
  if (broken.length > 0) return [`new failures: ${broken.slice(0, 3).join(', ')}`];
  // The same name can stand for several tests, so the count matters as well.
  return run.candidate.failed > run.baseline.failed ? ['more tests fail than on the baseline'] : [];
}

/** With the profile `docs-only` nobody runs anything, so a change to code could not be tested at all. */
export const untestable = (policy: Policy, changeset: Changeset): boolean =>
  untested(policy) && changeset.files.some((file) => !isDocPath(file.path));

/** Everything that keeps a run of the tests from counting. */
export function suiteProblems({ mode, test_run: run }: Predicate, task: TaskEnvelope): string[] {
  if (!run) return ['no test results attached'];
  const problems: string[] = [];
  const profile = task.policy.quality.test_profile;
  if (run.profile !== profile) problems.push(`ran profile ${run.profile}, policy requires ${profile}`);
  if (mode === 'live') {
    if (run.sandbox.kind === 'simulated') problems.push('sandbox is simulated');
    else if (run.sandbox.kind === 'none' || run.sandbox.strength === 'none')
      problems.push('ran without isolation');
  }
  if (run.sandbox.network !== 'none') problems.push('the tests had network access');
  const candidate = run.candidate;
  if (candidate.timed_out) problems.push('candidate test run timed out');
  problems.push(...commandProblems(run, task));
  const baseline = run.baseline;
  if (!baseline) return [...problems, 'baseline was not tested'];
  if (baseline.timed_out) problems.push('baseline test run timed out');
  problems.push(...newFailures(run));
  problems.push(
    ...contradictions('the baseline run', baseline),
    ...contradictions('the candidate run', candidate),
  );
  if (candidate.passed === 0) problems.push('no test passed');
  if (candidate.passed < baseline.passed) problems.push('fewer tests pass than on the baseline');
  if (candidate.skipped > baseline.skipped) problems.push('more tests are skipped than on the baseline');
  return problems;
}

/** Every command of the maintainer has to appear, or leaving out one that fails would hide the failure. */
function commandProblems(run: TestRun, { policy }: TaskEnvelope): string[] {
  const { commands = [] } = run;
  const planned = plannedCommands(policy);
  const same =
    planned.length === commands.length &&
    planned.every(({ kind, run }, index) => commands[index]!.kind === kind && commands[index]!.run === run);
  if (!same) return ['did not run exactly the commands in the policy'];
  const problems = commands.flatMap(({ run, baseline, candidate }) => {
    if (candidate === 'timeout') return [`"${run}" did not finish in time`];
    return baseline === 'timeout' && candidate === 'fail'
      ? [`"${run}" fails, and before the change it did not finish, so nobody knows whether that is new`]
      : [];
  });
  if (run.profile === 'custom' && !(['baseline', 'tests_only', 'candidate'] as const).every(addsUp(run)))
    problems.push('the numbers do not match the results of the commands');
  return problems;
}

/** The same facts are stated twice, and other rules read the numbers. */
const addsUp =
  (run: TestRun) =>
  (version: 'baseline' | 'tests_only' | 'candidate'): boolean => {
    const stated = run[version];
    const commands = run.commands ?? [];
    if (stated === null) return version !== 'tests_only' || commands.every((entry) => !entry.tests_only);
    const { passed, failed, skipped, failed_tests } = commandTotals(commands, version);
    return (
      stated.passed === passed &&
      stated.failed === failed &&
      stated.skipped === skipped &&
      // Repeated or very long names may be written differently.
      stated.failed_tests.length === failed_tests.length
    );
  };

/**
 * A failure that is said to be old, although the author saw the same test or command pass before the change. One of
 * the two is mistaken, and nobody can tell which without a third run.
 */
export function disputed(run: TestRun, author: TestRun | null | undefined): boolean {
  if (!author?.baseline || author.baseline.timed_out || run.profile !== author.profile) return false;
  const old = new Set(author.baseline.failed_tests);
  return (
    run.candidate.failed_tests.some((name) => !old.has(name)) ||
    (author.commands ?? []).some(
      (entry, index) => entry.baseline === 'pass' && (run.commands?.[index]?.candidate ?? 'pass') !== 'pass',
    )
  );
}

/** A new test proves a fix only if it fails without the fix and passes with it. */
export function provesFix(run: TestRun): boolean {
  const { baseline, tests_only: without, candidate } = run;
  // A linter that fails without the fix proves nothing about the bug, so only the test commands count.
  if (run.profile === 'custom')
    return (run.commands ?? []).some(
      (entry) =>
        entry.kind === 'test' &&
        entry.baseline === 'pass' &&
        entry.tests_only === 'fail' &&
        entry.candidate === 'pass',
    );
  if (!baseline || !without || without.timed_out || contradictions('', without).length > 0) return false;
  const known = new Set(baseline.failed_tests);
  const after = new Set(candidate.failed_tests);
  // A test that vanished no longer fails either, so more tests must pass than without the fix.
  return (
    candidate.passed > without.passed &&
    without.failed_tests.some((name) => !known.has(name) && !after.has(name))
  );
}
