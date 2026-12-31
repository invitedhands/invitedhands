import type { RepoRef, TaskType } from '@invitedhands/protocol';
import { dayInWords, monthInWords } from '../terminal.ts';
import type { FoundNeed, Need } from './needs.ts';

/**
 * Fixed texts for what companies look for in a project, because of the Cyber Resilience Act of the EU. A maintainer reads
 * and saves them. Three limits stand above everything else: no text says that a project complies, none asks anybody to
 * describe a hole that is still open, and none promises more than the maintainer said.
 */

/** Where people write to the maintainers in private. It opens only after the maintainer switched private reports on. */
export const privateReports = ({ owner, name }: RepoRef): string =>
  `https://github.com/${owner}/${name}/security/advisories/new`;

/** Where a reader finds the rest. Null for what the project does not have. */
export interface SecurityLinks {
  repairs: string | null;
  changes: string | null;
  components: string | null;
}

/** Only what was found. For a `SUPPORT.md` that is saved together with this page, use `fileLink(repo, 'SUPPORT.md')`. */
export function securityLinks(repo: RepoRef, points: readonly FoundNeed[]): SecurityLinks {
  const link = (wanted: Need): string | null => {
    const found = points.find(({ need, state }) => need === wanted && state === 'there');
    if (!found) return null;
    if (found.source) return fileLink(repo, found.source.path);
    return wanted === 'changes' ? `https://github.com/${repo.owner}/${repo.name}/releases` : null;
  };
  return { repairs: link('repairs'), changes: link('changes'), components: link('components') };
}
/** `HEAD` is the main branch, whatever its name is. */
export const fileLink = ({ owner, name }: RepoRef, path: string): string =>
  `https://github.com/${owner}/${name}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`;

export function securityText(repo: RepoRef, { repairs, changes, components }: SecurityLinks): string {
  const more = [
    ['How long versions get fixes', repairs],
    ['What changed', changes],
    ['What it is built from', components],
  ].flatMap(([title, link]) => (link ? [`- **${title}:** ${link}\n`] : []));
  return `# Security

Please do not report a security problem in public. Use this form, which only the maintainers can read:
${privateReports(repo)}

We answer as soon as we can. If you have a fix, add it there.
${more.length > 0 ? `\n${more.join('')}` : ''}`;
}

/**
 * `newest`: no date is promised. `until`: a promise for the one product that is named, and for nothing else.
 * `next_to_free`: people pay for it, and this project has a free version as well, which gets no such promise.
 */
export type Support =
  { kind: 'newest' } | { kind: 'until'; product: string; next_to_free: boolean; month: number; year: number };

const MOST_YEARS = 30;
const MOST_NAME = 80;

/** A problem is a sentence for the person who filled in the form. */
export function supportText(support: Support, today: Date): { text: string } | { problem: string } {
  if (support.kind === 'newest')
    return { text: '# Support\n\nOnly the newest version gets fixes. We promise no date.\n' };
  const { month, year, next_to_free } = support;
  const product = support.product.trim();
  if (product === '') return { problem: 'Write the name of what this promise is for.' };
  if (product.length > MOST_NAME || /[\p{C}*`<>[\]|\\]/u.test(product))
    return {
      problem: `This name is longer than ${MOST_NAME} letters, or has signs in it that change the page.`,
    };
  const exists = Number.isInteger(year) && Number.isInteger(month) && month >= 1 && month <= 12;
  const ahead = (year - today.getFullYear()) * 12 + (month - 1 - today.getMonth());
  if (!exists || ahead < 0 || ahead > MOST_YEARS * 12)
    return { problem: `This month is over, or more than ${MOST_YEARS} years away.` };
  const until = monthInWords(`${year}-${String(month).padStart(2, '0')}`);
  const promise = `security fixes at least until ${until}.`;
  return {
    text: next_to_free
      ? `# Support\n\n**${product}, the version that people pay for:** ${promise}\n\n**The free version in this project:** only the newest version gets fixes, and we promise no date.\n`
      : `# Support\n\n**${product}:** ${promise}\n`,
  };
}

const TO_FILL = ['(name or role)', '(names or roles)'];
/** Stands above the text while the person changes it. */
export const RULES_NOTE =
  'Delete each line that you do not really do. A rule that nobody follows is worse than none.';

/** For an organisation, for the file `SECURITY-RULES.md`. Nobody can save it as it is. */
export function rulesText(repo: RepoRef, today: Date): string {
  const day = dayInWords(today.getTime());
  return `# How we handle security

- **Responsible:** ${TO_FILL[0]}
- **Date:** ${day}

What we do:

- Everybody can report a security hole in private: ${privateReports(repo)}
- ${TO_FILL[1]} read these reports.
- We answer, fix it in the newest version, and write down what we did.
- We tell everybody about a fixed hole after the fix is out, never before.
- If the hole is in a part that comes from another project, we tell that project.
- Another person reads each change before it is released.
- Everybody who works on it may also tell the authorities about a hole (Article 15 of the Cyber Resilience Act). We help with that.
`;
}

/** Why it cannot be saved yet, as a sentence, or null. */
export function rulesProblem(text: string): string | null {
  if (text.trim() === '') return 'The page is empty.';
  const left = TO_FILL.filter((words) => text.includes(words)).map((words) => `"${words}"`);
  return left.length > 0 ? `Write who it is, in place of ${left.join(' and ')}.` : null;
}

/** What volunteers can do, because it needs somebody who reads the code. */
export type CraHelp = 'tests' | 'setup' | 'removal';

export interface CraIssue {
  title: string;
  what: string;
  why: string;
  criteria: string[];
  kind: TaskType;
}

const WHY =
  'Companies that build on this project will be asked about it, because of a law of the EU (the Cyber Resilience Act).';
const NEW_PAGE =
  'Read the code and write only what is true for this project, no general advice. Put the page where the other documentation is, or into `docs/`.';
/** Issues and pull requests are public. Even "something was left out" would tell attackers where to look. */
const NOT_IN_PUBLIC = 'and do not mention it in public. Write it only in the private part of your answer.';

/**
 * The others can make a volunteer's AI find a hole, and the answer of an author has no private part yet. Until it has
 * one, nobody is offered them.
 */
export const OFFERED_ISSUES: readonly CraHelp[] = ['removal'];

/** A maintainer reads each of them on GitHub and approves it there, like any other request. */
export const CRA_ISSUES: Readonly<Record<CraHelp, CraIssue>> = {
  tests: {
    title: 'Write tests for important parts that have none',
    what: `Find the parts that people rely on most and that no test covers, and write tests for them. Change only tests.\n\nIf a test shows that something does not work today, leave that test out, ${NOT_IN_PUBLIC}`,
    why: WHY,
    criteria: [
      'At least three things that no test covered before are covered now.',
      'At least one new test uses an empty input, one an input that is far too large, and one an input in the wrong form.',
      'Each new test would fail if somebody removed the behaviour that it is about.',
      'The usual test command of the project runs the new tests.',
      'Only test files are changed.',
    ],
    kind: 'tests',
  },
  setup: {
    title: 'Describe how to set this project up safely',
    what: `Write a page about setting this project up so that it is safe from the first start. ${NEW_PAGE}\n\nIf you find something that cannot be set up safely today, leave it out, ${NOT_IN_PUBLIC}`,
    why: WHY,
    criteria: [
      'The page names each setting that decides who can reach the program, who may do what, and where data is kept, with the value that it has when nobody changes it.',
      'For each of these settings it says which value is the careful one.',
      'It says which ports, folders and permissions the program needs, or that it needs none.',
      'Every setting, command and file that it names exists in this project.',
      'The README links to the page.',
    ],
    kind: 'documentation',
  },
  removal: {
    title: 'Describe how to update this project and how to remove it',
    what: `Write a page about updating this project, and about removing it together with everything that it stored. ${NEW_PAGE}`,
    why: WHY,
    criteria: [
      'The page says how to see which version is installed, and how to change to a newer one.',
      'It says how to go back when an update does not work, or that this is not possible.',
      'It names each place where the program keeps data, settings or logs, also outside of its own folder, or says that there is none.',
      'It says how to remove the program and all of these.',
      'Every command and file that it names exists in this project.',
      'The README links to the page.',
    ],
    kind: 'documentation',
  },
};
