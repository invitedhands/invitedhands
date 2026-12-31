import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import { valuesOf } from './edit.ts';
import { infoOf } from './settings.ts';
import type { Decision, PolicyDraft, Source, Survey } from './types.ts';

/**
 * A project can have a policy about AI in its own words. Software cannot tell a ban from a welcome in it, so no work starts
 * there outside the preview until the maintainer names that file under `guidelines`. That opens the project, and
 * therefore only the maintainer can do it, as the answer to a question of its own.
 */

/** Room in `guidelines` that nothing else may take, or a yes would be refused. */
export const guidelineRoom = (policies: number): number => 10 - policies;

const WHY =
  'Software cannot tell a ban from a welcome in this file. Until you say yes, no work starts that could become a pull request.';
const BAN =
  'Your assistant reads this line as a ban on contributions made with AI. Say yes only if the help that you invite here is an exception.';

/** What an assistant said about the file: that it forbids such work, or why the file fits. */
export type Said = { forbids: Source } | Pick<Decision, 'reason' | 'source'>;

export function aboutWrittenPolicy(path: string, draft: PolicyDraft, said?: Said): Decision {
  const own = said && !('forbids' in said) ? said : null;
  return {
    setting: 'guidelines',
    value: path,
    now: valuesOf(draft, 'guidelines'),
    question: infoOf('guidelines').question!,
    by: said ? 'assistant' : 'files',
    reason: said && !own ? BAN : own?.reason ? `${WHY} Your assistant says: ${own.reason}` : WHY,
    source: said && 'forbids' in said ? said.forbids : (own?.source ?? null),
  };
}

/** What only the maintainer can decide although no assistant was asked. Ask this again as long as it is open. */
export const foundDecisions = ({ documents }: Survey, draft: PolicyDraft): Decision[] =>
  documents
    .filter(({ path, kind }) => kind === 'ai_policy' && !valuesOf(draft, 'guidelines').includes(path))
    .map(({ path }) => aboutWrittenPolicy(path, draft));

export const writtenPolicies = (has: (path: string) => boolean): string[] => PROSE_FILES.filter(has);
