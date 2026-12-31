import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import type { Context } from '../context.ts';
import type { ExitCode } from '../errors.ts';
import { type Change, finishChecks } from '../flow/finish.ts';
import { atTerminal } from '../flow/person.ts';
import { issueArgument } from '../repositories.ts';
import { projectArgument } from './inbox.ts';

const EXAMPLE = 'finish octo-org/octo-repo 40';

function changeFrom(ctx: Context, { rest }: Args): Change {
  const [project, number] = rest.length > 1 ? rest : [undefined, rest[0]];
  const repository: RepoRef = projectArgument(ctx, project, 'finish');
  return { repository, number: issueArgument(number ?? '', EXAMPLE) };
}

const finish: Command = {
  name: 'finish',
  summary: 'Check a change in your project yourself, when no volunteer came.',
  usage: ['finish <owner/name> <number>', 'finish <number>'],
  about: [
    'Volunteers come first. After the days that your policy says, seven if it says nothing, your own AI can do the checks',
    'that are still missing. You say yes once, and it does them one after the other. None counts against your weekly limit.',
    '',
    'For the owner of the project, for whoever put the label on, and for the people whom your policy names for a check.',
    `The pull request or the report always says who checked. "${PRODUCT.bin} inbox" shows which changes wait, and from which day you can do this.`,
  ],
  options: {},
  positionals: { min: 1, max: 2 },
  async run(ctx, args): Promise<ExitCode> {
    const change = changeFrom(ctx, args);
    const { exit, note } = await finishChecks(ctx, change, () => {
      ctx.requireAttended('Checking a change', 'assistant');
      return atTerminal(ctx);
    });
    ctx.term.print('', note);
    return exit;
  },
};

export const finishCommands = [finish];
