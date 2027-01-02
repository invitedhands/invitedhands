import type { ApprovalFacts } from '@invitedhands/github';
import {
  BARE_FILE_NAMES,
  type Changeset,
  DEFAULT_PLAN_LABEL,
  endsInReport,
  type Finding,
  isAboutSecurity,
  isSerious,
  namesOtherFile,
  objection,
  oneLine,
  type Policy,
  type Predicate,
  type ReviewRole,
  shorten,
  type TaskEnvelope,
} from '@invitedhands/protocol';

/**
 * Flaws in code that is merged already, where everybody can use them until the maintainer has fixed them. A review is
 * about one change, and it can still come across such a flaw, or cover all parts of a goal. What an approval says is
 * public, and what an objection says goes to the author, who is a stranger. So the first may not name such a flaw, and
 * of the second everybody but the maintainer learns only that there is something, and never what.
 */

/** Which files a review is about, and what else its findings can mean. */
export interface Scope {
  /** The files that the change touches. */
  own: ReadonlySet<string>;
  /**
   * `whole`: all parts of a goal together, so whatever is not in these files is merged. `change`: only this change.
   * `plan`: a text about work to come, whose readers name files of the project to explain what they mean.
   */
  about: 'whole' | 'change' | 'plan';
  /** The signed statements are published whatever they say. */
  published: boolean;
}

export const scopeOf = ({ type, part }: TaskEnvelope, { files }: Pick<Changeset, 'files'>): Scope => ({
  own: new Set(files.map(({ path }) => path)),
  about: part?.last ? 'whole' : type === 'plan' ? 'plan' : 'change',
  published: endsInReport(type),
});

const PUBLIC =
  'an approval is public. Put it into `for_maintainer`, which only the maintainer reads. If it has to stop this change, object, and otherwise';
const NOT_A_NOTE = `names a flaw in a file that this change does not touch. Its code is merged already, and ${PUBLIC} leave it out`;
const NO_FILE = `names a flaw without a file. It could be in code that is merged already, and ${PUBLIC} name the file of this change that it is in`;

/** What looks like a file in a text by an assistant. "e.g." does, too, and then a sentence is only seen by fewer people. */
const BARE_NAMES: ReadonlySet<string> = new Set(BARE_FILE_NAMES);
const withoutPlace = (word: string): string => word.replace(/(:\d+(-\d+)?)*[.:!?]*$/, '');
/** Markdown for emphasis stands around a name and is no part of it. */
const withoutStars = (word: string): string =>
  withoutPlace(withoutPlace(word).replace(/^[*~]+|(?<![*~])[*~]+$/g, ''));
/** Underscores can be a part of a name, so they are only left out where the rest is a name that we know. */
const bareName = (word: string): string => withoutPlace(word.replace(/^_+|(?<!_)_+$/g, ''));
const filesIn = (text: string): string[] =>
  text
    .split(/[\s,;()"'`]+/)
    .map(withoutStars)
    .map((word) => (BARE_NAMES.has(bareName(word)) ? bareName(word) : word))
    .filter((word) => /[/\\]|\.\w/.test(word) || BARE_NAMES.has(word));

/**
 * Whether this is, or could be, about more than the change itself. "The other caller breaks" also names another file,
 * and the author has to read that. So outside of `whole` it depends on who says it, or on what kind of flaw it is.
 */
const isElsewhere =
  (role: Predicate['role'], { own, about, published }: Scope) =>
  ({ path, category }: Finding): boolean => {
    // Everybody reads a published report, so there the kind of flaw does not matter, or who saw it.
    const security =
      isAboutSecurity(category) ||
      (about !== 'plan' && (role === 'security' || (published && path !== null)));
    // Without a file nobody can tell, so what is about security counts as elsewhere.
    return path === null ? security : !own.has(path) && (security || about === 'whole');
  };

/** Whether the reviewer rejects this and the statement itself does not say why. */
export const rejectsWithoutReason = (predicate: Predicate): boolean =>
  objection(predicate) !== null && objection({ ...predicate, verdict: 'pass' }) === null;

/** A note on the checklist has no file of its own, so only the files that it names can tell. */
const isAboutOwn = (note: string, { own, about }: Scope): boolean => {
  const named = filesIn(note);
  return about !== 'whole' && named.length > 0 && named.every((path) => own.has(path));
};

/** The points of the checklist whose reason only the maintainer reads. Only the security review looks for flaws. */
const hiddenPoints = ({ checklist = [] }: Predicate, role: Predicate['role'], scope: Scope): number[] =>
  role === 'security' && scope.about !== 'plan'
    ? checklist.flatMap(({ holds, note }, index) =>
        holds === 'no' && !isAboutOwn(note, scope) ? [index] : [],
      )
    : [];

/** Stands where others can read it, instead of what a reviewer wrote next to an earlier problem or about how to go on. */
export const KNOWS_WHY = 'The maintainer knows why.';

/** For words that have no place and no kind. A plan names files of the project to explain what it means. */
const isAboutOther = (text: string, { own, about }: Scope): boolean =>
  about === 'whole' || (about === 'change' && namesOtherFile(text, [...own]));

/**
 * What a review says about the problems from before, and about how to go on, that only the maintainer reads. Whoever
 * writes the next version has to learn what breaks in other files, so there only the security review is asked about. And
 * the reason to ask the project stands on a list that everybody can read.
 */
const hiddenWords = (
  { earlier = [], next_step }: Predicate,
  role: Predicate['role'],
  scope: Scope,
): { answers: number[]; reason: boolean } => ({
  answers:
    role === 'security' ? earlier.flatMap(({ note }, at) => (isAboutOther(note, scope) ? [at] : [])) : [],
  reason:
    next_step !== undefined &&
    (role === 'security' || next_step.step === 'ask_project') &&
    isAboutOther(next_step.reason, scope),
});

function withoutWords(predicate: Predicate, role: Predicate['role'], scope: Scope): Predicate {
  const { answers, reason } = hiddenWords(predicate, role, scope);
  if (answers.length === 0 && !reason) return predicate;
  const { earlier, next_step } = predicate;
  return {
    ...predicate,
    ...(earlier && {
      earlier: earlier.map((one, at) => (answers.includes(at) ? { ...one, note: KNOWS_WHY } : one)),
    }),
    ...(next_step && reason && { next_step: { ...next_step, reason: KNOWS_WHY } }),
  };
}

const IN_AN_ANSWER =
  'names a file that this change does not touch, in what it says about an earlier problem. That could be a flaw in code that is merged already, and an approval is public. Leave the file out';

/** Why this statement cannot be accepted, or null. What does not object ends up in the public evidence. */
export function publicFlaw(predicate: Predicate, scope: Scope): string | null {
  if (objection(predicate) !== null) return null;
  const found = predicate.findings.filter(isElsewhere(predicate.role, scope));
  if (found.length > 0) return found.some(({ path }) => path !== null) ? NOT_A_NOTE : NO_FILE;
  const named =
    scope.about !== 'plan' &&
    (predicate.earlier ?? []).some(({ note }) => namesOtherFile(note, [...scope.own]));
  return named ? IN_AN_ANSWER : null;
}

const SAID_TWICE =
  'names a file again that you told only the maintainer about, and an approval is public. Leave that file out of its words';

/** Why an approval gives away what the same reviewer tells only the maintainer, or null. */
export function givesAway(predicate: Predicate, remarks: Finding[]): string | null {
  if (objection(predicate) !== null) return null;
  const { summary, findings, checklist = [], earlier = [] } = predicate;
  const notes = [...checklist, ...earlier].map(({ note }) => note);
  const said = [summary, ...findings.map((finding) => finding.summary), ...notes];
  const named = new Set(said.flatMap(filesIn).map(nameOf));
  return remarks.some(({ path }) => path !== null && named.has(nameOf(path))) ? SAID_TWICE : null;
}

const nameOf = (path: string): string => path.split(/[/\\]/).at(-1)!.toLowerCase();

/**
 * An objection as the author may read it, and everybody where the result is a public report. It objects just as much
 * as before. The same object when there is nothing to hide. `withheld`: the reviewer told the reason only to the
 * maintainer, and whoever reads this has to know that there is one.
 */
export function withoutTheRest(
  predicate: Predicate,
  role: Predicate['role'],
  scope: Scope,
  withheld = false,
): Predicate {
  if (role === 'implementer' || objection(predicate) === null) return predicate;
  const { findings, checklist } = predicate;
  const hidden = findings.filter(isElsewhere(role, scope));
  const points = hiddenPoints(predicate, role, scope);
  const rest = withoutWords(predicate, role, scope);
  if (withheld && hidden.length === 0)
    return { ...rest, findings: [instead({ severity: 'medium' }, scope), ...findings] };
  if (hidden.length + points.length === 0) return rest;
  return {
    ...rest,
    findings: [
      ...hidden
        .sort((a, b) => Number(isSerious(b)) - Number(isSerious(a)))
        .slice(0, 1)
        .map((finding) => instead(finding, scope)),
      ...findings.filter((finding) => !hidden.includes(finding)),
    ],
    ...(checklist && {
      checklist: checklist.map((entry, index) =>
        points.includes(index) ? { ...entry, note: 'the maintainer knows why' } : entry,
      ),
    }),
  };
}

const instead = (finding: Pick<Finding, 'severity'>, { about }: Scope): Finding => {
  const objects = `A reviewer has ${isSerious(finding) ? 'a serious' : 'an'} objection`;
  return {
    severity: finding.severity,
    category: 'other',
    path: null,
    line: null,
    summary:
      about === 'whole'
        ? `${objects} to all parts together, and the maintainer knows.`
        : `${objects} that names no file of this change. It may be about code that is merged already, so only the maintainer can read it.`,
  };
};

/** Whether this only says that there is an objection which the maintainer reads. Nobody else can do anything about it. */
export const isPlaceholder = ({ path, summary }: Finding): boolean =>
  path === null && /^A reviewer has an? (serious )?objection (that names no file|to all parts)/.test(summary);

/** What the maintainer has to know whatever becomes of this work, in sentences. `withheld`: see `withoutTheRest`. */
export function forMaintainer(
  predicate: Predicate,
  role: ReviewRole,
  scope: Scope,
  withheld: boolean,
): string[] {
  const why = objection(predicate);
  if (why === null) return [];
  const { findings, checklist = [], earlier = [], next_step, summary } = predicate;
  const points = (indexes: number[]): string[] =>
    indexes.map((index) => `Point ${index + 1} of the checklist does not hold: ${checklist[index]!.note}`);
  const { answers, reason } = hiddenWords(predicate, role, scope);
  const words = [
    ...answers.map((at) => `About problem ${at + 1} from before: ${earlier[at]!.note}`),
    ...(next_step && reason ? [`How to go on: ${next_step.reason}`] : []),
  ].map(oneLine);
  const hidden = [
    ...findings.filter(isElsewhere(role, scope)).map(oneLineOf),
    ...points(hiddenPoints(predicate, role, scope)),
    ...words,
  ];
  // The security review of a last part is about the whole. And a statement that is left out of a public report is
  // left out completely, because it is signed.
  const everything =
    (scope.about === 'whole' && role === 'security') || (scope.published && (withheld || hidden.length > 0));
  if (!everything) return hidden;
  const failed = points(checklist.flatMap(({ holds }, index) => (holds === 'no' ? [index] : [])));
  const explained = failed.length > 0 || findings.some(isSerious);
  const said = [...(explained ? [] : [why]), ...findings.map(oneLineOf), ...failed, ...words, summary];
  return said.map(oneLine).filter(Boolean);
}

export const oneLineOf = ({ severity, category, path, line, summary }: Finding): string => {
  const place = path === null ? '' : `, ${path}${line === null ? '' : `:${line}`}`;
  return shorten(oneLine(`${severity}, ${category.replaceAll('_', ' ')}${place}: ${summary}`), 1000);
};

/**
 * Whether this person has a say in the project today. Somebody who left may have put on every label there is, and a
 * login that was given up can be registered again. So GitHub has to show that the account with this number has rights
 * there now.
 */
export function mayApprove(
  isThem: (account: { login: string; id: number }) => boolean,
  policy: Policy | null,
  { owner, assignable, labelled }: ApprovalFacts,
): boolean {
  if (owner && isThem(owner)) return true;
  const today = assignable.find(isThem);
  // Without a readable policy, nobody knows whose approval counts.
  if (!policy || !today) return false;
  const { tasks, checks, plans } = policy;
  if (tasks.approvers.length > 0)
    return tasks.approvers.some((name) => name.toLowerCase() === today.login.toLowerCase());
  const labels = [tasks, checks, plans ?? { eligible_labels: [DEFAULT_PLAN_LABEL] }]
    .flatMap((part) => part?.eligible_labels ?? [])
    .map((name) => name.toLowerCase());
  return labelled.some(({ label, by }) => isThem(by) && labels.includes(label.toLowerCase()));
}
