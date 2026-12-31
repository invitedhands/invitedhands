import {
  POLICY_PATH,
  type Policy,
  PolicySchema,
  parsePolicy,
  type RepoRef,
  type TaskType,
} from '@invitedhands/protocol';
import type { OwnLimits } from './types.ts';

/** The settings for a maintainer's own AI: what they wrote for everybody, without the limits that are for volunteers. */

const USUAL_GUIDELINES = ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md'];

interface OwnTask {
  repository: RepoRef;
  /** Null for a pull request. */
  type: TaskType | null;
  /** The person chose to run tests on this computer. */
  run_tests: boolean;
  limits: Pick<OwnLimits, 'files' | 'lines'>;
  has_file: (path: string) => boolean;
}

/** `text`: the project's own file on its main branch, or null. Returns why it cannot be used, for the person. */
export async function ownPolicy(text: string | null, task: OwnTask): Promise<Policy | { problem: string }> {
  const { repository, type, run_tests, limits, has_file } = task;
  const read = await parsePolicy(text);
  // It says which files are off limits, so work without it could touch them.
  if (!read.ok && read.reason !== 'missing') return { problem: read.problems[0] ?? 'it cannot be read' };
  const policy = read.ok
    ? read.policy
    : PolicySchema.parse({ version: 1, enabled: true, guidelines: USUAL_GUIDELINES.filter(has_file) });
  const tests = type !== null && run_tests && policy.quality.test_profile !== 'docs-only';
  const adapted = PolicySchema.safeParse({
    ...policy,
    enabled: true,
    tasks: { ...policy.tasks, types: type === null ? [] : [type] },
    changes: {
      ...policy.changes,
      ...{ allowed_paths: ['**'], max_files: limits.files, max_diff_lines: limits.lines },
    },
    quality: {
      ...policy.quality,
      require_independent_test_run: tests,
      // The runner gives the reading with both questions only to somebody whom the project names.
      trusted_reviewers: policy.quality.trusted_reviewers ?? [repository.owner],
    },
    checks: policy.checks ?? {},
  });
  return adapted.success
    ? adapted.data
    : { problem: adapted.error.issues[0]?.message ?? 'it cannot be used' };
}

export const whyBroken = (problem = 'it cannot be read'): string =>
  `The file ${POLICY_PATH} of your project has a mistake, so nobody can tell which files are off limits: ${problem}. Repair it first, or take the file away.`;

export const NO_TESTS_NAMED =
  'Your project names no tests that can run here, so nothing is tested on this computer.';
