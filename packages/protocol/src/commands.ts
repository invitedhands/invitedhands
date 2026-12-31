import type { CommandResult, SuiteResult } from './attestation.ts';
import { type CommandFiles, countBuilds, filesOf, loadsFile, useOfFile } from './command-files.ts';
import { isTestPath } from './paths.ts';
import type { PlannedCommand, Policy } from './policy.ts';
import { redactSecrets } from './secrets.ts';

/** The maintainer's own commands: which files they run, and what their results add up to. */

/** The maintainer's own commands in the order in which they run, and in which evidence lists them. */
export function plannedCommands({ test_plan: plan }: Policy): PlannedCommand[] {
  return [
    ...(plan?.tests ?? []).map((run) => ({ kind: 'test' as const, run })),
    ...(plan?.checks ?? []).map((run) => ({ kind: 'check' as const, run })),
  ];
}

interface RunFiles extends CommandFiles {
  kind: 'prepare' | PlannedCommand['kind'];
  run: string;
}

const known = new WeakMap<Policy, RunFiles[]>();

/** Reading the commands is slow and the same for every file of a change, so it is done once for each policy. */
function runFiles(policy: Policy): RunFiles[] {
  let commands = known.get(policy);
  if (!commands) {
    commands = [
      ...(policy.test_plan?.prepare ?? []).map((run) => ({ kind: 'prepare' as const, run })),
      ...plannedCommands(policy),
    ].map((command) => ({ ...command, ...filesOf(command.run) }));
    countBuilds(
      commands,
      commands.filter(({ kind }) => kind === 'check'),
    );
    known.set(policy, commands);
  }
  return commands;
}

const SCRIPT = /\.(?:sh|bash|bat|cmd|ps1)$/i;
/** A test by its own name, not only by its folder: `test/run.js` lies among the tests and is what runs them. */
const TEST_NAME = /[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i;
const RUNS_TESTS = /(?:^|[/._-])(?:run|runner|all|suite)[._-][^/]*$/i;

/**
 * The first command of the maintainer that runs this file, or null. A change to such a file could turn the command
 * into one that always succeeds. A test that a command names is the exception: contributors are supposed to add to it.
 * A module that the command loads with an option such as `--require` is no such test.
 */
export function commandRunning(policy: Policy, path: string): string | null {
  const contributed = isTestPath(path) && !SCRIPT.test(path);
  const isTest = contributed && TEST_NAME.test(path) && !RUNS_TESTS.test(path);
  const found = runFiles(policy).find((command) => {
    const loaded = loadsFile(command, path);
    if (command.kind === 'test' && isTest && !loaded) return false;
    const use = useOfFile(command, path);
    if (use === 'made of it') return command.kind === 'check';
    return use === 'named' || (use === 'one of many' && !(command.kind === 'test' && contributed && !loaded));
  });
  return found?.run ?? null;
}

/** With the profile `custom` the results count commands, so they follow from the outcomes of the commands. */
export function commandTotals(
  commands: readonly CommandResult[],
  version: 'baseline' | 'tests_only' | 'candidate',
): Pick<SuiteResult, 'passed' | 'failed' | 'skipped' | 'failed_tests'> {
  const failed_tests = commands
    .filter((entry) => entry[version] !== 'pass')
    .map((entry) => redactSecrets(entry.run));
  const failed = failed_tests.length;
  return { passed: commands.length - failed, failed, skipped: 0, failed_tests };
}
