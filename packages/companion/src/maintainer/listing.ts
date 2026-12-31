import {
  DEFAULT_CHECK_LABEL,
  DEFAULT_LABEL,
  POLICY_PATH,
  PRODUCT,
  type RepoEntry,
  type RepoRef,
  repoKey,
} from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { originArgument } from '../flow/setup.ts';
import { wrongNameAt } from '../policy/wrong-name.ts';
import type { Findable } from './own-look.ts';

/**
 * Which board a maintainer asks, and whether it knows their project. Adding a project needs no account, because
 * the board only reads the public file of that project.
 */

const { bin } = PRODUCT;

/** The one that was named, or the one this computer knows, or the public one. */
export async function boardFor(ctx: Context, given: string | null): Promise<string | null> {
  if (given !== null) return originArgument(given);
  const config = settings(ctx);
  // Who said no to it is not connected by a default. Naming an address is a yes for that one time.
  if (config && config.consent.network === null) return null;
  const identity = await ctx.keys.load().catch(() => null);
  return (identity?.enrolled ? identity.board : config?.board) ?? ctx.usualBoard;
}

/** Maintainers need no settings on this computer, so none and broken ones do not matter here. */
function settings(ctx: Context): Config | null {
  try {
    return ctx.configs.load();
  } catch {
    return null;
  }
}

/** For the moment before there is a public board, and for whoever uses another one. */
export const noBoard = (ctx: Context, command: string): CliError =>
  new CliError(
    EXIT.usage,
    settings(ctx)?.consent.network === null
      ? 'You have not agreed to contact a noticeboard, so none is asked by itself. It hands out the work.'
      : 'It is not known which noticeboard to ask. It hands out the work, and there is no public one yet.',
    `If you have the address of one, add it: ${bin} ${command} --board <url>`,
  );

const nameOf = ({ owner, name }: RepoRef): string => `${owner}/${name}`;

/** Also on the page of the board, where nobody has the program. */
export const NOT_KNOWN_YET = `The board does not know your project yet. It looks at GitHub for the labels "${DEFAULT_LABEL}" and "${DEFAULT_CHECK_LABEL}" by itself every few minutes, so it should find your project within half an hour after one was put on.`;

/**
 * A project that the board does not know. The public one looks for our labels at GitHub, so most have nothing to do.
 * Somebody else's board may not look, and nobody can find labels with names of their own.
 */
export async function notKnown(
  ctx: Context,
  repo: RepoRef,
  board: string,
  findable: Findable,
): Promise<{ says: string | null; to_register: string | null }> {
  // Something else has to be done first, and whoever looked has said it.
  if (findable === 'not_yet') return { says: null, to_register: null };
  const flag = (await boardFor(ctx, null)) === board ? '' : ` --board ${board}`;
  const command = `${bin} projects register ${nameOf(repo)}${flag}`;
  if (findable !== 'by_name' && board === ctx.usualBoard)
    return {
      says: `${NOT_KNOWN_YET} If you do not want to wait: ${command}`,
      to_register: null,
    };
  return {
    says: null,
    to_register: `${nameOf(repo)} is not on the list of this board yet, so volunteers cannot find it. To add it: ${command}`,
  };
}

/** What a person reads before the yes. */
export const aboutListing = (repo: RepoRef, board: string): string[] => [
  `${nameOf(repo)} is not on the list yet, so volunteers cannot find it.`,
  `Adding it sends its name to ${board}. That server then reads the public file ${POLICY_PATH} of your project. You need no account, and nothing changes on GitHub.`,
];
export const ADD = 'Add it to the list';

/** Null when it cannot be known right now. Reads the whole public list, so that the name of the project stays here. */
export async function isListed(ctx: Context, repo: RepoRef, board: string): Promise<boolean | null> {
  try {
    const all = await ctx.client(board, null).repositories();
    return all.some((entry) => repoKey(entry) === repoKey(repo));
  } catch {
    return null;
  }
}

/** The board to offer the project to, or null when there is nothing to offer. Never an error. */
export async function whereToList(ctx: Context, repo: RepoRef): Promise<string | null> {
  const board = await boardFor(ctx, null);
  return board !== null && (await isListed(ctx, repo, board)) === false ? board : null;
}

/** A computer that is connected there signs the request. Everybody else just sends the name. */
export async function register(ctx: Context, repo: RepoRef, board: string): Promise<RepoEntry> {
  const identity = await ctx.keys.load().catch(() => null);
  const own = identity?.enrolled && identity.board === board ? identity : null;
  try {
    const entry = await ctx.client(board, own).registerRepository(repo);
    if (repoKey(entry) !== repoKey(repo))
      throw new CliError(
        EXIT.network,
        'The board answered about another project.',
        'Check the name. The project may have a new one at GitHub.',
      );
    // The name that the person knows, and not the letters of the answer.
    return { ...entry, owner: repo.owner, name: repo.name };
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    if (error.status === 422)
      throw new CliError(
        EXIT.problem,
        `The project was not added. The board reads what is on the main branch on GitHub, so commit and push ${POLICY_PATH} first.`,
        `To check the file on this computer: ${bin} policy check`,
        [error.message, (await wrongNameAt(ctx.deps.fetch, repo)) ?? ''].filter(Boolean),
      );
    if (error.status === 401)
      throw new CliError(
        EXIT.problem,
        'This board takes new projects only from people who take part themselves.',
        `Ask the people who run it, or take part: ${bin} setup`,
      );
    throw error;
  }
}

export const listed = (entry: RepoEntry): string =>
  `${nameOf(entry)} is on the list now. Only issues that you approved with a label can become jobs.`;

/** The same offer at the end of every command for maintainers. True when the project is on the list afterwards. */
export async function offerListing(ctx: Context, repo: RepoRef, board: string): Promise<boolean> {
  const { term } = ctx;
  term.print('', ...aboutListing(repo, board));
  if (!(await term.confirm(`${ADD} now?`))) return false;
  term.print(listed(await register(ctx, repo, board)));
  return true;
}
