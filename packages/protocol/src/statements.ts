import type { Role } from './attestation.ts';
import type { TaskEnvelope } from './task.ts';

/**
 * What the security review also answers when a project switched `cra` on: the parts of Annex I of Regulation (EU)
 * 2024/2847 that a single change can break, in our own words. Each is only about the change, because a fault that was
 * there before must not stop good work. From the launch on, the list is part of the format and never changes: a
 * better one gets a value of its own for the setting.
 */
export const CRA_STATEMENTS: readonly string[] = [
  // Annex I, part I, point 2 (b)
  'The change makes no setting less safe for people who change nothing, and what it adds is safe from the start.',
  // (d)
  'Everything that asked for a login or a permission before still does, and everything new that needs one asks for it.',
  // (e), (g)
  'The change stores, sends and logs no private data or secret without protection, and collects no more than its purpose needs.',
  // (j)
  'The change opens no way in that its purpose does not need, and the note names each new one: an address, a port, a permission, a connection, a kind of input or a kind of stored data.',
  // (f), (h), (k). What nobody can promise after reading a change is asked as a search.
  'A search for broken and hostile input in the code that the change adds or touches found none that stops the project, uses it up or changes data unnoticed.',
  // (c), (l), (m)
  'The change neither removes nor weakens updates, the record of security events, or the way to delete data.',
  // Part II, point 1
  'Code that the change takes from elsewhere is named in the files where the project lists its components.',
];

/** The statements that a review of this change has to answer, in this order: those of the maintainer, then ours. */
export function statementsOf(
  { policy, type }: Pick<TaskEnvelope, 'policy' | 'type'>,
  role: Role,
): readonly string[] {
  // They are about changes. A plan has none yet, and each of its parts is checked against them later.
  if (type === 'plan') return [];
  // The last look covers everything the maintainer wrote. Our questions about the law were answered before.
  if (role === 'final')
    return [...(policy.review_checklist?.correctness ?? []), ...(policy.review_checklist?.security ?? [])];
  if (role !== 'correctness' && role !== 'security') return [];
  const own = policy.review_checklist?.[role] ?? [];
  return policy.cra && role === 'security' && type !== 'documentation' ? [...own, ...CRA_STATEMENTS] : own;
}
