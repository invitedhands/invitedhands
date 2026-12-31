import { type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { repositoryOf } from '../discovery/scan.ts';
import { projectFolder } from '../maintainer/project.ts';
import { isOn, noteMine } from './here.ts';

/** Whose project it is, from what somebody does anyway. */

/** The project where the program was started. */
export function projectHere(ctx: Context): RepoRef | null {
  try {
    return repositoryOf(projectFolder(ctx.deps.cwd, undefined));
  } catch {
    return null;
  }
}

/** Everybody can read the list of any project. Only in the folder of a project, that says whose it is. */
export function noteIfHere(ctx: Context, repo: RepoRef | null): void {
  const here = isOn(ctx) && repo !== null ? projectHere(ctx) : null;
  if (here && repo && repoKey(here) === repoKey(repo)) noteMine(ctx, repo);
}
