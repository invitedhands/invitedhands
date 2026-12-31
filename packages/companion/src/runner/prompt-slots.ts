import {
  bySeverity,
  commandRunning,
  type Finding,
  foldName,
  type NextStep,
  PLATFORM_LIMITS,
  type Policy,
  plannedCommands,
  type Role,
  statementsOf,
  type TaskEnvelope,
  type Work,
} from '@invitedhands/protocol';
import { unforged } from './marker.ts';
import { EXPLAINED, NEXT_STEP } from './prompt-words.ts';

/** Turns what a job says into the text of the slots, and puts that into a template. */

/** These have the lines with the random number in them already, around words that were looked through before. */
const FRAMED = new Set(['marker', 'about', 'whole_pages', 'explained']);

/** Fills every slot exactly once over the template, so text in a slot can never open another slot. */
export function fillTemplate(template: string, slots: Record<string, string>): string {
  const { marker } = slots;
  const used = new Set<string>();
  const filled = template.replace(/\{\{([a-z_]+)\}\}/g, (_, name: string) => {
    const value = slots[name];
    if (value === undefined) throw new TypeError(`no value for {{${name}}}`);
    used.add(name);
    return marker === undefined || FRAMED.has(name) ? value : unforged(value, marker);
  });
  const unused = Object.keys(slots).filter((name) => !used.has(name));
  if (unused.length > 0) throw new TypeError(`unknown slots: ${unused.join(', ')}`);
  return filled;
}

export interface Guideline {
  path: string;
  text: string;
}

const GUIDELINE_CHARS = 20_000;
export const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max).toWellFormed()}\n(cut after ${max} characters)` : text;
export const globs = (patterns: readonly string[]): string =>
  patterns.length === 0 ? '(none)' : patterns.map((pattern) => JSON.stringify(pattern)).join(', ');

export function contextSlots(
  task: TaskEnvelope,
  guidelines: Guideline[],
  marker: string,
): Record<string, string> {
  const { title, body } = task.untrusted;
  return {
    marker,
    repository: `${task.repository.owner}/${task.repository.name}`,
    commit: task.baseline.commit,
    issue_number: String(task.issue.number),
    issue: `Title: ${title}\n\n${cut(body, PLATFORM_LIMITS.issueBodyChars)}`,
    acceptance_criteria:
      task.acceptance_criteria.map((item, index) => `${index + 1}. ${item}`).join('\n') || '(none listed)',
    guidelines:
      guidelines.map(({ path, text }) => `File ${path}:\n${cut(text, GUIDELINE_CHARS)}`).join('\n\n') ||
      '(none)',
  };
}

/** So that nobody can write a second entry into the first one. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ');

const describeFinding = ({ severity, path, line, summary }: Finding): string => {
  const place = path === null ? '' : ` in ${path}${line === null ? '' : `:${line}`}`;
  return `${severity}${place}: ${oneLine(summary)}`;
};

export const describeFindings = (findings: readonly Finding[]): string =>
  findings
    .toSorted(bySeverity)
    .map((finding) => `- ${describeFinding(finding)}`)
    .join('\n');

/** With the numbers that answers refer to, and after them what single reviewers proposed. */
export const describeProblems = (problems: readonly Finding[], proposed: readonly NextStep[]): string =>
  [
    numbered(problems.map((problem, index) => ({ number: index + 1, text: describeFinding(problem) }))),
    ...proposed.map(({ step, reason }) => `${NEXT_STEP.proposed[step]}: ${oneLine(reason)}`),
  ].join('\n');

/** What the project said, each kind in a block of its own, or nothing. */
export function describeExplained(
  { explained = [], tests_are_right }: Pick<Work, 'explained' | 'tests_are_right'>,
  marker: string,
): string {
  const block = (name: string, texts: readonly string[]): string =>
    texts.length === 0
      ? ''
      : `[BEGIN DATA ${name} ${marker}]\n${unforged(texts.map((text) => `- ${oneLine(text)}`).join('\n'), marker)}\n[END DATA ${name} ${marker}]\n\n`;
  const words = explained.length > 0 ? `${EXPLAINED.words}\n\n${block('explanation', explained)}` : '';
  if (!tests_are_right) return words;
  const tests = tests_are_right.length > 0 ? `${EXPLAINED.these}\n\n${block('tests', tests_are_right)}` : '';
  return `${words}${EXPLAINED.tests}${tests ? ` ${tests}` : '\n\n'}`;
}

export const describeGivenUp = (reasons: readonly string[]): string =>
  reasons.map((reason) => `- ${NEXT_STEP.given_up}: ${oneLine(reason)}`).join('\n');

export const numbered = (statements: readonly { number: number; text: string }[]): string =>
  statements.map(({ number, text }) => `${number}. ${text}`).join('\n') || '(none)';

/** The maintainer's statements for a role that reviews, with the numbers that answers refer to. */
export function statementsFor(
  task: Pick<TaskEnvelope, 'policy' | 'type'>,
  role: Role,
): { number: number; text: string }[] {
  return statementsOf(task, role).map((text, index) => ({ number: index + 1, text }));
}

export const words = (...parts: (string | undefined)[]): string =>
  parts
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .join('\n\n') || '(none)';

/** Both checklists in one list, because the implementer has to satisfy every reviewer. */
export const allStatements = (task: TaskEnvelope): string =>
  numbered(
    [...statementsFor(task, 'correctness'), ...statementsFor(task, 'security')].map(({ text }, index) => ({
      number: index + 1,
      text,
    })),
  );

export function describeCommands(policy: Policy): string {
  const commands = plannedCommands(policy);
  const list = (kind: 'test' | 'check'): string[] =>
    commands.filter((entry) => entry.kind === kind).map(({ run }) => `- ${run}`);
  const [tests, checks] = [list('test'), list('check')];
  return words(
    tests.length > 0 ? `Tests:\n${tests.join('\n')}` : undefined,
    checks.length > 0 ? `Checks:\n${checks.join('\n')}` : undefined,
  );
}

const MOST_COMMAND_FILES = 30;

/** The files of the project that a change must not touch, because a command of the maintainer runs them. */
export function commandFiles(policy: Policy, files: Iterable<string>): string {
  const { prepare = [], tests = [], checks = [] } = policy.test_plan ?? {};
  const text = foldName([...prepare, ...tests, ...checks].join('\n'));
  const found = [...files]
    // The exact question is slow, and a large project has many files.
    .filter((path) => text.includes(foldName(path.slice(path.lastIndexOf('/') + 1))))
    .filter((path) => commandRunning(policy, path) !== null)
    .sort();
  const more = found.length - MOST_COMMAND_FILES;
  return `${globs(found.slice(0, MOST_COMMAND_FILES))}${more > 0 ? ` and ${more} more` : ''}`;
}
