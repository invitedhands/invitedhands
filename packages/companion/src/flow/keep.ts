import { endedBySetup } from '../background/switch.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { dropKept } from './images.ts';
import { type Answers, needsAssistant, saveAnswers } from './setup.ts';

/** An assistant that nobody is signed in to does no job, so this is said at once. */
async function signInFirst(ctx: Context, config: Config): Promise<string[]> {
  if (config.adapter === null || !needsAssistant(config.roles)) return [];
  const adapters = await (await ctx.deps.runner()).adapters();
  const adapter = adapters.find((item) => item.id === config.adapter);
  if ((await adapter?.authStatus())?.state !== 'signed_out') return [];
  return [`Sign in to ${adapter!.display_name} first. Until then, it can do no job.`];
}

/** Saves the answers and does what follows from them. Returns what the person has to know. */
export async function keep(
  ctx: Context,
  before: Config | null,
  answers: Answers,
  board: string | null,
): Promise<{ config: Config; said: string[] }> {
  const config = saveAnswers(ctx, answers, board);
  const said = [
    'Saved.',
    ...(await dropKept(ctx, before, config)),
    ...(await endedBySetup(ctx, before, config)),
    ...(await signInFirst(ctx, config)),
  ];
  return { config, said };
}
