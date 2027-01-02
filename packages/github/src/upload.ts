import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Changeset } from '@invitedhands/protocol';
import type { CommitIdentity } from './author.ts';
import { commitOnTop, type RunGit, thereAlready } from './commit.ts';
import { asAccount, GitFailed, type GitProgram, git, SubmissionError } from './git.ts';

/**
 * One change as one commit in one new branch. The volunteer's copy and the maintainer's own project both get theirs
 * here. Who may do it, and what the commit says, is decided before.
 */

export interface UploadOptions {
  changeset: Changeset;
  /** From `usableAuthor`. */
  author: CommitIdentity;
  /**
   * The full path of Git, and the folders in which it looks for what it starts. Windows would look for a bare name in
   * the current folder first, and PATH can lead into a project of somebody else.
   */
  git: GitProgram;
  /** False when nobody is there. Then the push never asks, and uses the login of `gh` and no other. */
  ask?: boolean | undefined;
  /** The folder of the project that the person works in, see `gitEnvironment`. */
  checkout?: string | undefined;
}

interface Branch extends UploadOptions {
  message: string;
  /** The time in the commit. The same time always makes the same commit. */
  at: number;
  /** The address where the commit of the change comes from. */
  project: string;
  /** Where the branch goes, its name, and the account that pushes it. */
  to: string;
  name: string;
  account: string;
  /** Our own words for what Git said, because nobody saw that. */
  whyNot(problem: string): string;
}

export interface Upload {
  commit: string;
  /** The commit that an earlier attempt has left there, when it is the same one from another moment. Else null. */
  there(): Promise<string | null>;
  /** Returns the commit that stands there in the end, which can be the one from an earlier attempt. */
  push(): Promise<string>;
  cleanup(): Promise<void>;
}

/** Makes the commit in a folder of ours. Nothing leaves this computer before `push`. */
export async function prepareUpload(branch: Branch): Promise<Upload> {
  const { changeset, author, message, at, project, to, name, account } = branch;
  if (!isAbsolute(branch.git.file)) throw new SubmissionError('the full path of Git is needed');
  const access = branch.ask === false ? 'gh' : 'person';
  if (access === 'gh' && !isAbsolute(branch.git.gh ?? ''))
    throw new SubmissionError('without a person to ask, the program "gh" is needed');
  const place = access === 'gh' ? asAccount(to, account) : to;

  const dir = await mkdtemp(join(tmpdir(), 'invitedhands-submit-'));
  const cleanup = (): Promise<void> => rm(dir, { recursive: true, force: true });
  const run: RunGit = (args, extra = {}) =>
    git(args, { program: branch.git, cwd: dir, project: branch.checkout, ...extra });
  try {
    const commit = await commitOnTop(run, { project, changeset, message, author, at });
    const there = (): Promise<string | null> => thereAlready(run, { place: to, branch: name, commit });
    const push = async (): Promise<string> => {
      // Asked first, so that nobody who does it by hand reads an error of Git although all is well.
      const known = await there();
      if (known) return known;
      const ref = `refs/heads/${name}`;
      // Only when there is no such branch. A push without this would move one that stands at an older commit.
      const only_new = ['push', '--quiet', '--no-verify', `--force-with-lease=${ref}:`];
      await run([...only_new, place, `${commit}:${ref}`], { access }).catch((error) => {
        const silent = access === 'gh' && error instanceof GitFailed;
        throw silent ? new SubmissionError(branch.whyNot(error.problem)) : error;
      });
      return commit;
    };
    return { commit, there, push, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
