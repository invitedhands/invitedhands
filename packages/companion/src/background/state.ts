import { PRODUCT } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { saidYes } from '../flow/setup.ts';
import { GONE_DAYS } from '../program/came-from.ts';
import { pullRequestLink } from '../state/history.ts';
import { localDay, localTime } from '../terminal.ts';
import { whyItRests } from './presence.ts';
import { isPossible } from './ready.ts';
import { Timer } from './timer.ts';

/** What a person sees about the help in the background: whether it is on, what it did last, and what it waits for. */

const { bin } = PRODUCT;

/** The last ones, newest at the end. Only our own words, numbers, and names that passed the check for names. */
export function openedForOthers(ctx: Context, most: number): string[] {
  const { opened } = ctx.notices.load().for_others;
  if (opened.length === 0) return [];
  return [
    'Your account opened these pull requests, and somebody else wrote the change:',
    ...opened.slice(-most).map((one) => {
      const { at, owner, name, issue, number, written_by } = one;
      return `  ${localDay(at)}, ${owner}/${name} #${issue}, by ${written_by}: ${pullRequestLink(one, number)}`;
    }),
  ];
}

function whoOpens({ consent }: Config): string {
  if (consent.github_login === null) return 'you open them yourself';
  return `opened for you with your GitHub login${consent.open_for_others ? ', also those of changes that somebody else wrote' : ''}`;
}

/** The same for both, in our own words. Null where nothing is wrong. */
function facts(ctx: Context, { any_project: any }: Config) {
  const { looked_at: at, said, hold } = ctx.notices.load().background;
  const where = any ? 'in any project that asks for help' : 'only in the projects that you chose';
  const timer = new Timer(ctx);
  return {
    helps: `This computer helps by itself, ${where}.`,
    entry: timer.on ? timer.where : null,
    waits: hold && `It waits for you. ${hold.text}`,
    rests: whyItRests(ctx),
    last:
      at === null ? 'It has not looked for a job yet.' : `Last look: ${localTime(at)}. ${said ?? ''}`.trim(),
  };
}
const ASKS = 'This computer asks you before each job.';
const NO_ENTRY = 'The entry in the timer is missing, so nothing starts.';

/** Somebody who only moved the program would otherwise never learn why it stopped. */
function whyOff(ctx: Context): string[] {
  const { left_at: at } = ctx.notices.load().background;
  return at === null
    ? []
    : [
        `It helped by itself until ${localDay(at)}. Then it was switched off, because this program had been gone from its folder for ${GONE_DAYS} days.`,
      ];
}

/** For the assistant, which has a tool for the rest. */
export function stateForAssistant(ctx: Context, config: Config): string[] {
  if (!saidYes(config)) return [ASKS, ...whyOff(ctx)];
  const { helps, entry, waits, rests, last } = facts(ctx, config);
  return [helps, ...(entry ? [] : [NO_ENTRY]), ...(waits ? [waits] : []), ...(rests ? [rests] : []), last];
}

/** With the commands for whoever sits at a terminal. */
export function stateOfHelp(ctx: Context, config: Config): string[] {
  if (!saidYes(config))
    return [
      ASKS,
      ...whyOff(ctx),
      ...(isPossible(ctx) ? [`To let it help by itself: ${bin} schedule on`] : []),
    ];
  const { helps, entry, waits, rests, last } = facts(ctx, config);
  return [
    helps,
    `Finished pull requests: ${whoOpens(config)}`,
    entry ? `Entry: ${entry}` : `${NO_ENTRY} To add it again: ${bin} schedule on`,
    ...(config.paused ? [`You stopped everything. To continue: ${bin} resume`] : []),
    ...(waits ? [waits, `To go on: ${bin} resume`] : []),
    ...(rests ? [rests] : []),
    last,
    `To see every job: ${bin} history`,
    `To be asked before each job again: ${bin} schedule off`,
  ];
}
