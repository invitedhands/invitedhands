import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { saidYes } from '../flow/setup.ts';
import type { Notices } from '../state/notices.ts';

/**
 * Somebody may forget that their computer helps, or switch the plugin off and think that this was all. So the help rests
 * when they have not been here for a long time, and goes on when they are back. Only a day is noted, and only on this
 * computer.
 */

type Seen = NonNullable<Notices['background']['seen']>;

const { bin, name } = PRODUCT;
const DAY = 24 * 60 * 60 * 1000;
export const LONGEST_DAYS = 60;

const today = (ctx: Context): string => new Date(ctx.deps.now()).toISOString().slice(0, 10);

/** Null also for a day that has not come yet: the clock was ahead as it was written down. */
function lastSeen(ctx: Context): Seen | null {
  const { seen } = ctx.notices.load().background;
  return seen && seen.day <= today(ctx) ? seen : null;
}

/** Only for somebody whose computer helps by itself. A note is never worth an error. */
function note(ctx: Context, by: Seen['by']): void {
  try {
    const config = ctx.configs.load();
    if (!config || !saidYes(config)) return;
    const seen = lastSeen(ctx);
    // Whoever has our plugin is asked by their conversations, and a command says nothing about those.
    if (by === 'command' && seen?.by === 'conversation') return;
    if (seen?.by === by && seen.day === today(ctx)) return;
    startCounting(ctx, by);
  } catch {
    // Something is wrong with the files. Whatever the person does next says what.
  }
}

function startCounting(ctx: Context, by: Seen['by']): void {
  const day = today(ctx);
  ctx.notices.update((notices) => {
    notices.background.seen = { day, by };
  });
}

/** Their assistant has just started us or uses one of our tools, or its plugin says that a conversation begins. */
export const noteConversation = (ctx: Context): void => note(ctx, 'conversation');

/** Counts only as long as no conversation is known, for somebody who uses nothing but a terminal. */
export function noteCommand(ctx: Context): void {
  if (ctx.attended) note(ctx, 'command');
}

/** For the timer. When nothing is known yet, the days count from now. */
export function mayGoOn(ctx: Context): boolean {
  if (lastSeen(ctx) === null) startCounting(ctx, 'command');
  return whyItRests(ctx) === null;
}

/** For the person, or null as long as it does not rest. */
export function whyItRests(ctx: Context): string | null {
  const seen = lastSeen(ctx);
  // The noted day itself does not count, because nobody knows at which hour of it the person was here.
  if (seen === null || ctx.deps.now() - Date.parse(seen.day) <= (LONGEST_DAYS + 1) * DAY) return null;
  return seen.by === 'conversation'
    ? `It rests, because you have not opened your assistant for ${LONGEST_DAYS} days. It goes on with your next conversation there. To go on now: ${bin} resume`
    : `It rests, because you have not used ${name} for ${LONGEST_DAYS} days. It goes on after any command that you type yourself, also after this one.`;
}
