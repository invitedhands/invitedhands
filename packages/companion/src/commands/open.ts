import { PRODUCT } from '@invitedhands/protocol';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import type { Folder } from '../discovery/folder.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { ProjectSetup } from '../maintainer/project.ts';
import type { SplitWork } from '../maintainer/split.ts';
import { INSTEAD, openPage } from '../page/server.ts';

/** What the person is working on already. The page starts with it. */
interface Subject {
  project?: Folder;
  split?: SplitWork;
}

/** Stays until the person closes the page. */
export async function showPage(ctx: Context, { project, split }: Subject = {}): Promise<ExitCode> {
  const { term, deps } = ctx;
  if (ctx.ci) throw new CliError(EXIT.blocked, 'The page needs a person, so it does not open in CI.');
  const page = await openPage(ctx, undefined, undefined, !ctx.agentTerminal);
  if (project) page.showProject(await ProjectSetup.begin(project));
  if (split) page.showSplit(split);
  const stop = deps.onInterrupt(() => void page.close());
  try {
    const link = page.freshLink();
    const { WSL_DISTRO_NAME, WSL_INTEROP } = deps.env;
    if (WSL_DISTRO_NAME || WSL_INTEROP)
      term.print(
        `This is Linux inside Windows (WSL). A browser on the Windows side is probably refused, because nobody can see from here who uses it. ${INSTEAD}`,
      );
    const opened = await deps.openBrowser(link);
    // Whoever knows the address can answer for the person, so only a real terminal gets to see it.
    if (ctx.attended) {
      term.print(
        opened
          ? 'The page is open in your browser. If you do not see it, open this address:'
          : 'Open this address in your browser:',
        `  ${link}`,
        'It works once. Do not pass it on.',
      );
    } else if (!opened) {
      throw new CliError(
        EXIT.problem,
        'No browser could be opened.',
        `Run "${PRODUCT.bin} open" yourself in a terminal on the computer you sit at.`,
      );
    } else term.print('The page is open in the browser.');
    term.print('Press Ctrl+C to close it.');
    await page.closed;
    term.print('The page is closed.');
    return EXIT.ok;
  } finally {
    stop();
    await page.close();
  }
}

const open: Command = {
  name: 'open',
  summary: 'Get help with your own project, on a private page with buttons in your browser.',
  usage: ['open'],
  about: [
    'Shows a page that exists only on this computer, for people with a project: say what you would like, ask for',
    'something, see what waits for you, and check a pull request. It has the same questions as the commands.',
    '',
    `To help other projects you need no page: ask your AI assistant, or type ${PRODUCT.bin} setup.`,
    '',
    'The page closes after ten minutes without use, or with Ctrl+C. Its address works once and only in one browser.',
  ],
  options: {},
  positionals: { min: 0, max: 0 },
  run: (ctx) => showPage(ctx),
};

export const openCommands = [open];
