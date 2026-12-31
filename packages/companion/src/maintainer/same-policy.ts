import type { Policy, TaskType } from '@invitedhands/protocol';
import { safe } from '../terminal.ts';
import { kindLabel } from './labels.ts';

/**
 * What means a yes is decided by the policy on GitHub, because volunteers and the board read it there. The one on
 * this computer can be older, or changed and not sent yet. Then a label that we put on for the kind of work could be an
 * approval, although we said that nobody starts yet.
 */

const lower = (names: readonly (string | number)[]): string[] =>
  [...new Set(names.map((name) => String(name).toLowerCase()))].sort();
const sameNames = (a: readonly (string | number)[], b: readonly (string | number)[]): boolean =>
  lower(a).join('\n') === lower(b).join('\n');
const named = (names: readonly string[], none: string): string =>
  names.length === 0 ? none : names.map((name) => `"${safe(name, 60)}"`).join(', ');

const otherLabels = ({ checks, plans }: Policy): string[] => [
  ...(checks?.eligible_labels ?? []),
  ...(plans?.eligible_labels ?? []),
];

/** One line for everything that means a yes on GitHub and not here, or the other way round. Empty when both agree. */
export function otherApprovals(here: Policy, there: Policy, kinds: readonly TaskType[]): string[] {
  const line = (what: string, on_github: string, in_folder: string): string =>
    `${what}: ${on_github} on GitHub, ${in_folder} in this folder`;
  const [ours, theirs] = [here.tasks, there.tasks];
  const numbers = (issues: readonly number[]): string =>
    issues.length === 0 ? 'none' : issues.map((number) => `#${number}`).join(', ');
  const known = lower(otherLabels(here));
  const unknown = otherLabels(there).filter((label) => !known.includes(label.toLowerCase()));
  return [
    ...(sameNames(ours.eligible_labels, theirs.eligible_labels)
      ? []
      : [
          line(
            'The label that approves an issue',
            named(theirs.eligible_labels, 'none'),
            named(ours.eligible_labels, 'none'),
          ),
        ]),
    ...(sameNames(ours.approvers, theirs.approvers)
      ? []
      : [
          line(
            'Whose label counts',
            named(theirs.approvers, 'everybody who can put labels on'),
            named(ours.approvers, 'everybody who can put labels on'),
          ),
        ]),
    ...(sameNames(ours.eligible_issues, theirs.eligible_issues)
      ? []
      : [line('Issues approved by number', numbers(theirs.eligible_issues), numbers(ours.eligible_issues))]),
    // Only this direction can do harm. A new line that is not on GitHub yet counts for nobody.
    ...(unknown.length > 0
      ? [`A label that asks for a check or a plan on GitHub and not in this folder: ${named(unknown, '')}`]
      : []),
    ...[...new Set(kinds)].flatMap((kind) => {
      const [theirKind, ourKind] = [kindLabel(there, kind), kindLabel(here, kind)];
      return theirKind?.toLowerCase() === ourKind?.toLowerCase()
        ? []
        : [
            line(
              `The label for the kind of work "${kind}"`,
              named(theirKind === null ? [] : [theirKind], 'none'),
              named(ourKind === null ? [] : [ourKind], 'none'),
            ),
          ];
    }),
  ];
}
