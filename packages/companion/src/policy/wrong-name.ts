import { readdirSync } from 'node:fs';
import path from 'node:path';
import { POLICY_PATH, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';
import { lstatOrNull } from '../state/files.ts';

/**
 * Whoever writes the policy by hand easily gives it another name. Then nothing happens, and nobody says why. The name
 * stays a single one, because two files could say different things.
 */

const LIKE = /^ai[-_ ]?contributions?\.ya?ml$/i;
/** Where it belongs first, then next to the README. */
const PLACES = [path.posix.dirname(POLICY_PATH), ''];
const NamesSchema = z.array(z.object({ name: z.string(), type: z.string() }));

/** The names of the files in each place. Null when the right one is there. */
function saysWhich(names: readonly (readonly string[])[]): string | null {
  const all = PLACES.flatMap((place, index) =>
    (names[index] ?? []).map((name) => path.posix.join(place, name)),
  );
  const found = all.includes(POLICY_PATH)
    ? undefined
    : all.find((one) => LIKE.test(path.posix.basename(one)));
  return found ? `Your file is called ${found}. Rename it to ${POLICY_PATH}, then it counts.` : null;
}

/** For the setup, which reads only the right one. */
export const NOT_READ = 'It was not read, so you start from nothing here.';

export function wrongNameHere(root: string): string | null {
  const filesIn = (place: string): string[] => {
    const dir = path.join(root, place);
    if (!lstatOrNull(dir)?.isDirectory()) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((one) => (one.isFile() ? [one.name] : []));
  };
  return saysWhich(PLACES.map(filesIn));
}

/** The same at GitHub, for a project without a policy. Two questions without a login, and null when nobody answers. */
export async function wrongNameAt(fetcher: typeof fetch, repo: RepoRef): Promise<string | null> {
  try {
    const names = await Promise.all(
      PLACES.map(async (place) => {
        const found = await readPublic(fetcher, `${repoPath(repo)}/contents/${place}`, NamesSchema);
        return (found?.data ?? []).flatMap(({ name, type }) => (type === 'file' ? [name] : []));
      }),
    );
    return saysWhich(names);
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    return null;
  }
}
