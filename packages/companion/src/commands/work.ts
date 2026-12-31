import { ROLES } from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { doJob } from '../flow/job.ts';
import type { Wishes } from '../flow/job-gate.ts';
import { lookAfterObjections, passedOver, toldInTerminal } from '../flow/passed-over.ts';
import { atTerminal } from '../flow/person.ts';
import { repoArgument } from '../repositories.ts';

function wishesFrom(args: Args): Wishes {
  const wanted = args.text('role');
  const role = ROLES.find((known) => known === wanted) ?? null;
  if (wanted !== null && role === null)
    throw new CliError(EXIT.usage, `--role must be one of: ${ROLES.join(', ')}.`);
  const project = args.text('project');
  return {
    role,
    project: project === null ? null : repoArgument(project, 'work --project'),
    issue: args.number('issue', 1, 999_999_999),
  };
}

const work: Command = {
  name: 'work',
  summary: 'Take one job, after you saw it and said yes.',
  usage: ['work', 'work --role correctness', 'work --project <owner/name> --issue <number>'],
  about: [
    'Asks the board for one job, shows the project, the issue, your part and all limits, and waits for your yes.',
    'If you say no, the job is given back. Afterwards you see the result and decide separately whether to send it.',
    '',
    'There is deliberately no option that answers these questions, so this command works only at a terminal.',
  ],
  options: {
    role: { type: 'string', value: 'role', help: `Only this part: ${ROLES.join(', ')}.` },
    project: { type: 'string', value: 'owner/name', help: 'Only this project.' },
    issue: {
      type: 'string',
      value: 'number',
      help: 'Only this issue. For writing a change, together with --project.',
    },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const report = await doJob(ctx, wishesFrom(args), () => {
      ctx.requireAttended('Taking a job', 'assistant');
      return atTerminal(ctx);
    });
    // Many people use no other command.
    await lookAfterObjections(ctx);
    if (passedOver(ctx).some(({ hidden, seen }) => hidden && !seen)) ctx.term.print(...toldInTerminal(ctx));
    return report.exit;
  },
};

export const workCommands = [work];
