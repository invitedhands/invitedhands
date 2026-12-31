import { globProblem, type Policy, PolicySchema } from '@invitedhands/protocol';
import type { Limits } from './contract.ts';

/** Combines a policy with another rule so that the result is never looser than either of them. */

/**
 * The part of `own` that surely lies inside `other`. Globs that cannot be compared with certainty are left out:
 * a missing allowed path costs a contribution, a wrong one breaks a promise.
 */
export function intersectGlobs(own: readonly string[], other: readonly string[]): string[] {
  const result = new Set<string>();
  for (const a of own) {
    for (const b of other) {
      const both = intersectPair(a, b) ?? intersectPair(b, a);
      if (both !== null && globProblem(both) === null) result.add(both);
    }
  }
  return [...result];
}

function intersectPair(a: string, b: string): string | null {
  if (a === '**' || a.toLowerCase() === b.toLowerCase()) return b;
  const base = a.endsWith('/**') ? a.slice(0, -2) : null;
  if (base === null || /[*?]/.test(base)) return null;
  if (b.toLowerCase().startsWith(base.toLowerCase())) return b;
  // `**/x` limited to `docs/` is exactly `docs/**/x`.
  return b.startsWith('**/') ? `${base}${b}` : null;
}

const least = (a: number, b: number | undefined): number => (b === undefined ? a : Math.min(a, b));
const union = (a: string[], b: string[] | undefined): string[] => [...new Set([...a, ...(b ?? [])])];

/** Null result means the two rules leave nothing that satisfies both; `problem` says what clashed. */
export function tighten(
  policy: Policy,
  limits: Limits,
): { policy: Policy; problem: null } | { policy: null; problem: string } {
  const none = (problem: string) => ({ policy: null, problem });
  const types = policy.tasks.types.filter((type) => limits.types?.includes(type) ?? true);
  // A project that only wants plans names no types itself, and that is no clash.
  if (types.length === 0 && policy.tasks.types.length > 0)
    return none(`it accepts only ${limits.types?.join(', ') || 'nothing'}`);
  const paths = limits.allowed_paths
    ? intersectGlobs(policy.changes.allowed_paths, limits.allowed_paths)
    : policy.changes.allowed_paths;
  if (paths.length === 0)
    return none('its allowed paths have nothing in common with the other allowed paths');
  const signOff = policy.submission.sign_off;
  if (limits.sign_off && signOff !== 'none' && signOff !== limits.sign_off)
    return none(`it asks for ${limits.sign_off} and the other policy asks for ${signOff}`);
  if (limits.max_active === 0 || limits.max_files === 0 || limits.max_diff_lines === 0)
    return none('it sets a limit of 0');

  const merged = PolicySchema.safeParse({
    ...policy,
    tasks: {
      ...policy.tasks,
      types,
      max_active: least(policy.tasks.max_active, limits.max_active),
      excluded_labels: union(policy.tasks.excluded_labels, limits.excluded_labels),
    },
    changes: {
      ...policy.changes,
      max_files: least(policy.changes.max_files, limits.max_files),
      max_diff_lines: least(policy.changes.max_diff_lines, limits.max_diff_lines),
      allowed_paths: paths,
      protected_paths: union(policy.changes.protected_paths, limits.protected_paths),
    },
    submission: { ...policy.submission, sign_off: limits.sign_off ?? signOff },
  });
  // The usual cause is a combined list that is too long. Dropping entries would unprotect paths.
  if (!merged.success) return none('the combined rules do not fit in one policy');
  return { policy: merged.data, problem: null };
}
