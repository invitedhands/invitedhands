import { askToHelpAlone, letItHelp, worksNow } from '../background/ask.ts';
import { isPossible } from '../background/ready.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError } from '../errors.ts';
import { NOBODY_ASKS, WHAT_THE_AI_SEES } from '../strangers.ts';
import { askOneChange } from './ask-setup.ts';
import { connectAsking, OLD_ENOUGH } from './connect.ts';
import { keep } from './keep.ts';
import { nameProjects } from './name-projects.ts';
import { askSetup } from './one-yes.ts';
import { type Typist, yesNo } from './person.ts';
import { draftOf, type QuestionName, summaryOf } from './questions.ts';
import { KEEPS_LOG, limitedBy, missingPermissions, possibleRoles, saidYes, setupGap } from './setup.ts';
import { ABOUT_CHAT } from './to-read.ts';

/** Setting up and changing it in the forms of an assistant. The commands ask the same questions with the same parts. */

/** What a terminal shows before the first question. An assistant says it before the first form, see its tool. */
export const aboutThis = (ctx: Context): string[] => [
  `A job is done on this computer by your own AI assistant, or by this program alone, if you only want to run tests. ${isPossible(ctx) ? 'You decide whether it asks you before each job or helps by itself.' : 'It asks you before each job.'}`,
  WHAT_THE_AI_SEES.join(' '),
  'No password or key is read from this computer, and only maintainers merge.',
  `You need an account at GitHub. ${OLD_ENOUGH}`,
  NOBODY_ASKS,
];

/** The answers themselves leave no job possible, so connecting would lead to nothing. */
const needsAnswers = (config: Config): boolean =>
  missingPermissions(config).length > 0 || possibleRoles(config).length === 0;

export interface Outcome {
  /** A job can be offered now. */
  ready: boolean;
  said: string[];
}

/**
 * From nothing to a computer that can help: the questions, connecting, and whether it helps by itself. What is there
 * already is not asked again, so somebody who stopped in the middle goes on where they were.
 */
export async function setUpHelping(ctx: Context, person: Typist): Promise<Outcome> {
  let config = ctx.configs.load();
  const said: string[] = [];
  let alone: boolean | null = null;
  if (!config || needsAnswers(config)) {
    const board = config?.board ?? null;
    const first = await askSetup(ctx, person, config, { about: aboutThis(ctx) });
    const { answers } = first;
    alone = first.alone;
    const kept = await keep(ctx, config, answers, board);
    said.push(...kept.said, KEEPS_LOG, ...(await nameProjects(ctx, person)));
    config = ctx.requireConfig();
  }
  const limited = limitedBy(config);
  if (limited) said.push(limited);
  if (needsAnswers(config)) return { ready: false, said: [...said, (await setupGap(ctx, config))!] };
  const connected = await connect(ctx, person);
  said.push(...connected.said);
  if (connected.ready && said.length > 0 && hasPlugin(ctx) && !ctx.notices.load().never_ask)
    said.push(MONTHLY);
  if (connected.ready) said.push(...(await offerAlone(ctx, person, alone)));
  return { ready: connected.ready, said };
}

/** Claude Code says so to every program that a plugin starts. */
const hasPlugin = ({ deps }: Context): boolean => Boolean(deps.env.CLAUDE_PLUGIN_ROOT);
const MONTHLY =
  'Once a month, when a conversation begins, one line tells the person what became of their help. It costs nothing, because no AI reads it. If they say "reminders off", it ends.';

/** Whether an assistant may bring up a project, and whether the plugin shows its line. */
export function setReminders(ctx: Context, on: boolean): string {
  ctx.notices.update((notices) => {
    notices.never_ask = !on;
  });
  return on ? REMINDERS.on : REMINDERS.off;
}
const REMINDERS = {
  on: 'Reminders are on. Your assistant may ask you about one project a week. With our plugin, one line a month says what became of your help.',
  off: 'Reminders are off. Nobody asks you about projects, and no line about your help appears by itself.',
};
export const aboutReminders = (ctx: Context): string =>
  ctx.notices.load().never_ask ? REMINDERS.off : REMINDERS.on;

/** Whether finished changes of the person's own AI are shown in the chat. */
export function setReadInChat(ctx: Context, on: boolean): string {
  ctx.configs.update((old) => ({ ...old, read_in_chat: on }));
  return on ? READING.on : READING.off;
}
const READING = {
  on: 'Finished changes are shown in the chat, where your assistant reads them. You still approve each one in a form.',
  off: 'Finished changes open in a read-only page in your browser. Your assistant does not read them.',
};
export const aboutReading = (ctx: Context): string =>
  ctx.configs.load()?.read_in_chat ? READING.on : READING.off;

async function connect(ctx: Context, person: Typist): Promise<Outcome> {
  const config = ctx.requireConfig();
  const identity = await ctx.keys.load();
  if (identity?.enrolled && identity.board === config.board) {
    const gap = await setupGap(ctx, config);
    return { ready: gap === null, said: gap ? [gap] : [] };
  }
  const connected = await connectAsking(ctx, person);
  return connected
    ? { ready: (await setupGap(ctx, ctx.requireConfig())) === null, said: connected.lines }
    : { ready: false, said: ['This computer is not connected yet. Everything else is saved.'] };
}

/** The one yes of the setup covers no login at GitHub, and no jobs on top. It is only offered to somebody with a plan. */
export const WITHOUT_MORE = {
  ...{ any_project: true, github_login: false, open_for_others: false, own_checks: false },
  with_plan: true,
};
const TO_END = 'To end all of it, they say "Stop the volunteer work".';

/** The setup is saved by then, and jobs with a question before each still work. */
async function offerAlone(ctx: Context, person: Typist, answer: boolean | null = null): Promise<string[]> {
  if (saidYes(ctx.requireConfig()) || !isPossible(ctx)) return [];
  try {
    if (answer) await letItHelp(ctx, person, WITHOUT_MORE);
    const on = answer ?? (await askToHelpAlone(ctx, person));
    return on ? [worksNow(ctx), TO_END] : ['The person is asked before each job.'];
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return [error.message];
  }
}

export type Setting = QuestionName | 'by_itself' | 'reminders' | 'read_in_chat';

/** One answer, with the old one above it. */
export async function changeSetting(ctx: Context, person: Typist, wanted: Setting | null): Promise<string[]> {
  const before = ctx.requireConfig();
  if (wanted === 'by_itself') {
    if (!isPossible(ctx)) return ['This version asks before each job. It cannot help by itself yet.'];
    const on = await askToHelpAlone(ctx, person);
    return on ? [worksNow(ctx), TO_END] : ['The person is asked before each job.'];
  }
  if (wanted === 'reminders') {
    const now = aboutReminders(ctx);
    const answer = await person.choose({
      ...{ facts: [now], only: [now] },
      ask: 'Do you want reminders?',
      choices: yesNo('Yes', 'No reminders'),
    });
    return [answer === null ? 'Nothing was changed.' : setReminders(ctx, answer === 'yes')];
  }
  if (wanted === 'read_in_chat') {
    const answer = await person.choose({
      ...{ facts: [ABOUT_CHAT], only: [ABOUT_CHAT] },
      ask: 'Show finished changes in the chat?',
      choices: yesNo('Yes, in the chat', 'No, in the browser'),
    });
    return [answer === null ? 'Nothing was changed.' : setReadInChat(ctx, answer === 'yes')];
  }
  const answers = await askOneChange(ctx, person, before, wanted);
  const { said } = await keep(ctx, before, answers, before.board);
  const named = await nameProjects(ctx, person);
  const config = ctx.requireConfig();
  // With what is off as well, so that switching it off is said.
  const lines = (of: Config): string[] =>
    summaryOf(draftOf(of), { plansToo: true }).map(({ title, answer }) => `${title}: ${answer}`);
  const [now, old] = [lines(config), lines(before)];
  const changed = now.filter((line) => !old.includes(line));
  const limited = limitedBy(config);
  return [
    ...(changed.length > 0 ? [...said, ...changed] : ['Nothing is different from before.']),
    ...named,
    ...(limited ? [limited] : []),
    // Another assistant, for example, needs another yes, so it is asked right here.
    ...(saidYes(before) ? await offerAlone(ctx, person) : []),
  ];
}
