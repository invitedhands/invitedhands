import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { tryRepositories } from '../commands/projects.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { alarmText, resume } from '../flow/alarm.ts';
import { changeSetting, setReminders, setUpHelping } from '../flow/helping.ts';
import { howItGoes } from '../flow/how-it-goes.ts';
import { type Typist, yesNo } from '../flow/person.ts';
import { QUESTIONS } from '../flow/questions.ts';
import { removeAsking } from '../flow/remove.ts';
import { noneChosenAnyMore, saidYes, setupGap } from '../flow/setup.ts';
import { showSent } from '../flow/show-sent.ts';
import { jobRuns, pauseAll, untilOver } from '../flow/stop.ts';
import { openFinished } from '../flow/waiting.ts';
import { isNameTaken } from '../names.ts';
import {
  addProject,
  ignoreProject,
  indexByKey,
  isChosen,
  isIgnored,
  nameInRow,
  wanted,
} from '../repositories.ts';
import { warningsForModel } from '../watch/lines.ts';
import { NOT_AGAIN } from './patience.ts';
import {
  define,
  defineAsking,
  nothing,
  type Outcome,
  repoOrProblem,
  repository,
  TELL,
  type Tool,
} from './tool.ts';

/**
 * Everything around the jobs of a volunteer. What makes the help less is done at once: a text that fooled the model costs
 * a job at most. What makes it more, or cannot be undone, only the person can answer.
 */

const { bin, name: product } = PRODUCT;

/** Somebody who says "stop" in the middle of other work means that other work. */
const ONLY_IF_MEANT =
  'Only when the person names volunteering or this program, or answers a question about it. A plain "stop", "go on", "status" or "remove everything" is about the work of your conversation and never means this. If it is not clear, ask one short question first.';

/** The forms are small. So whatever they leave out has to be said before the first one. */
const SAY_FIRST =
  'Before you call it, tell them in a few short sentences: they need an account at GitHub that is at least a year old, and the noticeboard looks once at its public pull requests. A job is done on this computer by their own assistant, or by this program alone if they only run tests. The AI for a job sees only the public project and the task, and gets no tool that reaches their files or the internet. No password or key is read. Only maintainers merge. A small text at GitHub (a gist) shows that their GitHub name is theirs, and if the program "gh" by GitHub is signed in here, it can create that text after a yes, without showing its login to this program.';

const NOT_SET_UP = 'Volunteering is not set up on this computer.';
const SET_UP_FIRST = 'If the person wants to take part, call set_up_helping.';

/** Closing a form is an answer and no failure. */
async function unlessClosed(ask: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof CliError) || error.exit !== EXIT.declined) throw error;
    return { done: false, said: [error.message], next: NOT_AGAIN };
  }
}

export async function stopEverything(
  ctx: Context,
  stopTalk: (why: string) => Promise<void>,
): Promise<string[]> {
  const config = ctx.configs.load();
  if (config) pauseAll(ctx);
  // Work in an own project needs no settings.
  await stopTalk('you stopped everything');
  if (!config) return [`${NOT_SET_UP} Nothing of it can run.`];
  return [
    config.paused ? 'Volunteer work was paused already.' : 'Volunteer work is paused.',
    ...(await untilOver(ctx)),
    `Nothing else was touched. To go on, ask for it here, or type: ${bin} resume`,
  ];
}

/** For a model, so nothing in it was written by anybody else. */
export async function going(ctx: Context, days?: number): Promise<Outcome> {
  const config = ctx.configs.load();
  if (!config)
    return {
      set_up: false,
      first: warningsForModel(ctx),
      said: [NOT_SET_UP],
      next: SET_UP_FIRST,
    };
  const found = await howItGoes(ctx, days);
  return {
    set_up: true,
    ...found,
    next: 'Say "first" before everything else, if there is something in it. Then "you_checked", if there is something in it: it is the only thanks for a review, so say it with its link. Then two or three short sentences about the jobs, what waits for the person, and how much is left. Leave out what is empty, and the settings unless the person asked for them. For a change that waits, open_finished_change asks the person.',
  };
}

async function aboutProject(ctx: Context, config: Config, repo: RepoRef): Promise<string[]> {
  const name = nameInRow(repo);
  const { entries, problem } = await tryRepositories(ctx, config);
  const entry = indexByKey(entries).get(`${repo.owner}/${repo.name}`.toLowerCase());
  return [
    // First, so that nothing about the project can push it away.
    saidYes(config)
      ? 'This computer helps by itself, so a job there can start without asking you.'
      : 'You are asked before each job.',
    entry
      ? `${name} takes part. At this moment it ${wanted(entry)}.`
      : problem
        ? `Nobody could look now whether ${name} takes part.`
        : `${name} does not take part yet, so no jobs come from it for now.`,
    ...(entry?.condition
      ? [
          `It asks for something in return, in its licence. Choosing it here does not agree to that. To read it: ${bin} terms ${repo.owner}/${repo.name}`,
        ]
      : []),
    ...(isNameTaken(config, repo)
      ? ['The project that you chose before had this name. It belongs to another project now.']
      : []),
    ...(isIgnored(config, repo) ? ['You said before that you do not want to hear about it.'] : []),
    'Your limits stay as they are.',
  ];
}

const HOLD = 'It waits for you.';

async function goOn(ctx: Context, person: Typist): Promise<Outcome> {
  const config = ctx.configs.load();
  if (!config) return { going: false, said: [NOT_SET_UP], next: SET_UP_FIRST };
  const { hold } = ctx.notices.load().background;
  if (!config.paused && !hold)
    return {
      going: true,
      said: ['Volunteer work is not paused.'],
      next: saidYes(config) ? TELL : 'If the person asked for a job now, call next_session.',
    };
  const alarm = alarmText(ctx);
  const answer = await person.choose({
    facts: [
      // First, so that no long alarm or reason can push it off the first page.
      saidYes(config)
        ? 'After a yes, this computer looks for jobs by itself again, within your limits.'
        : 'After a yes, jobs are possible again. None starts without your yes to it.',
      ...(alarm ? [alarm] : []),
      ...(hold ? [`${HOLD} ${hold.text}`] : []),
    ],
    ask: 'Go on with the volunteer work?',
    choices: yesNo('Yes, go on', 'No, leave it paused'),
  });
  if (answer !== 'yes') return { going: false, said: ['It stays paused.'], next: NOT_AGAIN };
  resume(ctx);
  return { going: true, said: ['Volunteer work goes on.'] };
}

export const HELPING: Tool[] = [
  defineAsking({
    name: 'set_up_helping',
    title: 'Set up helping open source',
    description: `For a person who wants to help open-source projects with their own AI plan. Asks them how, how much at most, and what they allow, and connects this computer. ${SAY_FIRST} Each question appears in a form of their program, and only they can answer. It goes on where they stopped. If they create the gist themselves, they type its address into a form: never ask for it in the chat.`,
    input: nothing,
    ask: (ctx, _input, person) =>
      unlessClosed(async () => {
        const { ready, said } = await setUpHelping(ctx, person);
        if (ready && said.length === 0)
          return {
            ready,
            said: ['Everything is set up already.'],
            next: `If the person wants to change an answer, call change_settings. For another GitHub name, they type two commands themselves: ${bin} disconnect, and then ${bin} connect`,
          };
        // Closing it here is no refusal: people look up what a gist is, and no wrong key connects anything.
        return {
          ready,
          said,
          next: ready
            ? `${TELL} If they want to choose a project, call list_projects and then choose_project. For a job now, call next_session.`
            : `${TELL} It is not finished, and they can go on at any time with set_up_helping. Do not press them.`,
        };
      }),
    typed: (ctx) => (ctx.configs.load() ? 'connect' : 'setup'),
  }),
  defineAsking({
    name: 'change_settings',
    title: 'Change one setting of the volunteer work',
    description:
      'Shows the person one of their answers from the setup, and they change it in a form. Use it for "two more jobs a week", "also run tests" or "do it in the background". "setting" only says what it is about: help (review changes, write changes, run tests), plans, agent (which assistant), amount (jobs a week and minutes), network, agent_use, attribution, keep_images, by_itself (without asking before each job), reminders (whether you may bring up a project), read_in_chat (show finished changes of their own AI in this chat, which means you read them). Leave it out when it is not clear, and they pick.',
    input: z.strictObject({
      setting: z.enum([...QUESTIONS, 'by_itself', 'reminders', 'read_in_chat']).optional(),
    }),
    ask: (ctx, { setting }, person) =>
      unlessClosed(async () => ({
        done: true,
        said: await changeSetting(ctx, person, setting ?? null),
        next: TELL,
      })),
    typed: (_ctx, { setting }) =>
      setting === 'by_itself'
        ? 'schedule on'
        : setting === 'reminders'
          ? 'reminders on'
          : setting === 'read_in_chat'
            ? 'read-in-chat on'
            : 'setup',
  }),
  defineAsking({
    name: 'choose_project',
    title: 'Choose a project to help',
    description:
      'Asks the person whether they want to help this project. Call it when they named one. It starts no job.',
    input: z.strictObject({ repository }),
    async ask(ctx, input, person) {
      const repo = repoOrProblem(input.repository);
      const name = `${repo.owner}/${repo.name}`;
      const config = ctx.requireConfig();
      if (isChosen(config, repo) && !isIgnored(config, repo) && !isNameTaken(config, repo))
        return { chosen: true, said: [`${name} is one of the chosen projects already.`] };
      const answer = await person.choose({
        facts: await aboutProject(ctx, config, repo),
        ask: `Do you want to help ${nameInRow(repo)}?`,
        choices: yesNo(`Yes, help ${name}`, 'No'),
      });
      if (answer !== 'yes') return { chosen: false, said: ['Nothing was changed.'], next: NOT_AGAIN };
      ctx.configs.update((old) => addProject(old, repo, 'manual'));
      return { chosen: true, said: [`${name} is chosen.`], next: 'For a job now, call next_session.' };
    },
    typed: (_ctx, input) => {
      const { owner, name } = repoOrProblem(input.repository);
      return `projects add ${owner}/${name}`;
    },
  }),
  define({
    name: 'ignore_project',
    title: 'Leave a project alone',
    description:
      'No more jobs from this project and no more questions about it. Done at once. Call it when the person wants nothing to do with a project any more.',
    input: z.strictObject({ repository }),
    reads: false,
    async run(ctx, input) {
      const repo = repoOrProblem(input.repository);
      const name = `${repo.owner}/${repo.name}`;
      const config = ctx.requireConfig();
      const after = ctx.configs.update((old) => ignoreProject(old, repo));
      const last = ctx.history.read().entries.at(-1);
      const running =
        last?.outcome === 'started' &&
        `${last.owner}/${last.name}`.toLowerCase() === name.toLowerCase() &&
        jobRuns(ctx);
      return {
        said: [
          isIgnored(config, repo)
            ? `${name} was left alone already.`
            : `No more jobs from ${name}, and no more questions about it.`,
          ...noneChosenAnyMore(config, after),
          ...(running ? ['A job for it is running right now. stop_everything ends it.'] : []),
          'To take that back, the person can ask you to help that project again.',
        ],
        next: TELL,
      };
    },
  }),
  define({
    name: 'reminders_off',
    title: 'No more reminders',
    description:
      'Nobody brings up a project any more, and the line about the volunteer work that appears once a month when a conversation begins ends as well. Done at once. Call it when the person says "reminders off" or that they do not want to be asked again. The work itself goes on.',
    input: nothing,
    reads: false,
    async run(ctx) {
      return { said: [setReminders(ctx, false)], next: TELL };
    },
  }),
  define({
    name: 'how_is_it_going',
    title: 'What came of the volunteer work',
    online: true,
    description: `The last days in a few sentences: what was done, what became of it, what waits for the person, how much is left, what they promised, and their settings. Changes nothing. ${ONLY_IF_MEANT}`,
    input: z.strictObject({
      days: z
        .int()
        .min(1)
        .max(365)
        .default(7)
        .describe('How many days to look back. More only when the person asks.'),
    }),
    run: (ctx, { days }) => going(ctx, days),
  }),
  defineAsking({
    name: 'show_what_was_sent',
    title: 'Show what was sent',
    description:
      'Shows the person, in a window of their program, word for word what was sent for one of their jobs. You do not get the text, because parts of it were written by strangers.',
    input: nothing,
    online: false,
    async ask(ctx, _input, person) {
      const seen = await showSent(ctx, person);
      return seen === null
        ? { shown: 0, said: ['Nothing was sent from this computer yet.'] }
        : { shown: seen, next: 'The person has read it. Go on with what they say.' };
    },
    typed: () => 'history --sent 1',
  }),
  defineAsking({
    name: 'open_finished_change',
    title: 'Open the pull request of a finished change',
    description:
      'For a change of this person that others have checked and that waits for them, see "waits_for_you" in how_is_it_going. Shows it and asks before anything is sent. The last click is theirs, on GitHub. Do not open the pull request yourself.',
    input: nothing,
    async ask(ctx, _input, person) {
      const { note } = await openFinished(ctx, person);
      return { said: [note], next: TELL };
    },
    typed: () => 'status',
  }),
  define({
    name: 'stop_everything',
    title: 'Pause all volunteer work',
    description: `Pauses all volunteer work of ${product} at once, also a job that is running. Nothing of your conversation is touched. ${ONLY_IF_MEANT}`,
    input: nothing,
    reads: false,
    async run(ctx, _input, { stopTalk }) {
      return { said: await stopEverything(ctx, stopTalk), next: 'Tell the person exactly this.' };
    },
  }),
  defineAsking({
    name: 'go_on',
    title: 'Go on after a pause',
    description: `Asks the person whether the volunteer work of ${product} may go on after it was paused. ${ONLY_IF_MEANT}`,
    input: nothing,
    online: false,
    ask: (ctx, _input, person) => goOn(ctx, person),
    typed: () => 'resume',
  }),
  defineAsking({
    name: 'remove_everything',
    title: `Remove ${product} from this computer`,
    description: `Asks the person whether everything that ${product} saved on this computer should be removed, and says afterwards what is gone. It cannot be undone. ${ONLY_IF_MEANT}`,
    input: nothing,
    destroys: true,
    async ask(ctx, _input, person) {
      const { removed, lines, closed } = await removeAsking(ctx, person);
      return { removed, said: lines, next: closed ? NOT_AGAIN : TELL };
    },
    typed: () => 'uninstall',
  }),
];

/** Which question comes next for somebody who picked "start". */
export async function nextStep(ctx: Context): Promise<{ tool: string } | { said: string }> {
  const config = ctx.configs.load();
  if (!config) return { tool: 'set_up_helping' };
  if (config.paused || ctx.notices.load().background.hold) return { tool: 'go_on' };
  if ((await setupGap(ctx, config)) !== null) return { tool: 'set_up_helping' };
  return saidYes(config)
    ? { said: 'Volunteer work is not paused. This computer helps by itself.' }
    : { tool: 'next_session' };
}
