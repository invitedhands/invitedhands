import type { PlanProblem, PlanRules, PlanSentence } from '@invitedhands/interop/assistant';
import { foldName, type PlanFault, type Policy, planFaults, URI } from '@invitedhands/protocol';
import { readPlan } from '../../maintainer/plan-editor.ts';

/**
 * The rules for a plan, for an assistant that hands one in. It hears a fixed sentence and a number for the part, because
 * the names in a plan can come from a stranger.
 */

const SENTENCES: Record<PlanFault['code'], PlanSentence> = {
  too_long: 'plan_too_long',
  same_id: 'plan_same_id',
  unknown_part: 'plan_unknown_part',
  circle: 'plan_circle',
  no_last_part: 'plan_no_last_part',
  sensitive: 'plan_sensitive',
  criteria_unreadable: 'plan_criteria',
  type_not_accepted: 'plan_type',
  too_many_files: 'plan_files',
  path_not_allowed: 'plan_protected',
  not_this_type: 'plan_wrong_type',
  no_test_named: 'plan_no_test',
  same_file: 'plan_shared',
};

const folded = (path: string): string => foldName(path.replace(/\/$/, ''));

export const planRules = (policy: Policy): PlanRules => ({
  read(given) {
    if (typeof given !== 'object' || given === null) return null;
    const plan = readPlan({ ...given, schema: URI.plan });
    return Array.isArray(plan) ? null : plan;
  },
  problems: (plan) =>
    planFaults(plan, policy).map(({ code, part, other, place }): PlanProblem => {
      const numberOf = (id: string | undefined): number => plan.parts.findIndex((one) => one.id === id) + 1;
      const number = numberOf(part);
      const files = plan.parts[number - 1]?.touches ?? [];
      // Two parts can meet in a folder, and then neither of them has to name it exactly like that.
      const touches =
        place === undefined
          ? 0
          : files.findIndex((path) => `${folded(path)}/`.startsWith(`${folded(place)}/`)) + 1;
      return {
        part: number || null,
        ...(touches > 0 ? { touches } : {}),
        sentence: SENTENCES[code],
        ...(code === 'too_many_files'
          ? { numbers: { files: files.length, most: policy.changes.max_files } }
          : {}),
        ...(code === 'same_file' ? { numbers: { other: numberOf(other) } } : {}),
      };
    }),
});
