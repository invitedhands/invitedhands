import { DigestSchema, PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { askToHelpAlone } from '../background/ask.ts';
import { COMMAND } from '../background/entry.ts';
import { inOurWords, look } from '../background/look.ts';
import { aboutMine, addMine, checkMine, mayCheckMine } from '../background/my-checks.ts';
import { isWrittenHere, OnlyThisOne, openChange } from '../background/open.ts';
import { openForOthers } from '../background/open-for-others.ts';
import { isPossible, NOBODY_NEEDS_YOU } from '../background/ready.ts';
import { stateOfHelp } from '../background/state.ts';
import { switchOff } from '../background/switch.ts';
import { Timer } from '../background/timer.ts';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import { repositoriesOf } from '../discovery/scan.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { atTerminal, yesNo } from '../flow/person.ts';
import { workerName } from '../flow/setup.ts';
import { projectFolder } from '../maintainer/project.ts';
import { addProject, repoArgument } from '../repositories.ts';
import { watchAfterJobs } from '../watch/lines.ts';

const { bin } = PRODUCT;

export const schedule: Command = {
  name: 'schedule',
  summary: 'Let this computer help by itself, or be asked before each job.',
  usage: ['schedule', 'schedule on', 'schedule mine [owner/name]', 'schedule off'],
  about: [
    'Off by default. With "on" it explains what would happen, asks you, and tries it once. It needs no administrator, works',
    'while you are logged in, and keeps to your limits. "off" removes the entry from the timer of your computer.',
    '"mine" is for a maintainer: your AI then does only the checks in your own project that your policy gives to you.',
  ],
  options: {},
  actions: ['show', 'on', 'mine', 'off'],
  defaultAction: 'show',
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    if (args.action !== 'mine' && args.rest.length > 0)
      throw new CliError(EXIT.usage, `Only "${bin} schedule mine" takes the name of a project.`);
    if (args.action === 'mine') return mine(ctx, args.rest[0]);
    if (args.action === 'off') {
      // Taking a yes back is always possible, also for a script or an assistant.
      const was = await switchOff(ctx);
      term.print(
        was
          ? `You are asked before each job again.${new Timer(ctx).on ? '' : ' The entry in the timer is removed.'}`
          : 'It was off already.',
        ...watchAfterJobs(ctx),
      );
      return EXIT.ok;
    }
    const config = ctx.requireConfig();
    if (args.action === 'show') {
      term.print(...stateOfHelp(ctx, config));
      return EXIT.ok;
    }
    ctx.requireAttended('Letting this computer help by itself', 'assistant');
    return (await askToHelpAlone(ctx, atTerminal(ctx))) ? EXIT.ok : EXIT.declined;
  },
};

/** The one command for a maintainer: the setup, the connection and the timer, after one yes. */
async function mine(ctx: Context, named: string | undefined): Promise<ExitCode> {
  ctx.requireAttended('Letting this computer check your own project by itself', 'assistant');
  const { term } = ctx;
  const repos =
    named === undefined
      ? repositoriesOf(projectFolder(ctx.deps.cwd, undefined))
      : [repoArgument(named, 'schedule mine')];
  if (repos.length === 0) repoArgument(undefined, 'schedule mine');
  if (addMine(ctx, repos)) {
    term.print('Your AI makes these checks by itself already.');
    return EXIT.ok;
  }
  const person = atTerminal(ctx);
  const wanted = await mayCheckMine(ctx, repos);
  if (!wanted) return mineTheLongWay(ctx, repos);
  const answer = await person.choose({
    facts: ['', aboutMine(ctx, wanted), NOBODY_NEEDS_YOU],
    ask: `Let ${workerName((wanted.fresh ?? ctx.requireConfig()).adapter)} check finished changes in ${repos.map(({ owner, name }) => `${owner}/${name}`).join(' and ')} by itself, in the background?`,
    choices: yesNo('Yes, by itself', 'No'),
  });
  if (answer !== 'yes') {
    term.print('Nothing was changed.');
    return EXIT.declined;
  }
  return (await checkMine(ctx, person, wanted)) ? EXIT.ok : EXIT.problem;
}

/** This computer would then do more than these checks by itself, or each one costs money. All of that is asked. */
async function mineTheLongWay(ctx: Context, repos: RepoRef[]): Promise<ExitCode> {
  if (!ctx.configs.load())
    throw new CliError(
      EXIT.setup,
      isPossible(ctx) ? NOT_WITH_ONE_YES : 'This version asks before each job. It cannot help by itself yet.',
      `Set up this program first: ${bin} setup`,
    );
  ctx.configs.update((old) => repos.reduce((now, repo) => addProject(now, repo, 'manual'), old));
  return (await askToHelpAlone(ctx, atTerminal(ctx))) ? EXIT.ok : EXIT.declined;
}
const NOT_WITH_ONE_YES = 'One question is not enough on this computer.';

/** Started by the timer of the computer, never by a person. So it is not in the list of commands. */
export const background: Command = {
  name: COMMAND,
  summary: 'What the timer of your computer starts, if you allowed that.',
  usage: [COMMAND],
  about: [`It does nothing without your yes. To see what it did: ${bin} schedule`],
  options: {},
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    ctx.refuseAgents('Starting what the timer starts');
    const [digest] = args.rest;
    if (digest === undefined) {
      await look(ctx);
      return EXIT.ok;
    }
    if (!DigestSchema.safeParse(digest).success)
      throw new CliError(EXIT.usage, 'This is not the name of a change.');
    try {
      await (isWrittenHere(ctx, digest) ? openChange : openForOthers)(ctx, digest);
      return EXIT.ok;
    } catch (error) {
      // For the program that started this one. It shows it in the list.
      ctx.term.print(await inOurWords(error));
      return error instanceof OnlyThisOne ? EXIT.blocked : EXIT.problem;
    }
  },
};
