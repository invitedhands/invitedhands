import { PRODUCT, type RepoEntry, repoKey } from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import {
  type ConditionView,
  DECISION_TEXT,
  describeCondition,
  licenceLink,
  viewConditions,
} from '../conditions.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode, messageOf } from '../errors.ts';
import { aboutReading, aboutReminders, setReadInChat, setReminders } from '../flow/helping.ts';
import { lacksProject, NO_PROJECT, noneChosenAnyMore, saidYes, whomText } from '../flow/setup.ts';
import { ABOUT_CHAT } from '../flow/to-read.ts';
import { boardFor, listed, noBoard, register } from '../maintainer/listing.ts';
import { isNameTaken, takenNames } from '../names.ts';
import {
  addProject,
  fetchRepositories,
  ignoreProject,
  indexByKey,
  isChosen,
  isIgnored,
  repoArgument,
  seatsWanted,
  wanted,
} from '../repositories.ts';
import { table } from '../terminal.ts';
import { projectArgument } from './inbox.ts';

const { bin } = PRODUCT;

/** The list, or a sentence that says why there is none. Local commands keep working without a board. */
export async function tryRepositories(
  ctx: Context,
  config: Config,
): Promise<{ entries: RepoEntry[]; problem: string | null }> {
  try {
    return { entries: await fetchRepositories(ctx, config), problem: null };
  } catch (error) {
    return { entries: [], problem: messageOf(error) };
  }
}

export function conditionJson(view: ConditionView): Record<string, unknown> {
  const { condition } = view.entry;
  return {
    repository: `${view.entry.owner}/${view.entry.name}`,
    applies_to: condition.applies_to,
    contributions_per_month: condition.contributions_per_month,
    licence: licenceLink(view.entry),
    alternative_url: condition.alternative_url ?? null,
    status: condition.status,
    binding:
      condition.status === 'declared'
        ? 'as far as the licence text says so'
        : 'no, the published licence already allows use',
    decision: view.decision,
  };
}

async function list(ctx: Context, args: Args): Promise<ExitCode> {
  const { term } = ctx;
  const { entries, problem } = args.flag('offline')
    ? { entries: [], problem: 'Offline: the board was not asked.' }
    : await tryRepositories(ctx, ctx.requireConfig());
  const config = ctx.requireConfig();
  const known = indexByKey(entries);
  const visible = entries.filter((entry) => !config.ignored_projects.includes(repoKey(entry)));
  const conditions = await viewConditions(ctx, config, visible);
  const voluntary = visible.filter((entry) => entry.condition === null);
  term.print(`This computer helps ${whomText(config)}.`);
  if (config.projects.length > 0) term.print('Projects you chose:');
  else if (lacksProject(config)) term.print(NO_PROJECT[1]!);
  if (config.projects.length > 0) {
    term.print(
      table(
        config.projects.map((project) => {
          const entry = known.get(repoKey(project));
          const state = entry ? wanted(entry) : problem ? 'unknown' : 'does not take part here';
          const refused = isIgnored(config, project)
            ? 'this computer takes no jobs from it'
            : isNameTaken(config, project)
              ? 'another project has this name now'
              : null;
          return [`  ${project.owner}/${project.name}`, refused ?? state];
        }),
      ),
    );
  }
  const taken = takenNames(config);
  if (taken.length > 0) term.print('', ...taken, `To choose one: ${bin} projects add <owner/name>`);
  const others = voluntary.filter((entry) => !isChosen(config, entry));
  if (others.length > 0) {
    term.print(
      '',
      'Other projects that welcome help:',
      table(others.slice(0, 50).map((entry) => [`  ${entry.owner}/${entry.name}`, wanted(entry)])),
    );
    if (others.length > 50) term.print(`  and ${others.length - 50} more`);
  }
  if (conditions.length > 0) {
    term.print('', 'Projects that ask for something in return, in their licence:');
    for (const view of conditions) {
      term.print(
        '',
        ...describeCondition(view.entry).map((line) => `  ${line}`),
        `    ${DECISION_TEXT[view.decision]}`,
      );
    }
    term.print('', `To decide about one: ${bin} terms <owner/name>`);
  }
  if (config.ignored_projects.length > 0) term.print('', `Ignored: ${config.ignored_projects.join(', ')}`);
  if (problem) term.print('', problem);
  // Listing them in full is the explanation, so a later notice would only repeat it.
  if (conditions.length > 0 && ctx.attended) {
    ctx.notices.update((notices) => {
      for (const view of conditions)
        if (!view.shown)
          notices.conditions[repoKey(view.entry)] = {
            digest: view.digest,
            shown_at: ctx.deps.now(),
            decision: null,
          };
    });
  }
  return EXIT.ok;
}

/** Needs no setup, because a maintainer who only wants help is no volunteer. */
async function registerProject(ctx: Context, args: Args): Promise<ExitCode> {
  const repo = projectArgument(ctx, args.rest[0], 'projects register');
  const board = await boardFor(ctx, args.text('board'));
  if (board === null) throw noBoard(ctx, `projects register ${repo.owner}/${repo.name}`);
  const entry = await register(ctx, repo, board);
  const known = !entry.accepting || seatsWanted(entry) > 0;
  ctx.term.print(listed(entry), ...(known ? [`At this moment it ${wanted(entry)}.`] : []));
  return EXIT.ok;
}

const projects: Command = {
  name: 'projects',
  summary: 'See and choose the projects you want to help.',
  usage: [
    'projects list',
    'projects add <owner/name>',
    'projects remove <owner/name>',
    'projects ignore <owner/name>',
    'projects register <owner/name>',
  ],
  about: [
    'The list of projects that take part is downloaded whole and compared on this computer. Your choices are saved here.',
    'The names of the projects that you chose leave this computer only when you ask for a job.',
    '',
    '"register" puts a project on that list. It is for maintainers, and for everybody else who knows a project that',
    'welcomes help. It sends the name to the board, which reads the public file of that project itself. It needs no',
    'setup and no account.',
  ],
  options: {
    offline: { type: 'boolean', help: 'Do not contact the board.' },
    board: {
      type: 'string',
      value: 'url',
      help: 'Only for register: address of the board. Default: the one this computer knows.',
    },
  },
  actions: ['list', 'add', 'remove', 'ignore', 'register'],
  defaultAction: 'list',
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    if (args.action === 'list') return list(ctx, args);
    const { term } = ctx;
    if (args.action === 'register') return registerProject(ctx, args);
    const config = ctx.requireConfig();
    const repo = repoArgument(args.rest[0], `projects ${args.action}`);
    const name = `${repo.owner}/${repo.name}`;
    if (args.action === 'add') {
      ctx.refuseAgents('Choosing a project');
      ctx.configs.update((old) => addProject(old, repo, 'manual'));
      term.print(
        `Added ${name}. ${saidYes(config) ? 'This computer helps by itself, so a job there can start without asking you.' : 'Nothing starts by itself.'} To look for a job there: ${bin} work --project ${name}`,
      );
    } else if (args.action === 'ignore') {
      const after = ctx.configs.update((old) => ignoreProject(old, repo));
      term.print(
        `${name} is ignored: no jobs and no messages about it. To undo: ${bin} projects add ${name}`,
        ...noneChosenAnyMore(config, after),
      );
    } else {
      if (!isChosen(config, repo)) throw new CliError(EXIT.problem, `${name} is not on your list.`);
      const after = ctx.configs.update((old) => ({
        ...old,
        projects: old.projects.filter((project) => repoKey(project) !== repoKey(repo)),
      }));
      term.print(`Removed ${name} from your list.`, ...noneChosenAnyMore(config, after));
    }
    return EXIT.ok;
  },
};

const reminders: Command = {
  name: 'reminders',
  summary: 'Choose whether your assistant may ask you about projects.',
  usage: ['reminders', 'reminders off', 'reminders on'],
  about: [
    'If you connected your assistant, it may ask you about a project that you use and that welcomes help: one project a',
    'week at most. Our plugin for Claude Code also shows one line a month about what became of your help. Here you turn',
    'both off, and on again. Nothing starts by it.',
  ],
  options: {},
  actions: ['show', 'on', 'off'],
  defaultAction: 'show',
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    ctx.requireConfig();
    if (args.action === 'on') ctx.refuseAgents('Turning reminders on');
    if (args.action !== 'show') setReminders(ctx, args.action === 'on');
    const other = ctx.notices.load().never_ask ? 'on' : 'off';
    ctx.term.print(aboutReminders(ctx), `To turn them ${other}: ${bin} reminders ${other}`);
    return EXIT.ok;
  },
};

const readInChat: Command = {
  name: 'read-in-chat',
  summary: 'Choose whether finished changes are shown in the chat of your assistant.',
  usage: ['read-in-chat', 'read-in-chat off', 'read-in-chat on'],
  about: [
    'When your own AI has finished a change, it opens in a read-only page in your browser, and your assistant never reads',
    'it. You can have it shown in the chat instead. Your assistant reads it then, and text inside a change could try to',
    'steer what it says about it. You still approve each change in a form.',
  ],
  options: {},
  actions: ['show', 'on', 'off'],
  defaultAction: 'show',
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const config = ctx.requireConfig();
    if (args.action === 'on') {
      ctx.refuseAgents('Showing changes in the chat');
      ctx.term.print(ABOUT_CHAT);
    }
    if (args.action !== 'show') setReadInChat(ctx, args.action === 'on');
    const on = args.action === 'show' ? config.read_in_chat : args.action === 'on';
    ctx.term.print(
      aboutReading(ctx),
      `To turn it ${on ? 'off' : 'on'}: ${bin} read-in-chat ${on ? 'off' : 'on'}`,
    );
    return EXIT.ok;
  },
};

export const projectCommands = [projects, reminders, readInChat];
