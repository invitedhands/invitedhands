import { existsSync } from 'node:fs';
import { noteCommand } from './background/presence.ts';
import { mendEntry } from './background/switch.ts';
import { BoardError } from './client.ts';
import { type Command, type CommandGroup, parseCommandLine } from './command.ts';
import { answerCommands } from './commands/answer.ts';
import { askCommands } from './commands/ask.ts';
import { checkCommands } from './commands/check.ts';
import { craCommands } from './commands/cra.ts';
import { discoverCommands } from './commands/discover.ts';
import { doCommands } from './commands/do.ts';
import { finishCommands } from './commands/finish.ts';
import { inboxCommands } from './commands/inbox.ts';
import { mcpCommands } from './commands/mcp.ts';
import { openCommands } from './commands/open.ts';
import { policyCommands } from './commands/policy.ts';
import { projectCommands } from './commands/projects.ts';
import { background, schedule } from './commands/schedule.ts';
import { setupCommands } from './commands/setup.ts';
import { splitCommands } from './commands/split.ts';
import { statusCommands } from './commands/status.ts';
import { submitCommands } from './commands/submit.ts';
import { systemCommands } from './commands/system.ts';
import { termsCommands } from './commands/terms.ts';
import { uninstall } from './commands/uninstall.ts';
import { verifyCommands } from './commands/verify.ts';
import { WATCHING } from './commands/watch.ts';
import { workCommands } from './commands/work.ts';
import { Context, type Deps } from './context.ts';
import { CliError, EXIT, type ExitCode, messageOf } from './errors.ts';
import { alone } from './flow/alone.ts';
import { rememberWhereFrom } from './program/came-from.ts';
import { StateError } from './state/files.ts';
import { Busy } from './state/lock.ts';

const [setup, connect, disconnect] = setupCommands as [Command, Command, Command];

/** Each group in the order in which somebody needs it. */
export const GROUPS: CommandGroup[] = [
  {
    title: 'Help others',
    commands: [
      ...[setup, connect],
      ...workCommands,
      ...statusCommands,
      ...submitCommands,
      ...projectCommands,
      ...discoverCommands,
      ...termsCommands,
    ],
  },
  {
    title: 'My project',
    commands: [
      ...openCommands,
      ...policyCommands,
      ...askCommands,
      ...inboxCommands,
      ...finishCommands,
      ...answerCommands,
      ...splitCommands,
      ...checkCommands,
      ...craCommands,
      ...verifyCommands,
    ],
  },
  {
    title: 'This computer',
    commands: [...systemCommands, ...mcpCommands, disconnect, uninstall],
  },
];

export const COMMANDS: Command[] = GROUPS.flatMap(({ commands }) => commands);

/** The list in the help. Nobody reads there about something that this version cannot do yet. */
const groupsHere = ({ own, watch, system }: Deps): CommandGroup[] => [
  ...GROUPS.map(({ title, commands }) => ({
    title,
    commands: [
      ...commands.filter(
        (command) => command !== schedule || (system !== undefined && system.jobs !== false),
      ),
      ...(own && title === 'My project' ? doCommands : []),
    ],
  })),
  ...(watch ? [WATCHING] : []),
];

function describe(error: unknown): { exit: ExitCode; lines: string[] } {
  if (error instanceof CliError) return { exit: error.exit, lines: error.lines };
  if (error instanceof BoardError) {
    const wait = error.retryAfterS;
    return {
      exit: EXIT.network,
      lines: [
        error.message,
        ...(wait
          ? [`Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`]
          : []),
      ],
    };
  }
  if (error instanceof Busy)
    return { exit: EXIT.problem, lines: ['Another copy of this program is saving something. Try again.'] };
  if (error instanceof StateError) return { exit: EXIT.problem, lines: [error.message] };
  return { exit: EXIT.problem, lines: [`Something unexpected went wrong: ${messageOf(error)}`] };
}

/** After a job that was cut off, for example by a power failure. A command never fails because of it. */
async function removeLeftovers(ctx: Context): Promise<void> {
  const { deps, paths } = ctx;
  if (!deps.tidyUp || !existsSync(paths.stateDir)) return;
  try {
    const { keep_images = false } = ctx.configs.load() ?? {};
    const said = await alone(ctx, async () => deps.tidyUp?.({ state_dir: paths.stateDir, keep_images }));
    if (said && said.length > 0) deps.terminal.note(...said);
  } catch {
    // A job is running, or something is wrong that the command itself explains. The next one tries again.
  }
}

export async function main(argv: string[], deps: Deps): Promise<ExitCode> {
  try {
    const groups = groupsHere(deps);
    const parsed = parseCommandLine(
      argv,
      [...new Set([...groups.flatMap(({ commands }) => commands), schedule, background])],
      groups,
    );
    if (parsed.kind === 'help') {
      deps.terminal.print(parsed.text);
      return EXIT.ok;
    }
    const ctx = new Context(deps);
    rememberWhereFrom(deps.system ?? {});
    await removeLeftovers(ctx);
    if (parsed.command !== background) await mendEntry(ctx);
    const exit = await parsed.command.run(ctx, parsed.args);
    // Afterwards, so that `status` can still say that it rested. What the timer or an assistant starts is no command.
    if (parsed.command !== background && !mcpCommands.includes(parsed.command)) noteCommand(ctx);
    return exit;
  } catch (error) {
    const { exit, lines } = describe(error);
    deps.terminal.note(...lines);
    if (deps.env.INVITEDHANDS_DEBUG && error instanceof Error) deps.terminal.note(error.stack ?? '');
    return exit;
  } finally {
    deps.terminal.prompter.close();
  }
}
