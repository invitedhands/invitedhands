import { PRODUCT } from '@invitedhands/protocol';
import { Timer } from '../background/timer.ts';
import type { Command } from '../command.ts';
import { Cancelled, EXIT, type ExitCode } from '../errors.ts';
import { IMAGES_UNKNOWN, imageLine, imagesIfKnown } from '../flow/images.ts';
import { atTerminal } from '../flow/person.ts';
import {
  ENTRY_REMOVED,
  leaveBoard,
  mayHaveImages,
  NOTHING_REMOVED,
  planUninstall,
  removeNow,
} from '../flow/remove.ts';
import { OPEN_WORK } from '../flow/setup.ts';
import { aboutProof } from '../record/look.ts';

export const uninstall: Command = {
  name: 'uninstall',
  summary: 'Remove everything this program saved on this computer.',
  usage: ['uninstall', 'uninstall --yes'],
  about: [
    'Shows the exact list first. Only files that this program created and what it downloaded for tests are',
    'removed. Your assistant, your projects and the program itself are not touched. If this computer is still connected to',
    'a board, it asks first whether to delete it there too.',
    '',
    'The logs of your jobs are removed as well. Whoever wants to keep one copies it first.',
  ],
  options: { yes: { type: 'boolean', help: 'Remove everything in the list without asking.' } },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const plan = planUninstall(ctx);
    const images = await imagesIfKnown(ctx);
    const found = images ?? [];
    if (images === null && mayHaveImages(ctx)) term.print(IMAGES_UNKNOWN);
    const timer = new Timer(ctx);
    const entry = timer.on;
    if (plan.files.length + plan.directories.length + found.length === 0 && !plan.program && !entry) {
      // Whoever deleted our files by hand can still have the entry, and only the timer itself knows that.
      term.print((await timer.remove()) ? ENTRY_REMOVED : 'There is nothing to remove.');
      return EXIT.ok;
    }
    if (entry)
      term.print(
        `The entry in ${timer.where} would be removed, so that nothing starts any more. Its files:`,
        ...timer.files.map((file) => `  ${file}`),
      );
    if (plan.files.length > 0)
      term.print(
        'These files were created by this program and would be removed:',
        ...plan.files.map((file) => `  ${file}`),
        ...aboutProof(ctx, false),
      );
    if (plan.program)
      term.print(
        `The copy of the program that the timer starts would be removed: ${plan.program.paths.folder}`,
      );
    if (found.length > 0)
      term.print(
        'These container images were downloaded by this program and would be removed:',
        ...found.map((image) => `  ${imageLine(image)}`),
      );
    if (plan.foreign.length > 0) {
      term.print(
        'These stay, because this program did not create them or they may contain your own work:',
        ...plan.foreign.map((file) => `  ${file}`),
      );
    }
    let enrolled = false;
    try {
      enrolled = (await ctx.keys.load())?.enrolled != null;
    } catch {
      // A damaged key can still be removed.
    }
    if (enrolled)
      term.print(
        '',
        'This computer is still connected to a board. Without the key that is saved here, it cannot be deleted there any more.',
      );
    if (enrolled && (args.flag('yes') || !term.interactive))
      term.print(`To do that first: ${PRODUCT.bin} disconnect`);
    ctx.refuseAgents('Removing everything');
    let leaves = false;
    if (!args.flag('yes')) {
      term.print('');
      if (!term.interactive) {
        term.print(`${NOTHING_REMOVED} Run it again with --yes to remove the list above.`);
        return EXIT.ok;
      }
      if (enrolled) term.print(OPEN_WORK);
      leaves = enrolled && (await term.confirm('Delete it at the board as well?'));
      if (!(await term.confirm(found.length > 0 ? 'Remove all of this?' : 'Remove these files?')))
        throw new Cancelled(NOTHING_REMOVED);
    }
    const { removed, lines } = await removeNow(ctx, async () =>
      leaves ? leaveBoard(ctx, atTerminal(ctx)) : [],
    );
    term.print(...lines);
    return removed ? EXIT.ok : EXIT.problem;
  },
};
