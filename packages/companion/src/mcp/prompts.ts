import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { setupGap } from '../flow/setup.ts';
import { nextStep, stopEverything } from './helping.ts';
import { TOOLS } from './tools.ts';

/**
 * The fixed commands. A person picks them from a list, so no model has to understand what was meant. Programs show them
 * as commands, Claude Code for example with a slash. The standard does not promise that only a person can pick one, so
 * the only one that does something by itself is "stop". The others lead to a form.
 */

export interface PromptHelp {
  canAsk: boolean;
  stopTalk(why: string): Promise<void>;
}
export interface Prompt {
  name: string;
  title: string;
  description: string;
  /** Does something by itself instead of leading to a form. */
  acts?: boolean;
  text(ctx: Context, help: PromptHelp): Promise<string>;
}

const picked = (name: string): string => `The person picked the command "${name}" of ${PRODUCT.name}.`;
const NOTHING_ELSE = 'Do nothing else because of this command.';

const done = (name: string, lines: string[]): string =>
  [`${picked(name)} It is done already. Tell them exactly this. ${NOTHING_ELSE}`, '', ...lines].join('\n');

/** Leads to the form, or to the one command to type when there can be no form. */
function lead(ctx: Context, name: string, tool: string, { canAsk }: PromptHelp): string {
  const found = TOOLS.find((item) => item.name === tool)!;
  if (canAsk)
    return `${picked(name)} Call the tool "${tool}" of ${PRODUCT.name} now. It asks them in a form, and only they can answer. ${NOTHING_ELSE}`;
  const command = 'typed' in found ? found.typed(ctx, {} as never) : 'help';
  return `${picked(name)} Their program cannot show the form for it, so nothing was changed. Tell them to type this in a terminal of their own, and do not type it for them: ${PRODUCT.bin} ${command}`;
}

export const PROMPTS: Prompt[] = [
  {
    name: 'stop',
    title: 'Pause all volunteer work',
    description: 'Pauses all volunteer work at once. Your conversation and everything else go on.',
    acts: true,
    text: async (ctx, { stopTalk }) => done('stop', await stopEverything(ctx, stopTalk)),
  },
  {
    name: 'start',
    title: 'Go on, or do a job now',
    description: 'Goes on after a pause, or looks for a job. You are asked first.',
    async text(ctx, help) {
      const step = await nextStep(ctx);
      return 'said' in step ? done('start', [step.said]) : lead(ctx, 'start', step.tool, help);
    },
  },
  {
    name: 'status',
    title: 'What came of my help',
    description: 'What was done this week, what waits for you, and how much is left.',
    // What a command gives back counts as words of the person, so names of projects come only from the tool.
    text: async () =>
      `${picked('status')} Call the tool "how_is_it_going" of ${PRODUCT.name} now, and tell them in a few short sentences what it says. ${NOTHING_ELSE}`,
  },
  {
    name: 'setup',
    title: 'Set up helping, or change it',
    description: 'Asks how you want to help and how much at most. You can change every answer later.',
    async text(ctx, help) {
      const config = ctx.configs.load();
      const open = !config || (await setupGap(ctx, config)) !== null;
      return lead(ctx, 'setup', open ? 'set_up_helping' : 'change_settings', help);
    },
  },
  {
    name: 'remove',
    title: 'Remove everything of it from this computer',
    description: 'Shows what would be removed, and asks first.',
    text: async (ctx, help) => lead(ctx, 'remove', 'remove_everything', help),
  },
];
