import {
  type ClaimRequest,
  type Policy,
  type RepoRef,
  repoKey,
  securityReviewers,
  type Work,
} from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { isNameTaken } from '../names.ts';
import { isIgnored } from '../repositories.ts';
import { StateError } from '../state/files.ts';
import { possibleRoles } from './setup.ts';

/**
 * The final check goes only to people whom a maintainer named, and so does the security review where the policy names
 * somebody for it. In somebody's own projects neither counts against their weekly limit: the work of others would wait
 * there because of a limit that is meant for helping.
 */

/** A service that lies could send one after the other, and each costs the person's plan. So this has an end as well. */
export const MOST_OWN = 25;
/** A request may name at most so many projects. */
const MOST_NAMED = 20;

/** Whether a computer that works by itself may do these. Otherwise they count like every other job. */
export const ownOnTop = ({ consent }: Config): boolean => typeof consent.own_checks === 'number';

/** The account in the address of the project. A project that belongs to an organisation counts like any other. */
export const isOwn = (login: string, { owner }: RepoRef): boolean =>
  owner.toLowerCase() === login.toLowerCase();

/** Whom the project named for this check, in small letters. Null when anybody may do it. */
function namedFor({ lease, task }: Work): ReadonlySet<string> | null {
  if (lease.role === 'security') return securityReviewers(task.policy, task.type === 'plan');
  if (lease.role !== 'final') return null;
  return new Set((task.policy.quality.trusted_reviewers ?? []).map((name) => name.toLowerCase()));
}

export const isOwnNamed = (work: Work, login: string): boolean =>
  isOwn(login, work.task.repository) && namedFor(work)?.has(login.toLowerCase()) === true;

/** Why the project does not want this check from this account, whatever the service says. */
export function whyUninvited(work: Work, asked: ClaimRequest, login: string): string | null {
  const named = namedFor(work);
  if (!named && asked.named) return 'this project gives it to anybody, and only what is yours was asked for';
  if (!named || named.has(login.toLowerCase())) return null;
  return `the project does not name you for the ${work.lease.role === 'final' ? 'final check' : 'security review'}`;
}

/** After the policy of a project was saved here, so that nobody has to add their own project for their own check. */
export function noteNamed(ctx: Context, repos: readonly RepoRef[], { quality }: Policy): void {
  if (repos.length === 0) return;
  const names = quality.trusted_reviewers !== undefined || quality.security_reviewers !== undefined;
  const keys = new Set(repos.map(repoKey));
  const isIt = (one: RepoRef): boolean => keys.has(repoKey(one));
  try {
    if (ctx.notices.load().named_in.filter(isIt).length === (names ? keys.size : 0)) return;
    ctx.notices.update((notices) => {
      const others = notices.named_in.filter((one) => !isIt(one));
      notices.named_in = names ? [...others, ...repos.slice(0, MOST_NAMED)].slice(-100) : others;
    });
  } catch (error) {
    // The policy is saved, and nothing here may hide that.
    if (!(error instanceof StateError)) throw error;
  }
}

/** Where a check may wait that only this person can do. The board knows whether the policy still names them. */
export const namedHere = (ctx: Context, config: Config): RepoRef[] =>
  ctx.notices
    .load()
    .named_in.filter((project) => !isIgnored(config, project) && !isNameTaken(config, project))
    .slice(-MOST_NAMED);

/** The projects in which this computer may still do a check that the policy gives to its owner, whatever else was done. */
export async function ownProjects(ctx: Context, config: Config): Promise<RepoRef[]> {
  const login = (await ctx.keys.load())?.enrolled?.login;
  const allowed =
    config.budget.max_jobs_per_week > 0 &&
    possibleRoles(config).includes('final') &&
    ctx.history.startedThisWeek('own') < MOST_OWN;
  if (login === undefined || !allowed) return [];
  const chosen = config.projects.filter(
    (project) => !isIgnored(config, project) && !isNameTaken(config, project),
  );
  const all = new Map([...namedHere(ctx, config), ...chosen].map((one) => [repoKey(one), one]));
  return [...all.values()]
    .filter((project) => isOwn(login, project))
    .map(({ owner, name }) => ({ owner, name }));
}
