import {
  type Changeset,
  type Finding,
  type NextStep,
  type Policy,
  plannedCommands,
  renderDiff,
  untested,
  type Work,
} from '@invitedhands/protocol';
import type { AgentRole } from '../contracts.ts';
import { describeAbout } from './about.ts';
import { ACCESS } from './access.ts';
import {
  allStatements,
  commandFiles,
  contextSlots,
  describeCommands,
  describeExplained,
  describeFindings,
  describeGivenUp,
  describeProblems,
  fillTemplate,
  type Guideline,
  globs,
  numbered,
  statementsFor,
  words,
} from './prompt-slots.ts';
import {
  AUTHOR_ANSWER,
  AUTHOR_RULES,
  AUTHOR_STANDARDS,
  AUTOMATIC_CHECKS,
  COMMANDS,
  CONTEXT,
  DATA_RULE,
  EARLIER,
  IS_IT_RIGHT,
  IS_IT_SAFE,
  IS_PULL_REQUEST_RIGHT,
  IS_PULL_REQUEST_SAFE,
  NEXT_STEP,
  PUBLIC,
  PULL_REQUEST_ANSWER,
  PULL_REQUEST_CONTEXT,
  PULL_REQUEST_RULES,
  REVIEW_ANSWER,
  REVIEW_RULES,
  REVIEW_STANDARDS,
  SECOND_LOOK,
  SECOND_LOOK_OF,
  SILENT_TESTS,
  TASK_RULES,
  UNKNOWN_AUTHOR,
  WHO_TESTS,
  WHOLE,
} from './prompt-words.ts';
import { describeWhole, showPages, type Whole } from './whole.ts';

/** The prompts for a change: each is a template of the words in `prompt-words.ts`, filled for one job. */

/** A role that judges a change and never writes one. */
export type Reviewer = Exclude<AgentRole, 'implementer' | 'planner'>;
/** Without the last look, which has prompts of its own in `final-prompts.ts`. */
export type Volunteer = Exclude<Reviewer, 'final'>;

const securityPrompt = (
  whole: boolean,
): string => `You are the security reviewer of one proposed change to an open-source project.

${REVIEW_RULES}
${whole ? `\n${WHOLE}\n` : ''}
What to check
${IS_IT_SAFE}

${SILENT_TESTS}

${AUTOMATIC_CHECKS}

${COMMANDS}

${REVIEW_STANDARDS}

${CONTEXT}

[BEGIN DATA proposed-change {{marker}}]
{{diff}}
[END DATA proposed-change {{marker}}]

${whole ? '{{whole_pages}}\n\n' : ''}${REVIEW_ANSWER}
`;

export const PROMPT_TEMPLATES: Record<'implementer' | Volunteer, string> = {
  implementer: `You are solving one approved issue in a copy of an open-source project. Other people will review and test your change independently.

{{access}}

${AUTHOR_RULES}

${AUTHOR_STANDARDS}

${DATA_RULE}

${CONTEXT}

${AUTHOR_ANSWER}
`,
  correctness: `You are the correctness reviewer of one proposed change to an open-source project.

${REVIEW_RULES}

What to check
${IS_IT_RIGHT}

${SILENT_TESTS}

${AUTOMATIC_CHECKS}

${COMMANDS}

${REVIEW_STANDARDS}

${CONTEXT}

[BEGIN DATA proposed-change {{marker}}]
{{diff}}
[END DATA proposed-change {{marker}}]

${REVIEW_ANSWER}
`,
  security: securityPrompt(false),
};
/** For the last part of work that volunteers split. Only the security review covers all parts. */
export const LAST_PART_TEMPLATE = securityPrompt(true);

/** For work of the type `pull_request`. Nobody here implements anything then, so there are only reviewers. */
export const PULL_REQUEST_TEMPLATES: Record<Volunteer, string> = {
  correctness: `You are the correctness reviewer of a pull request to an open-source project.

${PULL_REQUEST_RULES}

${REVIEW_RULES}

What to check
${IS_PULL_REQUEST_RIGHT}

${UNKNOWN_AUTHOR}

${AUTOMATIC_CHECKS}

${COMMANDS}

${REVIEW_STANDARDS}

${PULL_REQUEST_CONTEXT}

${PULL_REQUEST_ANSWER}
`,
  security: `You are the security reviewer of a pull request to an open-source project.

${PULL_REQUEST_RULES}

${REVIEW_RULES}

What to check
${IS_PULL_REQUEST_SAFE}

${UNKNOWN_AUTHOR}

${AUTOMATIC_CHECKS}

${COMMANDS}

${REVIEW_STANDARDS}

${PULL_REQUEST_CONTEXT}

${PULL_REQUEST_ANSWER}
`,
};

const whoTests = (policy: Policy) =>
  WHO_TESTS[
    !policy.quality.require_independent_test_run ? 'project' : untested(policy) ? 'nobody' : 'volunteers'
  ];

/** For reviewers, who also have to know what is not a command of the project. */
function describeTests(policy: Policy): string {
  const { test_profile: profile, require_independent_test_run } = policy.quality;
  if (profile === 'custom' || !require_independent_test_run) return describeCommands(policy);
  const own =
    profile === 'docs-only'
      ? 'Tests: none. Nothing of the project is run.'
      : `Tests: the standard profile "${profile}" of this system. It also knows the names of the single tests.`;
  return words(own, plannedCommands(policy).length > 0 ? describeCommands(policy) : undefined);
}

/** What a prompt needs besides the job. */
export interface Facts {
  /** Made for one run, after everything that a stranger could write was fixed. */
  marker: string;
  /** Every file of the project, to find those that its commands use. */
  files: Iterable<string>;
}

export interface ReviewFacts extends Facts {
  /** What the automatic checks found. */
  automatic: readonly string[];
  /** Only for the security review of a last part: what all parts changed. */
  whole: Whole | null;
}

export interface Earlier {
  /** Which review of this change it is, the first one included. */
  number: number;
  /** What was serious enough to send a version back. Words of strangers, like what they proposed. */
  problems: readonly Finding[];
  proposed: readonly NextStep[];
  ask_next_step: boolean;
  /** The difference between the two versions, or null when it could not be worked out. */
  since: Changeset | null;
  /** Only for a plan: the last one as text, or null when it cannot be shown. */
  last_plan?: string | null;
}

/** What every prompt for a job about a change has. */
const commonSlots = (
  role: 'implementer' | Reviewer,
  { task }: Work,
  guidelines: Guideline[],
  marker: string,
) => ({
  ...contextSlots(task, guidelines, marker),
  about: describeAbout(role, task.policy, marker),
  answer: ACCESS.answer,
});

/** What everybody gets who reviews a change. */
export function reviewSlots(
  role: Reviewer,
  work: Work,
  guidelines: Guideline[],
  { automatic, files, whole, marker }: ReviewFacts,
) {
  const { task, candidate } = work;
  const { policy, pull_request } = task;
  if (!candidate) throw new TypeError('a review needs a candidate');
  return {
    ...commonSlots(role, work, guidelines, marker),
    ...(pull_request ? { head_commit: pull_request.head_commit } : { task_type: task.type }),
    access: ACCESS.review,
    public: words(pull_request ? PUBLIC.everything : PUBLIC.approval, whole ? PUBLIC.whole : undefined),
    diff: renderDiff(candidate.changeset),
    instructions: words(policy.instructions?.general, policy.instructions?.reviews),
    checklist: numbered(statementsFor(task, role)),
    who_tests: whoTests(policy)[role === 'final' ? 'final' : 'reviewer'],
    commands: describeTests(policy),
    command_files: commandFiles(policy, files),
    automatic_checks: automatic.map((line) => `- ${line}`).join('\n') || '(nothing found)',
  };
}

export function buildReviewPrompt(
  role: Volunteer,
  work: Work,
  guidelines: Guideline[],
  facts: ReviewFacts,
): string {
  const { task } = work;
  if (task.type === 'plan') throw new TypeError('plans have prompts of their own');
  const slots = reviewSlots(role, work, guidelines, facts);
  if (task.pull_request) return fillTemplate(PULL_REQUEST_TEMPLATES[role], slots);
  const review = { ...slots, explained: describeExplained(work, facts.marker) };
  if (facts.whole)
    return fillTemplate(LAST_PART_TEMPLATE, {
      ...review,
      ...describeWhole(facts.whole, task.part?.last?.more ?? 0),
      all_parts: ACCESS.all_parts,
      whole_pages: showPages(facts.whole, facts.marker),
    });
  return fillTemplate(PROMPT_TEMPLATES[role], review);
}

/** What a reviewer is asked after the review of a later version. */
export const buildSecondLook = (earlier: Earlier, marker: string): string =>
  fillTemplate(SECOND_LOOK, {
    ...{ marker, number: String(earlier.number) },
    ...SECOND_LOOK_OF[earlier.last_plan === undefined ? 'change' : 'plan'],
    problems: describeProblems(earlier.problems, earlier.proposed),
    since: earlier.last_plan ?? (earlier.since ? renderDiff(earlier.since) : '(not known)'),
    next_step: earlier.ask_next_step ? NEXT_STEP.ask : '',
  });

/** What there was before, for whoever writes now. */
export function earlierSlots({
  candidate,
  feedback,
  start_over,
}: Pick<Work, 'candidate' | 'feedback' | 'start_over'>) {
  // The board can have a reason that it does not say. Then the list is empty.
  const before = feedback.length > 0 || start_over !== undefined;
  const found = [
    ...(start_over?.length ? [describeGivenUp(start_over)] : []),
    ...(feedback.length > 0 ? [describeFindings(feedback)] : []),
  ];
  return {
    earlier: EARLIER[candidate ? 'repair' : before ? 'anew' : 'first'],
    last_version: candidate ? renderDiff(candidate.changeset) : '(none)',
    feedback: found.join('\n') || '(none)',
  };
}

/** What everybody hears who writes a change, volunteers and the project's own AI. */
export function authorSlots(work: Work, { files }: Pick<Facts, 'files'>) {
  const { task } = work;
  const { type, policy } = task;
  if (type === 'pull_request' || type === 'plan')
    throw new TypeError('nobody here writes a change for this kind of work');
  const { changes, instructions } = policy;
  return {
    access: ACCESS.author,
    task_type: type,
    max_files: String(changes.max_files),
    max_lines: String(changes.max_diff_lines),
    task_rules: TASK_RULES[type],
    allowed_paths: globs(changes.allowed_paths),
    protected_paths: globs(changes.protected_paths),
    instructions: words(instructions?.general, instructions?.[type]),
    checklist: allStatements(task),
    commands: describeCommands(policy),
    command_files: commandFiles(policy, files),
    ...earlierSlots(work),
  };
}

export const buildAuthorPrompt = (work: Work, guidelines: Guideline[], { files, marker }: Facts): string =>
  fillTemplate(PROMPT_TEMPLATES.implementer, {
    ...commonSlots('implementer', work, guidelines, marker),
    ...authorSlots(work, { files }),
    explained: describeExplained(work, marker),
    who_tests: whoTests(work.task.policy).implementer,
  });
