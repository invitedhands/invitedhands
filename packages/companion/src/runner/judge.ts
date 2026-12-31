import {
  type CommandResult,
  contradictions,
  provesFix,
  type SuiteResult,
  type TestProfile,
  type TestRun,
  type WorkType,
} from '@invitedhands/protocol';
import type { SuiteOutcome } from '../contracts.ts';
import { NO_REPORT } from '../sandbox/result.ts';

/**
 * Decides what test results mean, with the rules of the release gate, but early, to save everybody's time. It also
 * knows a third answer: that a run shows nothing. The gate only says whether a statement counts. A test compares both
 * over many results.
 */

export interface SuiteVerdict {
  verdict: 'pass' | 'fail' | 'inconclusive';
  issue_reproduced: 'yes' | 'no' | 'not_applicable' | 'not_attempted';
  problems: string[];
}

export function judgeSuites(type: WorkType, run: TestRun): SuiteVerdict {
  const { profile, baseline, candidate, commands = [] } = run;
  const reproduced = type === 'bugfix' ? showsTheBug(run) : 'not_applicable';
  const unusable = (problem: string): SuiteVerdict => ({
    verdict: 'inconclusive',
    issue_reproduced: reproduced === 'not_applicable' ? 'not_applicable' : 'not_attempted',
    problems: [problem],
  });
  // Without a usable baseline there is nothing to compare with, so nobody is blamed.
  if (!baseline) return unusable('the unchanged project was not tested');
  const useless = nothingToCompare(baseline);
  if (useless !== null) return unusable(useless);
  if (candidate.exit_code === NO_REPORT && candidate.passed + candidate.failed + candidate.skipped === 0)
    return unusable('the test run of the change was ended from outside and reported nothing');

  const broken = commandProblems(commands);
  // With `custom` the results count the same commands again, so their numbers would only repeat this.
  const repeated = profile === 'custom' && broken.length > 0;
  const problems = [...broken, ...(repeated ? [] : candidateProblems(baseline, candidate))];
  if (problems.length > 0 && baseline.passed === 0 && baseline.exit_code !== 0)
    return unusable('the tests of the unchanged project already fail as a whole');
  if (problems.length === 0) {
    const stuck = commands.find((entry) => entry.candidate === 'timeout');
    if (stuck) return unusable(`"${stuck.run}" did not finish in time, and it did not pass before either`);
    const unknown = commands.find((entry) => entry.baseline === 'timeout' && entry.candidate === 'fail');
    if (unknown)
      return unusable(
        `"${unknown.run}" fails with the change and did not finish before it, so nobody knows whether that is new`,
      );
    if (profile === 'custom' && type === 'bugfix' && !testsPassBefore(commands)) return unusable(NO_PROOF);
  }
  if (reproduced === 'no') problems.push('no new test fails without the fix and passes with it');
  if (reproduced === 'not_attempted') problems.push('the new tests gave no usable result without the fix');
  return { verdict: problems.length > 0 ? 'fail' : 'pass', issue_reproduced: reproduced, problems };
}

const NO_PROOF = 'the test commands already fail on the unchanged project, so they cannot prove a fix';

function nothingToCompare(baseline: SuiteResult): string | null {
  if (baseline.timed_out) return 'the tests of the unchanged project did not finish in time';
  return contradictions('the test run of the unchanged project', baseline)[0] ?? null;
}

/** Why no change at all could pass after this run of the unchanged project, or null. */
export function hopeless(
  profile: TestProfile,
  type: WorkType,
  baseline: SuiteResult,
  commands: readonly Pick<CommandResult, 'kind' | 'baseline'>[],
): string | null {
  const proof = profile !== 'custom' || type !== 'bugfix' || testsPassBefore(commands);
  return nothingToCompare(baseline) ?? (proof ? null : NO_PROOF);
}

/** Above this, something from outside ended the command, or nobody can tell. 127 is a command that is not there. */
const endedByItself = (exit_code: number | null): exit_code is number =>
  exit_code !== null && ((exit_code > 0 && exit_code < 124) || exit_code === 127);

/**
 * What shows that the tests of the unchanged project do not work: they ran, ended by themselves, and none passed. Null
 * whenever this computer could be the reason, for example because of its time or its memory. Two such reports end the
 * job for everybody, so in doubt it is this computer.
 */
export function failedAlready(
  profile: TestProfile,
  { result, commands }: Pick<SuiteOutcome, 'result' | 'commands'>,
): string | null {
  if (profile === 'custom') {
    const tests = commands.filter(({ kind }) => kind === 'test');
    const judged = tests.length > 0 ? tests : commands;
    if (!judged.every((entry) => entry.outcome === 'fail' && endedByItself(entry.exit_code))) return null;
    return judged.map(({ run, exit_code }) => `"${run}" ended with exit code ${exit_code}`).join(', ');
  }
  const { passed, failed, failed_tests, exit_code } = result;
  if (passed > 0 || failed === 0 || !endedByItself(exit_code) || nothingToCompare(result) !== null)
    return null;
  return `${failed === 1 ? 'the only test fails' : `all ${failed} tests fail`}, for example: ${failed_tests.slice(0, 3).join(', ')}`;
}

/** What passed before has to pass with the change. Anything else is not the fault of the change. */
const commandProblems = (commands: readonly CommandResult[]): string[] =>
  commands
    .filter(({ baseline, candidate }) => baseline === 'pass' && candidate !== 'pass')
    .map(({ run, candidate }) =>
      candidate === 'timeout'
        ? `"${run}" passed before the change and does not finish in time with it`
        : `"${run}" passed before the change and fails with it`,
    );

const testsPassBefore = (commands: readonly Pick<CommandResult, 'kind' | 'baseline'>[]): boolean =>
  commands.some(({ kind, baseline }) => kind === 'test' && baseline === 'pass');

function candidateProblems(baseline: SuiteResult, candidate: SuiteResult): string[] {
  const problems: string[] = [];
  const known = new Set(baseline.failed_tests);
  const broken = candidate.failed_tests.filter((name) => !known.has(name));
  if (candidate.timed_out) problems.push('the tests did not finish in time');
  if (broken.length > 0)
    problems.push(`${broken.length} new failing tests, for example: ${broken.slice(0, 3).join(', ')}`);
  // One name can stand for several tests, so the count matters as well.
  else if (candidate.failed > baseline.failed)
    problems.push(`${candidate.failed} tests fail, ${baseline.failed} did before the change`);
  problems.push(...contradictions('the test run', candidate));
  if (candidate.passed === 0) problems.push('no test passed');
  if (candidate.passed < baseline.passed)
    problems.push(`${candidate.passed} tests pass, ${baseline.passed} did before the change`);
  if (candidate.skipped > baseline.skipped)
    problems.push(`${candidate.skipped} tests are skipped, ${baseline.skipped} were before the change`);
  return problems;
}

/** The gate only knows yes or no. An author has to hear whether the new tests ran at all without the fix. */
function showsTheBug(run: TestRun): SuiteVerdict['issue_reproduced'] {
  const { profile, baseline, tests_only: without, commands = [] } = run;
  const tried =
    profile === 'custom'
      ? commands.some(
          ({ kind, baseline, tests_only }) =>
            kind === 'test' && baseline === 'pass' && tests_only !== null && tests_only !== 'timeout',
        )
      : baseline && without && !without.timed_out && contradictions('', without).length === 0;
  if (!tried) return 'not_attempted';
  return provesFix(run) ? 'yes' : 'no';
}
