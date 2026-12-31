import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import type { AgentAdapter, AuthStatus } from '../contracts.ts';
import { rolesAlone, setupGap } from '../flow/setup.ts';
import { whyNotAlone, whyNotWithLogin } from '../runner/alone.ts';
import { safe } from '../terminal.ts';

/**
 * What has to be true before a job may start while nobody is there. Asked before the person is asked, and again each
 * time. Nobody is offered something that would not work on their computer.
 */

/** Mine first, and all others only after a yes of its own. */
export const hasProjects = (config: Config): boolean => config.any_project || config.projects.length > 0;

/**
 * Whether the real program offers it. It waits for the security review of everything in this folder. The tests put their
 * own timer in place, so they do not need it.
 */
export const OFFERED = false;

/** Whether this program can do it at all here. */
export const isPossible = ({ deps }: Context): boolean =>
  deps.system !== undefined && deps.system.jobs !== false;

async function assistantOf(ctx: Context, { adapter }: Config): Promise<AgentAdapter | null> {
  const all = await (await ctx.deps.runner()).adapters();
  return all.find(({ id }) => id === adapter) ?? null;
}

/** With what their assistant is paid for, as far as its program says it. */
export const loginOf = async (ctx: Context, config: Config): Promise<AuthStatus['method']> =>
  (await (await assistantOf(ctx, config))?.authStatus())?.method ?? 'unknown';

/** What somebody has to know who uses a plan and not a key. Read from the login of now. */
const PLAN_RULES: Readonly<Record<string, string>> = {
  anthropic:
    "Claude's rules do not say clearly whether a plan may work while you are away. Anthropic could limit your account. With an API key it is clearly allowed, but costs money for each job. If you switched on paid credits, a job with your plan can cost money too, once the plan is used up.",
};
/** The same in a few words, for a form that shows only four rows. Other limits come from the adapters as they are. */
export const planBriefly = (plan: string): string =>
  plan === PLAN_RULES.anthropic ? 'Anthropic could limit your account.' : `About your plan: ${plan}`;
/** `login`: when it was read just now, because the assistant's program needs a moment for each answer. */
export async function aboutTheirPlan(
  ctx: Context,
  config: Config,
  login?: AuthStatus['method'],
): Promise<string | null> {
  const adapter = await assistantOf(ctx, config);
  if (!adapter || (login ?? (await loginOf(ctx, config))) !== 'plan') return null;
  return PLAN_RULES[adapter.provider] ?? adapter.support.limits;
}

/** Also before anything is saved: `config` can be what would be saved. */
export async function whyNotThisAssistant(ctx: Context, config: Config): Promise<string | null> {
  const adapter = await assistantOf(ctx, config);
  if (!adapter) return 'You have not chosen an assistant.';
  const { display_name: name } = adapter;
  // Whether the person said yes is another question.
  const asked = { ...config, schedule: { enabled: true }, consent: { ...config.consent, unattended: 0 } };
  const unable = whyNotAlone(asked, adapter);
  if (unable) return `${name}: ${unable}`;
  const { installed, problems } = await adapter.detect();
  if (!installed || problems.length > 0)
    return `${name} cannot be used: ${safe(problems[0] ?? 'it is not installed', 200)}`;
  const login = await adapter.authStatus();
  if (login.state === 'signed_out') return `You are not signed in to ${name}.`;
  const barred = whyNotWithLogin(config, adapter, login);
  return barred && `${name}: ${barred}`;
}

/** One sentence, or null when a job could start by itself. Starts the assistant's program, but no AI. */
export async function whyNotReady(ctx: Context, config: Config): Promise<string | null> {
  if (!isPossible(ctx)) return 'This version cannot do that yet.';
  const gap = await setupGap(ctx, config);
  if (gap) return gap;
  if (rolesAlone(config).length === 0)
    return 'Tests of projects run only while you are here, because they start code that you do not know.';
  return whyNotThisAssistant(ctx, config);
}

/** Shown wherever somebody could be tricked by a message about their pull request. */
export const NOBODY_NEEDS_YOU =
  'No project needs anything from you. If somebody asks you to run, install or sign something because of a pull request, it is not from us: do nothing.';
