import {
  CLAIM_WORDS,
  DEFAULT_CHECK_LABEL,
  DEFAULT_LABEL,
  type Policy,
  type TaskType,
} from '@invitedhands/protocol';
import type { PlanIssue } from './plan-editor.ts';

/** Names that every new project on GitHub has already, as far as there is one. */
const COMMON: Record<TaskType, string> = {
  bugfix: 'bug',
  documentation: 'documentation',
  tests: 'tests',
  improvement: 'enhancement',
};

/** Says what kind of work an issue is. Null when the project accepts only one kind, because then nobody has to ask. */
export const kindLabel = (policy: Policy, kind: TaskType): string | null =>
  policy.tasks.types.length > 1 ? (policy.tasks.type_labels?.[kind]?.[0] ?? COMMON[kind]) : null;

/** The approval. Only a person puts it on, on GitHub. */
export const approvalLabel = (policy: Policy): string => policy.tasks.eligible_labels[0] ?? DEFAULT_LABEL;

/**
 * Who stops at an issue has never heard of us, and has to learn from the label alone that they come first. GitHub shows
 * this sentence next to it and takes at most 100 characters.
 */
export const LABEL_SAYS = `AI of volunteers may do this. People go first: just comment "${CLAIM_WORDS}"`;

/** Everything in this project that a person says yes with. No program of ours may ever put one of these on. */
export function isApproval(policy: Policy, label: string): boolean {
  const { tasks, checks, plans } = policy;
  const all = [
    DEFAULT_LABEL,
    ...tasks.eligible_labels,
    ...(checks?.eligible_labels ?? []),
    ...(plans?.eligible_labels ?? []),
  ];
  return all.some((name) => name.toLowerCase() === label.toLowerCase());
}

/** For an issue that this program writes. Null for the maintainer's own part, and when the name also says yes to something here. */
export function kindFor(policy: Policy, part: PlanIssue['part']): string | null {
  const kind = part.by === 'volunteer' ? kindLabel(policy, part.type) : null;
  return kind !== null && isApproval(policy, kind) ? null : kind;
}

/** The public board searches GitHub for these two labels. A project with others, or without any, has to be registered. */
export const isFoundByLabel = ({ tasks, checks }: Policy): boolean =>
  (tasks.types.length > 0 && tasks.eligible_labels.includes(DEFAULT_LABEL)) ||
  (checks?.pull_requests === 'labelled' && checks.eligible_labels.includes(DEFAULT_CHECK_LABEL));
