import type { Context } from '../context.ts';
import { CliError } from '../errors.ts';
import { type SignedIn, signedIn } from '../github-login.ts';
import type { Identity } from '../state/key-store.ts';
import { type Question, type Typist, yesNo } from './person.ts';
import { ABOUT_GIST, accountOfGist, gistAt, proofText } from './proof.ts';

/**
 * GitHub's own program `gh` can create the gist, after a yes to the exact lines. It has the login, and we never see it.
 * Everything after that is the same: this computer and the board look at GitHub, as everybody can.
 */

const FILE = 'invitedhands.txt';
const MOST_LOOKS = 5;

const mayCreate = (login: string, text: string): Question<'yes' | 'no'> => {
  const about = [
    ABOUT_GIST,
    `The program "gh" by GitHub is on this computer and signed in as ${login}, so it can create the gist for you. This program does not see your login.`,
    `The gist is secret, so no search finds it, but whoever has its address can read it. The address becomes public when your work is used, so that everybody can check at GitHub that it was you. The file is called ${FILE}.`,
  ];
  return {
    facts: ['', ...about, '', text, ''],
    // Whose gist it is has to be seen as well, and more than these three lines does not fit.
    only: text.split('\n'),
    ask: `May "gh" create this gist as ${login}?`,
    choices: yesNo('Yes, create it (its address becomes public)', 'No, I do it myself'),
  };
};

/** Null when `gh` has no login, or not the one that the person named. Reading the name changes nothing. */
async function loginOf(
  ctx: Context,
  wanted: string | null,
): Promise<{ github: SignedIn; login: string } | null> {
  if (!ctx.deps.gh) return null;
  const github = signedIn(ctx);
  try {
    const { login } = await github.account();
    return isSame(login, wanted) ? { github, login: wanted ?? login } : null;
  } catch (error) {
    if (error instanceof CliError) return null;
    throw error;
  }
}
const isSame = (login: string, wanted: string | null): boolean =>
  wanted === null || login.toLowerCase() === wanted.toLowerCase();

/** Why the person has to create it now, although `gh` was asked to. */
const UNSURE = (login: string): string =>
  `"gh" did not say that it worked. Look at https://gist.github.com/${login} first. Is a gist with these three lines there? Take its address. If not, create one.`;
export const GONE = 'The gist that "gh" created is gone or was changed. Please create a new one yourself.';

export interface Made {
  gist: string;
  login: string;
}

/** The gist, or null when the person creates it. Without a name from them it is the one that `gh` is signed in with. */
export async function gistByGh(
  ctx: Context,
  person: Typist,
  { origin, login: wanted }: { origin: string; login: string | null },
  { key: { deviceId }, by_gh: before }: Identity,
): Promise<{ made: Made | null; trouble?: string } | 'stopped'> {
  const byHand = { made: null };
  if (before)
    return before.gist !== null && isSame(before.login, wanted)
      ? { made: { gist: before.gist, login: before.login } }
      : byHand;
  const found = await loginOf(ctx, wanted);
  if (!found) return byHand;
  const { github, login } = found;
  const text = proofText(deviceId, origin);
  if (!ctx.keys.mayAskGh(login)) return byHand;
  const answer = await person.choose(mayCreate(login, text));
  if (answer === null) return 'stopped';
  if (answer !== 'yes') return byHand;
  try {
    const address = await github.makeGist(login, FILE, text);
    const { id: gist } = gistAt(address, login);
    ctx.keys.madeByGh(login, gist);
    // Until others see it as well, which takes GitHub a moment.
    for (let looks = 1; looks < MOST_LOOKS; looks++) {
      if ((await accountOfGist(ctx, gist, { login, deviceId, origin })) !== null) break;
      await ctx.deps.sleep?.(2000);
    }
    person.tell(`The gist is there. You find it at https://gist.github.com/${login}`);
    return { made: { gist, login } };
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { made: null, trouble: UNSURE(login) };
  }
}
