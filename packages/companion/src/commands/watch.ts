import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { Command, CommandGroup } from '../command.ts';
import type { Context } from '../context.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import { atTerminal } from '../flow/person.ts';
import { repoArgument } from '../repositories.ts';
import { isDue, lookNow, shownFor, shownHere } from '../watch/here.ts';
import { allLines, linesForModel, stepLines, stepsFor, whenItLooks } from '../watch/lines.ts';
import { projectHere } from '../watch/mine.ts';
import { askToWatch, goThrough } from '../watch/talk.ts';

const { bin } = PRODUCT;

async function lookFirst(ctx: Context): Promise<void> {
  if (!isDue(ctx)) return;
  ctx.term.note('Looking at GitHub and npm. This can take some minutes. Ctrl+C ends it.');
  await lookNow(ctx);
}

const watch: Command = {
  name: 'watch',
  summary: 'See whether a new version of a project looks unusual.',
  usage: ['watch', 'watch <owner/name>', 'watch --offline'],
  about: [
    'Looks at the new versions of the projects that you help or name here, at npm. One that looks unusual can mean that',
    'somebody took over an account. It uses public data and no AI, and works when the maintainers switched it on.',
    '',
    'With a name, it asks whether this computer should begin to watch that project, or stop.',
  ],
  options: { offline: { type: 'boolean', help: 'Show what is known, and ask nobody.' } },
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const [name] = args.rest;
    const person = atTerminal(ctx);
    let only: RepoRef | null = null;
    if (name !== undefined) {
      only = repoArgument(name, 'watch');
      ctx.requireAttended('Choosing what this computer watches', 'assistant');
      const { watches, said } = await askToWatch(ctx, person, only);
      term.print(said);
      if (!watches) return EXIT.ok;
    }
    if (!args.flag('offline')) await lookFirst(ctx);
    const all = shownHere(ctx);
    const one = only && shownFor(ctx, only);
    term.print(
      ...(name === undefined ? [] : ['']),
      ...(all.length === 0
        ? ['This computer watches no project yet.', `To begin: ${bin} watch <owner/name>`]
        : [...(ctx.attended ? allLines(one ? [one] : all) : linesForModel(ctx, all)), whenItLooks(ctx)]),
    );
    if (ctx.attended && name === undefined) await goThrough(ctx, person, false);
    return EXIT.ok;
  },
};

/** Also when the internet, the board or our own files are gone. */
const emergency: Command = {
  name: 'emergency',
  summary: 'What to do when somebody else has your account.',
  usage: ['emergency', 'emergency <owner/name>'],
  about: ['Every step in the right order, with its address. It needs no internet, and changes nothing.'],
  options: {},
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const [name] = args.rest;
    const repo = name === undefined ? projectHere(ctx) : repoArgument(name, 'emergency');
    // Strangers choose the names of packages, and an assistant could take one for an order.
    const steps = stepsFor(ctx.attended ? ctx : null, repo);
    ctx.term.print('Do this now, in this order:', '', ...stepLines(steps));
    return EXIT.ok;
  },
};

export const WATCHING: CommandGroup = { title: 'When something looks wrong', commands: [watch, emergency] };
