import { PRODUCT } from '@invitedhands/protocol';
import { askToHelpAlone, letItHelp } from '../background/ask.ts';
import { isPossible } from '../background/ready.ts';
import { switchOff } from '../background/switch.ts';
import { type BoardClient, Forgotten } from '../client.ts';
import type { Args, Command } from '../command.ts';
import type { Config } from '../config.ts';
import { type Context, NO_BOARD } from '../context.ts';
import { Cancelled, CliError, EXIT, type ExitCode } from '../errors.ts';
import { setupStop, summary } from '../flow/ask-setup.ts';
import { connectAsking } from '../flow/connect.ts';
import { aboutThis, WITHOUT_MORE } from '../flow/helping.ts';
import { keep } from '../flow/keep.ts';
import { nameProjects } from '../flow/name-projects.ts';
import { askSetup } from '../flow/one-yes.ts';
import { atTerminal, type Typist } from '../flow/person.ts';
import {
  ABOUT_PLANS,
  ABOUT_TESTS,
  type Answers,
  CONSENT_TEXT,
  disconnect,
  KEEPS_LOG,
  knownDevice,
  lacksProject,
  limitedBy,
  missingPermissions,
  NO_PROJECT,
  OPEN_WORK,
  originArgument,
  PART_NAMES,
  type Part,
  possibleRoles,
  rolesOf,
  saidYes,
} from '../flow/setup.ts';
import { aboutProof } from '../record/look.ts';
import { plural } from '../terminal.ts';

const { bin } = PRODUCT;

const NON_INTERACTIVE = ['role', 'assistant', 'jobs-per-week', 'minutes-per-job'] as const;

async function assistantOption(ctx: Context, name: string): Promise<string | null> {
  if (name === 'none') return null;
  const known = (await (await ctx.deps.runner()).adapters())
    .filter((item) => item.support.attended !== 'disabled')
    .map((item) => item.id);
  if (known.includes(name)) return name;
  throw new CliError(
    EXIT.usage,
    `--assistant must be one of: ${[...known, 'none'].join(', ')}.`,
    `See: ${bin} assistants`,
  );
}

/** One or more, with a comma between them. An empty list never means "all". */
function partsOption(text: string): Part[] {
  const names = text.split(',').map((name) => name.trim());
  const unknown = names.some((name) => !PART_NAMES.some((part) => part === name));
  if (unknown)
    throw new CliError(
      EXIT.usage,
      `--role takes one or more of these, with a comma between them: ${PART_NAMES.join(', ')}.`,
    );
  return PART_NAMES.filter((part) => names.includes(part));
}

async function answersFromOptions(ctx: Context, args: Args): Promise<Answers> {
  const role = args.text('role');
  const parts = role === null ? [] : partsOption(role);
  const onlyTests = parts.join() === 'test';
  const plans = args.flag('write-plans');
  for (const [option, part] of [
    ['keep-downloads', 'test'],
    ['write-plans', 'write'],
  ] as const)
    if (args.flag(option) && !parts.includes(part))
      throw new CliError(EXIT.usage, `--${option} works only when --role names "${part}".`);
  for (const name of NON_INTERACTIVE) {
    if (args.text(name) === null && !(onlyTests && name === 'assistant'))
      throw new CliError(
        EXIT.usage,
        `When options answer the questions, --${name} is needed too. Nothing is assumed for you.`,
      );
  }
  return {
    wherever: args.flag('only-my-projects') ? false : null,
    roles: rolesOf(parts),
    plans,
    adapter: await assistantOption(ctx, args.text('assistant') ?? 'none'),
    jobs: args.number('jobs-per-week', 0, 50)!,
    minutes: args.number('minutes-per-job', 1, 120)!,
    network: args.flag('allow-network'),
    agentUse: args.flag('allow-agent-use'),
    attribution: args.flag('allow-attribution'),
    keepImages: args.flag('keep-downloads'),
  };
}

/** The last question, once everything else is there. It comes again only when a change of the answers took the yes away. */
async function offerToHelpAlone(ctx: Context, config: Config, answer: boolean | null = null): Promise<void> {
  const { term } = ctx;
  let helps = saidYes(config);
  if (!helps && answer !== false && ctx.attended && isPossible(ctx)) {
    try {
      if (answer) await letItHelp(ctx, atTerminal(ctx), WITHOUT_MORE);
      helps = answer ?? (await askToHelpAlone(ctx, atTerminal(ctx)));
    } catch (error) {
      // The setup itself is saved, and jobs that the person starts still work.
      if (!(error instanceof CliError)) throw error;
      term.print(...error.lines);
    }
  }
  if (!helps) term.print(`Next: ${bin} work`);
}

/** What is left after the answers. A script connects with a command of its own. */
async function goOn(ctx: Context, config: Config, scripted: boolean, alone: boolean | null): Promise<void> {
  const enrolled = (await ctx.keys.load().catch(() => null))?.enrolled;
  if (enrolled) return offerToHelpAlone(ctx, config, alone);
  const connected = scripted ? null : await connectAsking(ctx, atTerminal(ctx));
  ctx.term.print(
    '',
    ...(connected?.lines ?? ['This computer is not connected yet. To do that:', `  ${bin} connect`]),
  );
  if (connected?.fresh) await offerToHelpAlone(ctx, ctx.requireConfig(), alone);
}

const setup: Command = {
  name: 'setup',
  summary: 'Choose how you want to help, in about a minute.',
  usage: [
    'setup',
    'setup --role test --jobs-per-week 1 --minutes-per-job 15 --allow-network --allow-attribution --yes',
    'setup --role review --assistant claude-code --jobs-per-week 1 --minutes-per-job 15 --allow-network --allow-agent-use --allow-attribution --yes',
  ],
  about: [
    'Asks how you want to help, how much at most, and one last question that names everything you allow. Nothing is saved',
    'before that yes. Then it connects this computer. Run it again to change single answers.',
  ],
  options: {
    board: {
      type: 'string',
      value: 'address',
      help: 'Another noticeboard than the usual one. What you allowed at the one before does not count there.',
    },
    role: {
      type: 'string',
      value: 'parts',
      help: `One or more, with a comma between them: ${PART_NAMES.join(', ')}. About "test": ${ABOUT_TESTS}`,
    },
    'keep-downloads': {
      type: 'boolean',
      help: 'With "test": keep what is downloaded for tests, instead of removing it after each job.',
    },
    assistant: {
      type: 'string',
      value: 'name',
      help: 'What does the work: a name from "assistants", or "none". Not needed with --role test.',
    },
    'write-plans': {
      type: 'boolean',
      help: `With "write": also suggest how large work can be split. ${ABOUT_PLANS}`,
    },
    'only-my-projects': {
      type: 'boolean',
      help: 'Help only projects that you add with "projects add". Otherwise a job can come from any project that asks.',
    },
    'jobs-per-week': { type: 'string', value: 'number', help: 'Most jobs in seven days.' },
    'minutes-per-job': { type: 'string', value: 'number', help: 'Most minutes for one job.' },
    'allow-network': { type: 'boolean', help: CONSENT_TEXT.network },
    'allow-agent-use': { type: 'boolean', help: CONSENT_TEXT.agentUse },
    'allow-attribution': { type: 'boolean', help: CONSENT_TEXT.attribution },
    yes: { type: 'boolean', help: 'Save without the final question. Needed without a terminal.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    ctx.refuseAgents('Setting up this computer');
    const existing = ctx.configs.load();
    const given = args.text('board');
    const board = given === null ? (existing?.board ?? null) : originArgument(given);
    const usual = existing?.board ?? ctx.usualBoard;
    const moved = board !== null && usual !== null && board !== usual;
    if (moved) await knownDevice(ctx, board);
    if (given !== null) term.print('', `Noticeboard: ${board}`);
    if (existing)
      term.print(
        '',
        'This computer is already set up. You can change single answers. Your projects are kept.',
      );
    const scripted = NON_INTERACTIVE.some((name) => args.text(name) !== null);
    if (!scripted && !term.interactive) {
      throw new CliError(
        EXIT.usage,
        'The questions need a terminal.',
        `Open a normal terminal, or ask your assistant to set it up. For scripts, see "${bin} setup --help".`,
      );
    }
    if (moved && existing)
      term.print(
        `Before: ${usual}. What you allowed there, the key of this computer and the conditions of projects that you accepted do not count here.`,
      );
    const { answers, alone } = scripted
      ? { answers: await answersFromOptions(ctx, args), alone: null }
      : await askSetup(ctx, atTerminal(ctx), existing, { about: aboutThis(ctx), moved });
    if (scripted) {
      term.print(...aboutThis(ctx), '', ...summary(answers, board, ctx.paths.config));
      if (!args.flag('yes')) {
        if (!term.interactive) throw new CliError(EXIT.usage, 'Nothing was saved. Add --yes to confirm.');
        if (!(await term.confirm('Save these settings?'))) throw setupStop();
      }
    }
    const { said } = await keep(ctx, existing, answers, board);
    term.print('', ...said);
    if (!scripted) term.print(KEEPS_LOG, `Your answers are in: ${ctx.paths.config}`);
    if (scripted) {
      if (lacksProject(ctx.requireConfig())) term.print(...NO_PROJECT);
    } else term.print(...(await nameProjects(ctx, atTerminal(ctx))));
    const saved = ctx.requireConfig();
    const [missing, limited] = [missingPermissions(saved), limitedBy(saved)];
    if (limited) term.print(`${limited} To change that: ${bin} setup`);
    if (missing.length > 0)
      term.print(
        `No job can start, because you said no to: ${missing.join(', ')}. To change that: ${bin} setup`,
      );
    else if (possibleRoles(saved).length > 0) await goOn(ctx, saved, scripted, alone);
    else if ((saved.board ?? ctx.usualBoard) === null) term.print(NO_BOARD);
    term.print(`To undo everything: ${bin} uninstall`);
    return EXIT.ok;
  },
};

/** A script is asked nothing. What needs no answer works all the same, such as a board for tests. */
function noAnswers(ctx: Context): Typist {
  const refuse = async ({ facts }: { facts: string[] }): Promise<never> => {
    ctx.term.print(...facts);
    throw new CliError(EXIT.blocked, 'Connecting asks you something, so it needs you at a terminal.');
  };
  return { ...atTerminal(ctx), short: true, choose: refuse, fill: refuse };
}

const connect: Command = {
  name: 'connect',
  summary: 'Connect this computer to the noticeboard.',
  usage: ['connect', 'connect --login <github-name>', 'connect --board <address>'],
  about: [
    'The noticeboard hands out the work and knows you by your GitHub name. Nobody has to invite you, but your account at',
    'GitHub has to be at least a year old. This command asks for what you leave out.',
    '',
    'It creates a key on this computer and shows three lines. You put them into a secret gist, a small page at GitHub,',
    'which shows that the GitHub name is yours. No password or token is needed. If GitHub\'s own program "gh" is here and',
    'signed in, you are asked whether it may create the gist. This program never sees that login.',
  ],
  options: {
    board: { type: 'string', value: 'address', help: 'Another noticeboard than the usual one.' },
    login: { type: 'string', value: 'name', help: 'Your GitHub name. Without it, the gist or "gh" says it.' },
    simulated: { type: 'boolean', help: 'For test boards only: connect without a gist.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    ctx.refuseAgents('Connecting this computer');
    if ((args.text('board') ?? ctx.requireConfig().board ?? ctx.usualBoard) === null)
      throw new CliError(EXIT.setup, NO_BOARD);
    const connected = await connectAsking(ctx, term.interactive ? atTerminal(ctx) : noAnswers(ctx), {
      ...{ board: args.text('board'), login: args.text('login'), simulated: args.flag('simulated') || null },
    });
    if (connected === null) throw new Cancelled('This computer is not connected.');
    term.print('', ...connected.lines);
    if (connected.fresh) await offerToHelpAlone(ctx, ctx.requireConfig());
    return connected.isConnected ? EXIT.ok : EXIT.network;
  },
};

/** None when the board has forgotten this one. */
const othersOfMine = (client: BoardClient): Promise<number> =>
  client.othersOfMine().catch((error) => {
    if (error instanceof Forgotten) return 0;
    throw error;
  });

const disconnectCommand: Command = {
  name: 'disconnect',
  summary: 'Delete this computer and its data at the board.',
  usage: ['disconnect', 'disconnect --everywhere', 'disconnect --export'],
  about: [
    'Gives back open work and deletes what the board holds about this computer. Afterwards the key here is',
    'deleted too.',
    OPEN_WORK,
  ],
  options: {
    export: { type: 'boolean', help: 'Only show what the board holds. Changes nothing.' },
    everywhere: {
      type: 'boolean',
      help: 'Delete all computers that you connected with this account, also one that you cannot use any more.',
    },
    yes: { type: 'boolean', help: 'Do not ask.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const identity = await ctx.keys.load();
    if (!identity?.enrolled) {
      // What a failed try left here is only deleted on this computer, so nobody is asked.
      const said = args.flag('export') ? [] : await disconnect(ctx);
      term.print(
        ...(said.length > 0 ? said : ['This computer is not connected, so there is nothing to delete.']),
      );
      return EXIT.ok;
    }
    const client = ctx.client(identity.board, identity);
    if (args.flag('export')) {
      term.json(await client.exportMine());
      return EXIT.ok;
    }
    ctx.refuseAgents('Deleting this computer from the list of the board');
    let everywhere = args.flag('everywhere');
    const asks = !args.flag('yes');
    if (asks) {
      if (!term.interactive) throw new CliError(EXIT.usage, 'Nothing was changed. Add --yes to confirm.');
      term.print(OPEN_WORK);
      const { login } = identity.enrolled;
      const sure = await term.confirm(
        `Delete ${everywhere ? `all computers of ${login}` : `this computer (${login})`} at ${identity.board}?`,
      );
      if (!sure) throw new Cancelled('Nothing was changed.');
    }
    const others = everywhere ? 0 : await othersOfMine(client);
    const more = plural(others, 'other computer');
    if (others > 0 && asks)
      everywhere = await term.confirm(
        `You have connected ${more} with this account. Delete ${others === 1 ? 'that one' : 'those'}, too?`,
      );
    const said = await disconnect(ctx, everywhere);
    if (others > 0 && !everywhere) said.push(`Still connected with your account: ${more}.`);
    await switchOff(ctx);
    term.print(...said, ...aboutProof(ctx, true));
    return EXIT.ok;
  },
};

export const setupCommands = [setup, connect, disconnectCommand];
