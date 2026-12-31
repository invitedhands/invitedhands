import { type Changeset, changesetStats } from './changeset.ts';
import { checkPath } from './check-path.ts';
import { PLATFORM_LIMITS } from './constants.ts';
import { newlyDoes } from './newly-does.ts';
import type { Doing } from './newly-signs.ts';
import { isDocPath, isTestPath } from './paths.ts';
import { planOf, planProblems, planText } from './plan.ts';
import type { Policy } from './policy.ts';
import { findSecrets } from './secrets.ts';
import type { WorkType } from './task.ts';
import { hidesProse, hidesText } from './text.ts';
import { namesAdded, weakenings } from './weakened-tests.ts';

/** Checks the board can run on a candidate by itself, without executing or trusting anything. */

export interface GateCheck {
  id: string;
  /** With `note` nothing is wrong for certain, but people should look at it. It stops nothing. */
  status: 'pass' | 'note' | 'fail' | 'missing';
  detail: string;
}
/** Whether this check stands in the way of the change. */
export const stopsChange = ({ status }: Pick<GateCheck, 'status'>): boolean =>
  status === 'fail' || status === 'missing';

const OFF_LIMITS = {
  platform: 'is protected in every project',
  policy: 'is protected by the policy of this project',
  command: 'is run by one of the commands in the policy of this project',
  not_allowed: 'is outside the paths that this project allows',
};

/** Any kind of space counts. The lookbehind starts once for each run, or the time would grow with its square. */
const FAR_RIGHT = /(?<![^\S\n])[^\S\n]{100,}(?=\S)/;

/** How a private key in DER begins: a sequence, then the version 0 or 1. Certificates and public keys do not. */
const DER_PRIVATE_KEY = /^0(?:\x82[\s\S]{2}|\x81[\s\S]|[\x20-\x7f])\x02\x01[\x00\x01]/;

/**
 * The lines of a key under a first line that was there before. A change holds no unchanged lines, so the body has to
 * be known by itself: by how a private key begins, also in the format of OpenSSH.
 */
const holdsKeyBody = (added: string): boolean =>
  [...added.matchAll(/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{60,}/g)].some(
    ([run]) => run.startsWith('b3BlbnNzaC1rZXktdjE') || DER_PRIVATE_KEY.test(atob(run.slice(0, 12))),
  );

/** Nobody runs or merges a plan, so what counts is that it can be read and carried out. */
function planChecks(policy: Policy, changeset: Changeset): GateCheck[] {
  const plan = planOf(changeset);
  if (!plan)
    return [{ id: 'plan_format', status: 'fail', detail: 'this is not one plan in the expected format' }];
  const problems = planProblems(plan, policy);
  const secrets = findSecrets(planText(plan));
  return [
    { id: 'plan_format', status: 'pass', detail: `${plan.parts.length} parts` },
    {
      id: 'plan_sound',
      status: problems.length > 0 ? 'fail' : 'pass',
      detail:
        problems.slice(0, 5).join('; ') ||
        'the parts can be done in this order, and the last one checks the whole',
    },
    {
      id: 'no_secrets',
      status: secrets.length > 0 ? 'fail' : 'pass',
      detail: secrets.join('; ') || 'no known secret formats',
    },
  ];
}

const some = (list: readonly string[], between: string): string =>
  `${list.slice(0, 5).join(between)}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;

const NEWLY: Record<Doing, string> = {
  runs_text: 'run text as code',
  starts_program: 'start a program',
  connects: 'open a connection',
  reads_secrets: 'read what can be secret',
  uses_files: 'use files that may lie outside the project',
  adds_dependency: 'add or change a package',
};

/**
 * In quotes, because a stranger chose the name and it could read like words of ours. From the end, where the file
 * stands, or a long folder would push the other places out of the line.
 */
const named = (path: string): string => {
  const plain = path.replaceAll('"', "'");
  return `"${plain.length > 50 ? `…${plain.slice(-49).toWellFormed()}` : plain}"`;
};
const andMore = (count: number): string => (count > 0 ? ` and ${count} more` : '');

/**
 * What the change newly does, for the reviewers and for the maintainer. Ordinary code says it, so no text in the change
 * can talk anybody out of it. First all kinds with the heaviest in front, because a list may cut the end off, and then
 * one place of each in the same order.
 */
function newly(changeset: Changeset): GateCheck {
  const { places, unread } = newlyDoes(changeset);
  const kinds = [...Map.groupBy(places, ({ does }) => does)];
  const where = kinds.map(([, [first, ...others]]) => {
    const { path, lines } = first!;
    const more = others.reduce((sum, other) => sum + other.lines.length, lines.length - 1);
    return `${named(path)} line ${lines[0]}${andMore(more)}`;
  });
  const cannot =
    unread.length > 0 ? `; this check cannot read ${named(unread[0]!)}${andMore(unread.length - 1)}` : '';
  return {
    id: 'newly_does',
    status: kinds.length > 0 ? 'note' : 'pass',
    detail:
      kinds.length > 0
        ? `new or changed lines ${kinds.map(([does]) => NEWLY[does]).join(', ')}: ${where.join(', ')}${cannot}`
        : `nothing noticed that starts a program, opens a connection or the like${cannot}`,
  };
}

export function staticChecks(policy: Policy, type: WorkType, changeset: Changeset): GateCheck[] {
  if (type === 'plan') return planChecks(policy, changeset);
  // The policy limits what volunteers may write. An existing pull request can be the maintainer's own.
  const existing = type === 'pull_request';
  const { max_files, max_diff_lines } = existing
    ? { max_files: PLATFORM_LIMITS.maxFiles, max_diff_lines: PLATFORM_LIMITS.maxDiffLines }
    : policy.changes;
  const checks: GateCheck[] = [];
  const add = (id: string, problems: string[], ok: string, note: string | null = null): void => {
    checks.push({
      id,
      status: problems.length > 0 ? 'fail' : note === null ? 'pass' : 'note',
      detail: problems.length > 0 ? problems.slice(0, 5).join('; ') : (note ?? ok),
    });
  };
  const stats = changesetStats(changeset);
  add(
    'size_limits',
    [
      ...(stats.files > max_files ? [`${stats.files} files, limit ${max_files}`] : []),
      ...(stats.lines > max_diff_lines ? [`${stats.lines} changed lines, limit ${max_diff_lines}`] : []),
    ],
    `${stats.files} files, ${stats.lines} changed lines`,
  );

  const pathProblems: string[] = [];
  /** Outside contributors may well change these. The maintainer should still know. */
  const notable: string[] = [];
  const scopeProblems: string[] = [];
  const secretProblems: string[] = [];
  const hidden: string[] = [];
  const weakening: string[] = [];
  const doubtful: string[] = [];
  const addedText = changeset.files.map((file) => file.hunks.flatMap((hunk) => hunk.add).join('\n'));
  const allAdded = namesAdded(changeset.files.map(({ path }, at) => ({ path, added: addedText[at]! })));
  for (const [index, file] of changeset.files.entries()) {
    const added = addedText[index]!;
    const verdict = checkPath(policy, file.path);
    if (!verdict.allowed && !existing) pathProblems.push(`${file.path} ${OFF_LIMITS[verdict.rule]}`);
    if (!verdict.allowed && existing && verdict.rule !== 'not_allowed') notable.push(file.path);
    if (type === 'documentation' && !isDocPath(file.path))
      scopeProblems.push(`${file.path} is not documentation`);
    if (type === 'tests' && !isTestPath(file.path)) scopeProblems.push(`${file.path} is not a test file`);
    const secrets = findSecrets(added);
    if (holdsKeyBody(added) && !secrets.includes('private key block')) secrets.push('private key block');
    for (const name of secrets) secretProblems.push(`${name} in ${file.path}`);
    if (isDocPath(file.path) ? hidesProse(added) : added.split('\n').some(hidesText))
      hidden.push(`invisible characters in ${file.path}`);
    if (FAR_RIGHT.test(added)) hidden.push(`text far to the right in ${file.path}`);
    const { problems, guesses } = weakenings(file, added, allAdded);
    weakening.push(...problems.map((problem) => `${problem} in ${file.path}`));
    doubtful.push(...guesses.map((guess) => `${guess} in ${file.path}`));
  }
  add(
    'paths_allowed',
    pathProblems,
    existing
      ? 'no file is protected, runs by itself or decides what gets installed'
      : 'all paths are inside the allowed area',
    notable.length > 0
      ? `also changes files that this project protects, that run by themselves or that decide what gets installed: ${some(notable, ', ')}`
      : null,
  );
  if (!existing) add('task_scope', scopeProblems, `files match the type ${type}`);
  add('no_secrets', secretProblems, 'no known secret formats in added lines');
  add('no_deceptive_text', hidden, 'nothing in the added lines is hidden from a reader');
  add(
    'no_test_weakening',
    weakening,
    'no skipped, removed or renamed tests and no blanket suppressions',
    doubtful.length > 0 ? `look whether these tests still check something: ${some(doubtful, '; ')}` : null,
  );
  if (type === 'bugfix') {
    add(
      'regression_test_present',
      changeset.files.some((file) => isTestPath(file.path) && file.op !== 'delete')
        ? []
        : ['no test file changed'],
      'the change includes a test',
    );
  }
  checks.push(newly(changeset));
  return checks;
}
