import { randomInt } from 'node:crypto';
import { type ClaimRequest, PRODUCT, type RepoRef, type Role, repoKey } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { isNameTaken, nameTaken } from '../names.ts';
import { refuseEndedVersion } from '../program/here.ts';
import { isIgnored } from '../repositories.ts';
import type { RunnerPort } from '../runner-port.ts';
import { safe } from '../terminal.ts';
import { alarmText } from './alarm.ts';
import { MOST_OWN, namedHere, ownOnTop, ownProjects } from './last-look.ts';
import {
  lacksProject,
  missingPermissions,
  NO_PROJECT,
  possibleRoles,
  ROLE_TEXT,
  rolesAlone,
  runsTests,
  saidYes,
} from './setup.ts';

/** Everything on this computer that can say no before the board is even asked. */

const { bin } = PRODUCT;

export interface Wishes {
  role: Role | null;
  project: RepoRef | null;
  issue: number | null;
  /** Only the checks that no volunteer did in time, for the people of the project. With a number, those of one change. */
  finish?: { issue?: number };
}
export const ANY_JOB: Wishes = { role: null, project: null, issue: null };

export interface Wanted {
  roles: Role[];
  repositories: ClaimRequest['repositories'];
  /**
   * Only the checks that a policy gives to this person. `first`: before anything else. `week_done`: nothing else is
   * left.
   */
  only_named: 'first' | 'week_done' | null;
}

/** Throws the reason when no job may start, whatever it is. */
export async function requirePossible(ctx: Context, config: Config, alone: boolean): Promise<void> {
  gateLocally(ctx, config);
  await refuseEndedVersion(ctx);
  if (alone && !saidYes(config))
    throw new CliError(EXIT.blocked, 'You have not allowed jobs to start by themselves.');
}

/** Whoever wrote themselves into the policy of their project waits for nobody else. Null when there is no such project. */
export function namedFirst(
  ctx: Context,
  config: Config,
  { role, project, issue, finish }: Wishes,
): Wanted | null {
  // After that only their own account counts as theirs, see `ownProjects`.
  if (project !== null || issue !== null || finish || weekIsDone(ctx, config)) return null;
  const roles = possibleRoles(config).filter((one) => isNamedRole(one) && (role === null || one === role));
  const repositories = roles.length === 0 ? [] : namedHere(ctx, config);
  return repositories.length === 0 ? null : { roles, repositories, only_named: 'first' };
}

const HOUR = 60 * 60_000;
export const SAID_NO = 'you said no';

/**
 * The board does not remember a no, so the same check would come again each time, whatever else waits. For an hour
 * everything else comes first. Null when the person has said no to nothing, or when there is nothing else to ask for.
 */
export async function othersFirst(
  ctx: Context,
  config: Config,
  wishes: Wishes,
  named: Wanted,
): Promise<Wanted | null> {
  const since = ctx.deps.now() - HOUR;
  const refused = new Set(
    ctx.history
      .read()
      .entries.filter(({ at, outcome, detail }) => at > since && outcome === 'declined' && detail === SAID_NO)
      .filter(({ role }) => isNamedRole(role))
      .map(repoKey),
  );
  if (!named.repositories.some((repo) => refused.has(repoKey(repo)))) return null;
  try {
    const all = await whatToAskFor(ctx, config, wishes, false);
    const repositories = all.repositories.filter((repo) => !refused.has(repoKey(repo)));
    // An empty list would ask for a job in any project.
    const none = repositories.length === 0;
    if (none && all.repositories.length > 0 && config.wherever !== true) return null;
    const roles = all.roles.filter((role) => role !== 'final' || !none);
    return roles.length === 0 ? null : { ...all, roles, repositories };
  } catch (error) {
    if (error instanceof CliError) return null;
    throw error;
  }
}

/** What to ask the board for. Throws the reason when no job may start. */
export async function whatToAskFor(
  ctx: Context,
  config: Config,
  wishes: Wishes,
  alone: boolean,
): Promise<Wanted> {
  if (wishes.finish)
    return { ...{ roles: rolesToFinish(ctx, config, alone), only_named: null }, repositories: named(wishes) };
  const full = weekIsDone(ctx, config);
  const own = full && (!alone || ownOnTop(config)) ? await onlyOwnProjects(ctx, config, wishes) : [];
  if (full && own.length === 0) throw full;
  const chosen = chosenRoles(config, wishes.role, alone);
  const able = full ? chosen.filter(isNamedRole) : chosen;
  const repositories = full ? some(own) : pickRepositories(config, wishes.project, alone);
  const roles = able.filter((role) => role !== 'final' || repositories.length > 0);
  if (roles.length === 0) throw NOT_ADDED;
  if (wishes.issue !== null && (wishes.project === null || !roles.includes('implementer'))) {
    throw new CliError(
      EXIT.usage,
      '--issue works only together with --project and only for writing a change.',
      'Reviewers never choose what they review, so that nobody can pick a friend’s work.',
    );
  }
  return { roles, repositories, only_named: full && 'week_done' };
}

const named = ({ project }: Wishes): RepoRef[] => {
  if (project === null) throw new CliError(EXIT.usage, 'It is not clear which project you mean.');
  return [project];
};

/**
 * The yes to finish a change covers all of its reviews, also for somebody who does not review for others. Running tests
 * starts code of a project, so it still needs its own yes in the setup, and somebody who is there.
 */
function rolesToFinish(ctx: Context, config: Config, alone: boolean): Role[] {
  if (ctx.history.startedThisWeek('own') >= MOST_OWN)
    throw new CliError(
      EXIT.blocked,
      `Your computer did ${MOST_OWN} checks in your own projects in the last seven days, and more are not possible.`,
    );
  // By itself it does only what the person chose to do for others as well.
  if (alone) return rolesAlone(config).filter((role) => role !== 'implementer');
  if (config.adapter === null) throw new CliError(EXIT.setup, NO_ASSISTANT, `Run: ${bin} setup`);
  return ['correctness', 'security', 'final', ...(runsTests(config) ? ['test_run' as const] : [])];
}

function gateLocally(ctx: Context, config: Config): void {
  if (config.paused)
    throw new CliError(
      EXIT.blocked,
      alarmText(ctx) ?? 'You stopped everything.',
      `To continue: ${bin} resume`,
    );
  const missing = missingPermissions(config);
  if (missing.length > 0) {
    throw new CliError(
      EXIT.blocked,
      `No job can start, because you have not agreed to: ${missing.join(', ')}.`,
      `To change that: ${bin} setup`,
    );
  }
}

function weekIsDone(ctx: Context, { budget }: Config): CliError | null {
  const limit = budget.max_jobs_per_week;
  const used = ctx.history.startedThisWeek();
  if (used < limit) return null;
  return new CliError(
    EXIT.blocked,
    `Your weekly limit is reached: ${used} of ${limit} jobs in the last seven days.`,
    `Nothing was asked for. To change the limit: ${bin} setup`,
  );
}

/** What a policy can give to certain people. */
const isNamedRole = (role: Role): boolean => role === 'final' || role === 'security';

/** Only for somebody who wants any job, or exactly one of these. */
async function onlyOwnProjects(ctx: Context, config: Config, wishes: Wishes): Promise<RepoRef[]> {
  if (wishes.issue !== null || !(wishes.role === null || isNamedRole(wishes.role))) return [];
  const { project } = wishes;
  return (await ownProjects(ctx, config)).filter((repo) => !project || repoKey(repo) === repoKey(project));
}

const NO_ASSISTANT = 'You have not chosen which assistant does the work.';

function chosenRoles(config: Config, wanted: Role | null, alone: boolean): Role[] {
  const change = `To change that: ${bin} setup`;
  if (config.roles.length === 0)
    throw new CliError(EXIT.setup, 'You have not chosen how you want to help.', `Run: ${bin} setup`);
  if (wanted !== null && wanted !== 'final' && !config.roles.includes(wanted))
    throw new CliError(EXIT.blocked, `You did not agree to "${ROLE_TEXT[wanted]}".`, change);
  const able = alone ? rolesAlone(config) : possibleRoles(config);
  const possible = able.filter((role) => wanted === null || role === wanted);
  if (possible.length > 0) return possible;
  if (config.adapter === null) throw new CliError(EXIT.setup, NO_ASSISTANT, `Run: ${bin} setup`);
  throw new CliError(EXIT.blocked, 'You have not allowed your assistant to work on jobs.', change);
}

const NOT_ADDED = new CliError(
  EXIT.setup,
  'The final check is only for projects that you added yourself, and only when their maintainer named you.',
  `To add one: ${bin} projects add <owner/name>`,
);

/** A request may name at most 20 repositories. With more, a random 20 keeps every project in play. */
const some = <T>(pool: T[]): T[] => {
  while (pool.length > 20) pool.splice(randomInt(pool.length), 1);
  return pool;
};

function pickRepositories(
  config: Config,
  named: RepoRef | null,
  alone: boolean,
): ClaimRequest['repositories'] {
  if (named !== null && isIgnored(config, named))
    throw new CliError(
      EXIT.blocked,
      `You chose to ignore ${named.owner}/${named.name}.`,
      `To choose it again: ${bin} projects add ${named.owner}/${named.name}`,
    );
  if (named !== null && isNameTaken(config, named))
    throw new CliError(
      EXIT.blocked,
      nameTaken(named),
      `To choose it: ${bin} projects add ${named.owner}/${named.name}`,
    );
  if (named !== null) return [named];
  if (!alone && lacksProject(config)) throw new CliError(EXIT.blocked, NO_PROJECT[0]!, NO_PROJECT[1]!);
  // Nobody sees the offer first, so "any project" needs a yes of its own.
  if (alone && config.projects.length === 0 && !config.any_project)
    throw new CliError(EXIT.blocked, 'You have not chosen a project.', `To choose: ${bin} projects`);
  const pool = config.projects
    .filter((project) => !isIgnored(config, project) && !isNameTaken(config, project))
    .map(({ owner, name }) => ({ owner, name }));
  // An empty list would ask for a job in any project, which this person did not choose.
  if (pool.length === 0 && config.projects.length > 0 && !(alone ? config.any_project : config.wherever))
    throw new CliError(
      EXIT.blocked,
      'This computer takes no more jobs from the projects that you chose.',
      `To see and change them: ${bin} projects list`,
    );
  return some(pool);
}

/** Running tests needs no assistant. Everything else does. */
export async function usableAdapter(
  runner: RunnerPort,
  config: Config,
  roles: Role[],
): Promise<AgentAdapter | null> {
  if (roles.every((role) => role === 'test_run')) return null;
  if (config.adapter === null) throw new CliError(EXIT.setup, NO_ASSISTANT, `Run: ${bin} setup`);
  const adapter = (await runner.adapters()).find((candidate) => candidate.id === config.adapter);
  if (!adapter)
    throw new CliError(
      EXIT.setup,
      `Your settings name an assistant that this program does not know: "${config.adapter}".`,
      `See: ${bin} assistants`,
    );
  if (adapter.support.attended === 'disabled')
    throw new CliError(EXIT.blocked, adapter.support.limits, `See: ${bin} assistants`);
  const found = await adapter.detect();
  if (!found.installed || found.problems.length > 0) {
    throw new CliError(
      EXIT.setup,
      `${adapter.display_name} cannot be used: ${safe(found.problems[0] ?? 'it is not installed', 200)}`,
      `See: ${bin} doctor`,
    );
  }
  return adapter;
}
