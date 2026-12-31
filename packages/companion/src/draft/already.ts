import { checkPath, PolicySchema, TYPE_LABELS } from '@invitedhands/protocol';

/** What applies to every project anyway. A policy file does not repeat it, so a maintainer reads only what is special. */

/** A policy file that says nothing but yes. */
export const NOTHING_EXTRA = PolicySchema.parse({ version: 1, enabled: true });

/** True when everything this pattern stands for is protected without it. */
export function alwaysProtected(glob: string): boolean {
  const sample = glob.replaceAll('**', 'x').replaceAll(/[*?]/g, 'x');
  return [sample, `${sample}/x`].some((path) => {
    const verdict = checkPath(NOTHING_EXTRA, path);
    return !verdict.allowed && verdict.rule === 'platform';
  });
}

/** The protocol counts these only when no other label names the kind of work. An own line would take that away. */
const IMPROVEMENTS = new Set([
  ...['improvement', 'enhancement', 'feature', 'refactor', 'refactoring', 'performance', 'cleanup'],
]);

export const understoodAnyway = (label: string): boolean =>
  Object.hasOwn(TYPE_LABELS, label.toLowerCase()) || IMPROVEMENTS.has(label.toLowerCase());
