import { type ProjectFiles, sourceAt, type Tree } from './files.ts';
import type { DocumentKind, Survey } from './types.ts';
import { writtenPolicies } from './written-policy.ts';

/** The pages in which a project tells people how to work with it. */

const MOST_DOCUMENTS = 60;

const DOCUMENTS: [DocumentKind, RegExp][] = [
  [
    'contributing',
    /^(?:\.github\/|docs\/)?(?:contributing|hacking|development|developing)(?:\.(?:md|rst|adoc|txt))?$/i,
  ],
  ['pull_request_template', /^(?:\.github\/|docs\/)?pull_request_template(?:\.md|\/[^/]+\.md)$/i],
  ['issue_template', /^\.github\/issue_template(?:\.md|\/[^/]+\.(?:md|ya?ml))$/i],
  ['code_owners', /^(?:\.github\/|docs\/)?CODEOWNERS$/],
  [
    'style_guide',
    /^(?:\.github\/|docs\/(?:[\w-]+\/)?)?(?:style|style[-_]?guide|coding[-_]?(?:style|standards|guidelines)|conventions)\.(?:md|rst|adoc|txt)$/i,
  ],
  ['architecture', /^(?:docs\/)?(?:architecture|design)\.(?:md|rst|adoc|txt)$/i],
  [
    'agent_instructions',
    /^(?:AGENTS|CLAUDE|GEMINI)\.md$|^\.github\/copilot-instructions\.md$|^\.cursorrules$|^\.cursor\/rules\/[^/]+$|^\.windsurfrules$/,
  ],
  ['security_policy', /^(?:\.github\/|docs\/)?security\.(?:md|rst|txt)$/i],
  ['readme', /^readme(?:\.(?:md|rst|adoc|txt))?$/i],
];

const RULES = new Set<DocumentKind>([
  'contributing',
  'pull_request_template',
  'style_guide',
  'agent_instructions',
  'readme',
]);
/** Folders in which GitHub, too, looks for such pages. Further down stand posts and translations. */
const TOP = /^(?:\.github\/|docs\/)?(?:[^/]+|pull_request_template\/[^/]+|\.cursor\/rules\/[^/]+)$/i;

/** Whether projects tell others in this page how to work with them. Any other page may come from a stranger. */
export const hasRules = (path: string): boolean =>
  TOP.test(path) &&
  (writtenPolicies((name) => name === path).length > 0 ||
    DOCUMENTS.some(
      ([kind, pattern]) =>
        RULES.has(kind) && (pattern.test(path) || pattern.test(path.slice(path.lastIndexOf('/') + 1))),
    ));

export function findDocuments(files: ProjectFiles, tree: Tree): Survey['documents'] {
  const found = DOCUMENTS.flatMap(([kind, pattern]) =>
    tree.files.filter((path) => pattern.test(path) && files.lines(path)).map((path) => ({ path, kind })),
  );
  // Also one that cannot be read here still closes the project.
  const policies = writtenPolicies((path) => files.has(path)).map((path) => ({
    path,
    kind: 'ai_policy' as const,
  }));
  return [...policies, ...found].slice(0, MOST_DOCUMENTS);
}

const SIGN_OFF: ['dco' | 'cla', RegExp][] = [
  ['dco', /\bdeveloper certificate of origin\b|\bsigned-off-by\b|\bgit commit (?:-s|--signoff)\b|\bDCO\b/i],
  ['cla', /\bcontributor licen[cs]e agreement\b|\bCLA\b/],
];
export const DENIED = /\b(?:no|not|never|without|don't|doesn't|isn't|aren't|neither|nor)\b/i;

/** Other pages may talk about sign-offs without asking for one. */
const ASKS_PEOPLE = new Set<DocumentKind>(['contributing', 'pull_request_template', 'readme']);

export function signOff(files: ProjectFiles, documents: Survey['documents']): Survey['sign_off'] {
  const asking = documents.filter(({ kind }) => ASKS_PEOPLE.has(kind)).map(({ path }) => path);
  const paths = [...asking, '.github/dco.yml'];
  for (const [kind, pattern] of SIGN_OFF) {
    for (const path of paths) {
      for (const [index, line] of (files.lines(path) ?? []).entries()) {
        const text = line.slice(0, 2000);
        const source =
          pattern.test(text) && !DENIED.test(text) ? sourceAt(path, files.lines(path)!, index + 1) : null;
        if (source) return { kind, source };
      }
    }
  }
  const dco = files.lines('.github/dco.yml');
  const source = dco && sourceAt('.github/dco.yml', dco, 1);
  return source ? { kind: 'dco', source } : null;
}
