import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import {
  type Feature,
  featuresOf,
  needsPerson,
  PLATFORM_LIMITS,
  type Policy,
  type PolicyResult,
} from '@invitedhands/protocol';
import type { Folder } from '../discovery/folder.ts';
import { safe } from '../terminal.ts';
import { policyWarnings } from './check.ts';
import { BY_HAND_ONLY } from './describe.ts';

/** A project that nobody has, for rules that never look at these things. */
export const SOMEWHERE = {
  ...{ owner: 'owner', name: 'name', is_public: true, is_archived: false, is_disabled: false },
  ...{ is_fork: false, accepts_outside_pull_requests: true, default_branch: 'main', head: '0'.repeat(40) },
  license_spdx: null,
};
const MOST = 3;
const HELP = new Set<Feature>(['work', 'checks', 'plans']);

/**
 * A project can have rules about AI in the files of other tools as well, and the strictest one applies. This reads
 * them exactly as the board does, so that a maintainer hears before publishing what they mean for the help.
 */
async function otherRules(policy: Policy, text: string, folder: Folder): Promise<string[]> {
  // A project that only wants to be protected asks nobody for work.
  if (!featuresOf(policy).some((feature) => HELP.has(feature))) return [];
  const { repositoryFiles, resolveConsent } = await import('@invitedhands/interop');
  const files: Record<string, string | null> = {};
  for (const path of repositoryFiles()) {
    const found = folder.read(path, PLATFORM_LIMITS.policyBytes);
    if (found.ok) files[path] = found.text;
    else if (found.reason === 'missing') files[path] = null;
  }
  const native: PolicyResult = { ok: true, policy, digest: '' };
  const consent = await resolveConsent(files, { ...SOMEWHERE, policy_text: text }, native);
  if (consent.status === 'refused')
    return consent.reasons
      .slice(0, MOST)
      .map(({ reason }) => `No work can start here, because of another file about AI: ${safe(reason, 300)}`);
  // Of a preview nothing is submitted, so nobody has to confirm anything.
  if (consent.status !== 'authorized' || policy.submission.mode === 'preview') return [];
  // Our own file says it already, and a policy in plain words has a warning of its own.
  const unnamed = PROSE_FILES.some((path) => files[path] && !policy.guidelines.includes(path));
  if (unnamed || needsPerson(policy, [])) return [];
  const asked = consent.conditions.flatMap((condition) =>
    condition.kind === 'sponsor_confirms' && condition.types.some((type) => policy.tasks.types.includes(type))
      ? [condition.statement]
      : [],
  );
  const statements = [...new Set(asked)];
  if (!needsPerson(consent.policy, statements)) return [];
  const [first] = statements;
  return [
    `Another file about AI in this project wants a person ${first ? `who confirms this about each change: "${safe(first, 300)}"${statements.length > 1 ? `, and ${statements.length - 1} more` : ''}` : 'who signs each change'}. ${BY_HAND_ONLY}`,
  ];
}

export const allWarnings = async (policy: Policy, text: string, folder: Folder): Promise<string[]> => [
  ...policyWarnings(policy, folder),
  ...(await otherRules(policy, text, folder)),
];
