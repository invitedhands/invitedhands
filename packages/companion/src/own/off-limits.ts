import { type Changeset, checkPath, matchesAny, type Policy } from '@invitedhands/protocol';
import { anywhere, canBeAsked, LISTS } from '../runner/may-change.ts';
import type { FileAnswers, FileYes, LookFirst } from './types.ts';

/**
 * Files that can run something or decide something by themselves. For volunteers they are always closed. A maintainer
 * can say yes to one of them, for one job and for the content that they saw.
 */

/** Whether this file says what one of these programs installs. */
export const isListFor = (path: string, programs: ReadonlySet<string>): boolean =>
  LISTS.some(
    ({ files, read_by }) =>
      read_by.some((name) => programs.has(name)) && matchesAny(anywhere(files), path) !== null,
  );

/** `tar czf x.tgz *` takes a file with the name `--checkpoint-action=exec=…` for an option, and runs what it says. */
export const isLikeAnOption = (path: string): boolean => /(?:^|\/)-/.test(path);

export function isOffLimits(policy: Policy, path: string): boolean {
  const place = checkPath(policy, path);
  if (!place.allowed && place.rule !== 'not_allowed') return true;
  // Some of these are not on the list for volunteers.
  return isLikeAnOption(path) || !canBeAsked(path);
}

/** The files of a change that need a yes of their own. */
export const needYes = (policy: Policy, { files }: Changeset): FileYes[] =>
  files.filter(({ path }) => isOffLimits(policy, path)).map(({ path, after }) => ({ path, after }));

const isSame = (one: FileYes, other: FileYes): boolean =>
  one.path === other.path && one.after === other.after;

export const withoutAnswer = (needed: readonly FileYes[], { yes }: FileAnswers): FileYes[] =>
  needed.filter((file) => !yes.some((one) => isSame(one, file)));

/** For the question: also where the file runs. */
export const describe = (
  files: readonly FileYes[],
  look_first: readonly LookFirst[],
): (LookFirst & FileYes)[] =>
  files.map(({ path, after }) => ({
    ...{ path, after, is_off_limits: true },
    runs_in: look_first.find((one) => one.path === path)?.runs_in ?? [],
    installed_in: [],
  }));

/** Both, without doubles. A no goes before a yes. */
export function together(before: FileAnswers, more: FileAnswers | undefined): FileAnswers {
  if (!more) return before;
  const no = [...new Set([...before.no, ...more.no])];
  const yes = [...before.yes, ...more.yes.filter((file) => !before.yes.some((one) => isSame(one, file)))];
  return { yes: yes.filter(({ path }) => !no.includes(path)), no };
}

export const NO_ANSWERS: FileAnswers = { yes: [], no: [] };
