import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { connectAsking } from '../flow/connect.ts';
import { MOST_OWN, ownOnTop } from '../flow/last-look.ts';
import type { Typist } from '../flow/person.ts';
import { agreed, answersOf, NOTHING } from '../flow/questions.ts';
import { agentsHere, configFor, saidYes, saveAnswers, setupGap } from '../flow/setup.ts';
import type { Mine } from '../maintainer/basics.ts';
import { hasAssistant } from '../maintainer/suggest.ts';
import { MINE_BY_ITSELF } from '../maintainer/words.ts';
import { addProject, isChosen } from '../repositories.ts';
import { plural } from '../terminal.ts';
import { letItHelp } from './ask.ts';
import { aboutTheirPlan, isPossible, loginOf, planBriefly, whyNotThisAssistant } from './ready.ts';
import { Timer } from './timer.ts';

/**
 * Whoever names themselves for the final check wants their AI to do it, and not to type a command for each change. One
 * yes covers that and nothing else, so it is only offered where this computer would then do nothing else by itself.
 */

const { bin } = PRODUCT;
/**
 * For what does not count as their own, such as the check in a project of an organisation. Small, because it stays their
 * limit when they decide later to help others.
 */
const JOBS = 5;

export interface MyChecks {
  repos: RepoRef[];
  /** Null when this computer helps by itself already, and only these checks are new. */
  fresh: Config | null;
  /** What has to be said about their plan. */
  plan: string;
  most: number;
}

const usual = (agent: string) =>
  answersOf(
    agreed({
      ...NOTHING,
      ...{ where: 'mine', help: ['review'], plans: false, agent, amount: { jobs: JOBS, minutes: 15 } },
    }),
  );
const withProjects = (config: Config, repos: RepoRef[]): Config =>
  repos.reduce((now, repo) => addProject(now, repo, 'manual'), config);

/** Switched on, it would only check changes, and only in these projects. */
const nothingElse = ({ wherever, roles, projects }: Config, repos: RepoRef[]): boolean =>
  wherever === false &&
  roles.every((role) => role === 'correctness' || role === 'security') &&
  projects.every((one) => isChosen({ projects: repos } as Config, one));

async function startingPoint(ctx: Context, repos: RepoRef[]): Promise<Config | null> {
  const config = ctx.configs.load();
  if (config) return saidYes(config) || nothingElse(config, repos) ? withProjects(config, repos) : null;
  const { only } = await agentsHere(ctx);
  return only === null ? null : withProjects(configFor(ctx, usual(only)), repos);
}

const isOn = (config: Config): boolean => saidYes(config) && ownOnTop(config);

/** How the checks begin that the policy of this project gives to this person. */
export async function howMine(ctx: Context, repo: RepoRef | null): Promise<Mine> {
  const config = ctx.configs.load();
  if (config && repo && isOn(config) && (config.any_project || isChosen(config, repo))) return 'by_itself';
  return isPossible(ctx) && (await hasAssistant(ctx)) ? 'possible' : 'typed';
}

/** For a project more, after a yes that was given already. False when there is no such yes. */
export function addMine(ctx: Context, repos: RepoRef[]): boolean {
  const config = ctx.configs.load();
  if (!config || !isOn(config)) return false;
  ctx.configs.update((old) => withProjects(old, repos));
  return true;
}

/** Null when one yes would cover more or less than it says, or when it cannot work on this computer. */
export async function mayCheckMine(ctx: Context, repos: RepoRef[]): Promise<MyChecks | null> {
  if (!isPossible(ctx) || repos.length === 0) return null;
  const config = await startingPoint(ctx, repos);
  if (!config || (config.board ?? ctx.usualBoard) === null) return null;
  if (saidYes(config) && (ownOnTop(config) || config.consent.with_plan !== true)) return null;
  // With another way to pay, each check costs money, and that is a question of its own.
  const plan = await aboutTheirPlan(ctx, config, await loginOf(ctx, config).catch(() => 'unknown' as const));
  if (plan === null || (await whyNotThisAssistant(ctx, config)) || (await new Timer(ctx).whyNot()))
    return null;
  const on = saidYes(config);
  return {
    ...{ repos, plan, fresh: on ? null : config },
    most: MOST_OWN + (on ? 0 : config.budget.max_jobs_per_week),
  };
}

/** Everything that follows from the yes. */
export function aboutMine(ctx: Context, { fresh, plan, most }: MyChecks): string {
  const minutes = (fresh ?? ctx.requireConfig()).budget.max_minutes_per_job;
  return [
    `Your AI starts without asking you, and sends each result without showing it to you first: at most ${plural(most, 'check')} a week${fresh ? '' : ', on top of the jobs that you allowed'}, ${plural(minutes, 'minute')} each, on your plan and any paid credits.`,
    'That holds for the security review too, if you name yourself for it.',
    'If an employer or school pays for the plan, ask them first. Your GitHub name is public.',
    ...(fresh ? [`One entry is added to ${new Timer(ctx).where}.`] : []),
    planBriefly(plan),
  ].join(' ');
}

const GO_ON = `To go on later: ${bin} connect, and then ${bin} ${MINE_BY_ITSELF}`;

/** After the yes. True when it works now. */
export async function checkMine(ctx: Context, person: Typist, wanted: MyChecks): Promise<boolean> {
  const { repos, fresh } = wanted;
  if (!fresh) {
    ctx.configs.update((old) => ({
      ...withProjects(old, repos),
      consent: { ...old.consent, own_checks: ctx.deps.now() },
    }));
    person.tell('', `Your AI makes these checks by itself from now on. To end that: ${bin} schedule off`);
    return true;
  }
  if (!ctx.configs.load()) saveAnswers(ctx, usual(fresh.adapter!), null);
  ctx.configs.update((old) => withProjects(old, repos));
  const connected = await connectAsking(ctx, person);
  person.tell('', ...(connected?.lines ?? ['This computer is not connected yet.']));
  const gap = await setupGap(ctx, ctx.requireConfig());
  if (!connected || gap) {
    person.tell(...(gap ? [gap] : []), GO_ON);
    return false;
  }
  await letItHelp(ctx, person, {
    ...{ any_project: false, github_login: false, open_for_others: false },
    ...{ own_checks: true, with_plan: true },
  });
  return true;
}
