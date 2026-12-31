import { isProof, proofText } from '@invitedhands/github';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { readPublic, Unanswered } from '../github-public.ts';

/**
 * The small text at GitHub with which somebody shows that a computer belongs to their account. Later everybody can check
 * with it who signed a review, so it has to stay. It is a secret gist: a public one would put everybody who takes part
 * into a list that anybody can search.
 */

export { proofText };

/** For people who never made one. */
export const ABOUT_GIST =
  'A gist is a small page at GitHub with a text on it. One that you create shows that the GitHub name is yours.';
export const PASTE_GIST = 'Paste these three lines and nothing else. Any file name is fine:';
export const SECRET_GIST =
  'Choose "Create secret gist". Then no search finds it. Its address becomes public when your work is used, so that everybody can check at GitHub that it was you.';
export const COPY_GIST = 'Copy the address from your browser';
export const KEEP_GIST =
  'Please keep the gist as long as you take part. Without it, nobody can check any more that your account signed your work.';
export const GIST_AFTERWARDS =
  'Nobody new needs your gist now. If a pull request with your work is still open, keep it until that is merged or closed. Then you can delete it.';

/** The gist behind an address, and whose it is. `login` is null when only the address says it. */
export function gistAt(text: string, login: string | null): { id: string; login: string } {
  const [, name = null, id] =
    /^(?:https:\/\/gist\.github\.com\/(?:([A-Za-z0-9-]+)\/)?)?([0-9a-f]{20,40})\/?$/.exec(text.trim()) ?? [];
  const whose = `https://gist.github.com/${login ?? '<your GitHub name>'}/`;
  if (!id)
    throw new CliError(
      EXIT.usage,
      `That is not the address of a gist. It begins with ${whose} and is at the top of your browser once the gist is created.`,
    );
  if (login !== null && name && name.toLowerCase() !== login.toLowerCase())
    throw new CliError(EXIT.usage, `That gist belongs to ${name}, not to ${login}.`);
  const owner = login ?? name;
  if (owner === null)
    throw new CliError(
      EXIT.usage,
      `Your GitHub name is missing in that address. Copy all of it from your browser. It begins with ${whose}`,
    );
  return { id, login: owner };
}

const GistSchema = z.object({
  owner: z.object({ login: z.string().max(60), id: z.int().positive() }).nullish(),
  files: z.record(z.string(), z.object({ content: z.string().nullish() }).nullable()),
});

/**
 * Looks at the gist where everybody will look at it, so that a mistake is said in clear words. It returns the number of the
 * account, or null when GitHub did not show the gist. Then the board decides alone.
 */
export async function accountOfGist(
  ctx: Context,
  gist: string,
  { login, deviceId, origin }: { login: string; deviceId: string; origin: string },
): Promise<number | null> {
  const found = await readPublic(ctx.deps.fetch, `/gists/${gist}`, GistSchema).catch((error: unknown) => {
    if (error instanceof Unanswered) return null;
    throw error;
  });
  if (!found) return null;
  const { owner, files } = found.data;
  if (owner?.login.toLowerCase() !== login.toLowerCase())
    throw new CliError(
      EXIT.usage,
      `GitHub says that this gist was not made by ${login}.`,
      `Sign in to GitHub as ${login} and create it there.`,
    );
  const text = Object.values(files)
    .map((file) => file?.content ?? '')
    .join('\n');
  if (!isProof(text, deviceId, origin))
    throw new CliError(
      EXIT.usage,
      'The text in that gist is not exactly the three lines from here.',
      'Correct it at GitHub, wait a minute, and give the same address again.',
    );
  return owner.id;
}
