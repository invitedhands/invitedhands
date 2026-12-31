import type { RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';
import { requireSameName } from './ask-github.ts';

/**
 * Where the main branch of a project is, and whether it still holds a commit that it held before. Whoever has the
 * account of a maintainer can rewrite it, and so can the maintainer who takes something out again after a break-in.
 */

export interface MainBranch {
  branch: string;
  /** The last commit on it. */
  commit: string;
}

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const RepoSchema = z.object({
  id: z.int().positive(),
  name: z.string(),
  owner: z.object({ login: z.string() }),
  default_branch: z.string().min(1).max(250),
});
const BranchSchema = z.object({ commit: z.object({ sha: commit }) });
const CompareSchema = z.object({ status: z.string() });

/** The last commit of a branch. Named by its number afterwards, because a tag can have the name of a branch. */
export async function lastCommit(read: typeof fetch, repo: RepoRef, branch: string): Promise<string | null> {
  const found = await readPublic(
    read,
    `${repoPath(repo)}/branches/${encodeURIComponent(branch)}`,
    BranchSchema,
  );
  return found?.data.commit.sha ?? null;
}

/** `id`: the number of the project. It stays the same when somebody gives the project another name. */
export async function mainNow(read: typeof fetch, repo: RepoRef): Promise<{ id: number; main: MainBranch }> {
  const found = await readPublic(read, repoPath(repo), RepoSchema);
  if (!found) throw new Unanswered();
  const { id, name, owner, default_branch: branch } = found.data;
  requireSameName(repo, { owner: owner.login, name });
  const last = await lastCommit(read, repo, branch);
  if (last === null) throw new Unanswered();
  return { id, main: { branch, commit: last } };
}

/** Whether `before` is in the history of `now`. One that GitHub does not know any more is not. */
export async function holds(
  read: typeof fetch,
  repo: RepoRef,
  now: string,
  before: string,
): Promise<boolean> {
  if (now === before) return true;
  // The second page, because the first one brings all files along.
  const line = `${repoPath(repo)}/compare/${now}...${before}?per_page=1&page=2`;
  const found = await readPublic(read, line, CompareSchema);
  return found !== null && /^(?:identical|behind)$/.test(found.data.status);
}
