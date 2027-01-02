import { execFileSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { plain } from '../publisher/talk.ts';
import { Problem } from '../publisher/world.ts';

/** For names and answers from elsewhere: one line, of limited length, that a terminal only shows. */
export const shown = (text: string): string =>
  plain(stripVTControlCharacters(text).replace(/\s+/g, ' ')).slice(0, 300);

/** What goes up to Cloudflare from these folders does so also when Git ignores it. */
const DEPLOYED = ['packages/board/src', 'packages/protocol/src', 'packages/web', 'recipes'];

/** Which version of the project goes up. Everybody has to be able to read what a real board runs. */
export interface Version {
  /** Null when Git cannot say it, for example in a copy without its history. */
  commit: string | null;
  /** Files that are different from it, or that it does not have. */
  changed: string[];
}

/** What Git says about one file. After the new name of a renamed one, the old name follows. */
const ENTRY = /(?:[RC].|.[RC]) ([^\0]+)\0[^\0]+\0|.. ([^\0]+)\0/gs;

export function versionOf(root: string): Version {
  const git = (...words: string[]): string =>
    execFileSync('git', words, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const status = (...words: string[]): string[] =>
      [...git('status', '--porcelain', '--untracked-files=all', '-z', ...words).matchAll(ENTRY)].map(
        ([, renamed, other]) => renamed ?? other!,
      );
    const all = [...status(), ...status('--ignored=matching', '--', ...DEPLOYED)];
    return { commit: git('log', '-1', '--format=%h of %cs').trim(), changed: [...new Set(all)] };
  } catch {
    return { commit: null, changed: [] };
  }
}

/** The sentence about it. A board for trying may be anything, and a real one only what Git has. */
export function whatGoesUp({ commit, changed }: Version, real: boolean): string {
  const some = `${changed.slice(0, 5).map(shown).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}`;
  if (real && commit === null)
    throw new Problem(
      'Git cannot say which version this is, and a real board has to be one that everybody can read. Please get the project with "git clone".',
    );
  if (real && changed.length > 0)
    throw new Problem(
      `These files are not as they are in Git: ${some}.\nA real board has to be a version that everybody can read. Save them there first, or undo them.`,
    );
  if (commit === null) return 'This is a version that Git does not know.';
  return `This is the version ${commit}${changed.length > 0 ? `, with ${changed.length} files that are different` : ''}.`;
}
