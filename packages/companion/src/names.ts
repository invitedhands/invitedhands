import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Config } from './config.ts';
import type { Context } from './context.ts';

/**
 * A name that was given up at GitHub can go to a stranger, who would then get the help that was meant for the old
 * project. The number of a project never changes. So it is kept next to the name, and when another one comes under the
 * same name, this computer does nothing there until the person chooses it again.
 */

export interface Numbered extends RepoRef {
  /** From the board, which does not always know it. */
  number?: number | undefined;
}
interface Kept extends Numbered {
  /** Another number stood next to this name when it was last seen. */
  taken?: true | undefined;
}

/** Without a number to compare, what was seen last counts. */
export const isOther = (kept: Kept, seen: Numbered): boolean =>
  kept.number === undefined || seen.number === undefined ? kept.taken === true : kept.number !== seen.number;

/**
 * As `keepNumbers` left it, so whoever has just heard from the board reads the settings again. What the person chose
 * counts more than what they promised before.
 */
export function isNameTaken({ projects, commitments }: Config, repo: RepoRef): boolean {
  const same = (kept: Kept): boolean => repoKey(kept) === repoKey(repo);
  const kept: Kept | undefined = projects.find(same) ?? commitments.find(same);
  return kept?.taken === true;
}

export const nameTaken = ({ owner, name }: RepoRef): string =>
  `The name ${owner}/${name} belongs to another project now. Choose it again if you want to help it.`;
/** Where no name may stand. */
export const SOME_NAME_TAKEN = `The name of a project that you chose belongs to another project now, so no jobs come from there. To see which: ${PRODUCT.bin} projects`;

/** One sentence for each. The person reads them until they decide. */
export function takenNames(config: Config): string[] {
  const kept = [...config.projects, ...config.commitments];
  return [...new Set(kept.filter((repo) => isNameTaken(config, repo)).map(nameTaken))];
}

/** The first number that is seen next to a name stays. The one of the task counts as much as the one of the list. */
export function keepNumbers(ctx: Context, seen: readonly Numbered[]): void {
  const numbers = new Map(seen.map((repo) => [repoKey(repo), repo.number]));
  /** The very same entry when there is nothing new. */
  const compared = <T extends Kept>(kept: T): T => {
    const number = numbers.get(repoKey(kept));
    if (number === undefined) return kept;
    if (kept.number === undefined) return { ...kept, number };
    const taken = kept.number !== number;
    return taken === (kept.taken === true) ? kept : { ...kept, taken: taken || undefined };
  };
  const isNews = (kept: Kept): boolean => compared(kept) !== kept;
  const config = ctx.configs.load();
  if (!config || ![...config.projects, ...config.commitments].some(isNews)) return;
  ctx.configs.update((old) => ({
    ...old,
    projects: old.projects.map(compared),
    commitments: old.commitments.map(compared),
  }));
}
