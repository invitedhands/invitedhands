import type { Command } from '../command.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import { answerChange, showChange } from '../flow/answer.ts';
import { atTerminal } from '../flow/person.ts';
import { issueArgument } from '../repositories.ts';
import { projectArgument } from './inbox.ts';

const EXAMPLE = 'answer octo-org/octo-repo 40';

const answer: Command = {
  name: 'answer',
  summary: 'Say how a change in your project goes on, when fixes do not help.',
  usage: ['answer <owner/name> <issue>', 'answer <issue>', 'answer <owner/name> <issue> --show'],
  about: [
    'Shows what went wrong again and again, and lets you choose: the test is right and it goes on, explain what you mean,',
    'split the issue, start over, write the next version with your own AI, change a test, or drop it. For the owner of the',
    'project, whoever put the label on, and the people under trusted_reviewers. It approves nothing: every new version is',
    'reviewed again.',
    '',
    'You need not answer. After 14 days the change is put aside by itself.',
  ],
  options: {
    show: { type: 'boolean', help: 'Only read the last version and what reviewers found. Nothing is asked.' },
  },
  positionals: { min: 1, max: 2 },
  async run(ctx, args): Promise<ExitCode> {
    const { rest } = args;
    const [project, number] = rest.length > 1 ? rest : [undefined, rest[0]];
    const repository = projectArgument(ctx, project, 'answer');
    const issue = issueArgument(number ?? '', EXAMPLE);
    if (args.flag('show')) {
      // Nobody has checked this code, and the words about safety are for the project alone.
      ctx.requireAttended('Reading a change that is not finished', 'assistant');
      ctx.term.print(...(await showChange(ctx, repository, issue)));
      return EXIT.ok;
    }
    const { exit, note } = await answerChange(ctx, { repository, issue, alone: ctx.attended }, () => {
      ctx.requireAttended('Answering for your project', 'assistant');
      return atTerminal(ctx);
    });
    ctx.term.print('', note);
    return exit;
  },
};

export const answerCommands = [answer];
