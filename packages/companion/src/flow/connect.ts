import { type Info, PRODUCT } from '@invitedhands/protocol';
import { BoardError, Forgotten } from '../client.ts';
import { type Context, NO_BOARD } from '../context.ts';
import { CliError, EXIT, messageOf } from '../errors.ts';
import type { Identity } from '../state/key-store.ts';
import { NOBODY_ASKS } from '../strangers.ts';
import { askAgain } from './ask-setup.ts';
import { keep } from './keep.ts';
import { GONE, gistByGh } from './make-gist.ts';
import { type Form, type Question, type Typed, type Typist, yesNo } from './person.ts';
import { ABOUT_GIST, COPY_GIST, KEEP_GIST, PASTE_GIST, proofText, SECRET_GIST } from './proof.ts';
import {
  connectDevice,
  deviceKey,
  type Joined,
  knownDevice,
  loginArgument,
  originArgument,
} from './setup.ts';

/**
 * Connects this computer to the board. Nobody has to be invited: a gist shows that a GitHub name is theirs, and only an
 * account that is too young has to wait. The address of the gist is typed into a terminal or a form of ours, so an
 * assistant never sees it.
 */

/** What somebody wrote next to the command. The rest is asked for. */
interface Given {
  board: string | null;
  login: string | null;
  /** A simulation needs no gist. Null: whatever the board is. */
  simulated: boolean | null;
}

export interface Connected {
  isConnected: boolean;
  /** It was not before. */
  fresh: boolean;
  lines: string[];
}
const NOT_CONNECTED = { isConnected: false, fresh: false };
const NOTHING_GIVEN: Given = { board: null, login: null, simulated: null };

interface Named {
  origin: string;
  /** Null when the person did not name one. Then the gist says it. */
  login: string | null;
}

const MOST_TRIES = 5;

/** Asks again when something typed was wrong, and says what. Null when the person stopped. */
export async function untilRight<T>(
  person: Typist,
  form: Form,
  use: (typed: Typed) => Promise<T>,
  explain: (error: CliError) => string[],
): Promise<T | null> {
  let shown = form;
  for (let attempt = 1; ; attempt++) {
    const typed = await person.fill(shown);
    if (typed === null) return null;
    try {
      return await use(typed);
    } catch (error) {
      if (!(error instanceof CliError) || error.exit !== EXIT.usage || attempt === MOST_TRIES) throw error;
      const fields = form.fields.map((field) => ({ ...field, before: typed[field.name]! }));
      const problem = explain(error);
      shown = { ...form, fields, problem };
      // Where only a few rows fit, what was wrong has a question of its own.
      if (!person.short) continue;
      const again = {
        ...{ facts: problem, only: problem },
        ask: 'That did not work. Try again?',
        choices: yesNo('Yes', 'Not now'),
      };
      if ((await person.choose(again)) !== 'yes') return null;
    }
  }
}

const KNOWS_YOU = 'The noticeboard hands out the work and knows you by your GitHub name.';
export const OLD_ENOUGH = 'Your account has to be at least a year old.';
/** Said before anybody connects. A simulation does not look. */
const LOOKS_ONCE =
  'It looks once at your public pull requests, to see whether changes of yours were merged in other projects before. It keeps only the day on which it knew you, and not which projects these were.';
/** The forms of an assistant have no room for all of it. */
const LOOKED_ONCE = LOOKS_ONCE.replace('It looks', 'The noticeboard looked');

/**
 * Another address is another board: nothing that somebody agreed to with the one before counts there. Only somebody at a
 * terminal can name one. False when they stopped.
 */
async function moveTo(ctx: Context, person: Typist, origin: string, before: string): Promise<boolean> {
  await knownDevice(ctx, origin);
  const sure = await person.choose({
    facts: [
      '',
      'This is another noticeboard than before.',
      `  Before: ${before}`,
      `  Now:    ${origin}`,
      'What you allowed, the key of this computer and the conditions of projects that you accepted do not count there. So you are asked again.',
    ],
    ask: 'Do you want to use this noticeboard from now on?',
    choices: yesNo('Yes, use it', 'No, leave everything as it is'),
  });
  if (sure !== 'yes') return false;
  const old = ctx.requireConfig();
  const { said } = await keep(ctx, old, await askAgain(ctx, person, old), origin);
  person.tell(...said);
  return true;
}

const wrongFor =
  (check: (typed: string) => string) =>
  (typed: string): string | null => {
    try {
      check(typed);
      return null;
    } catch (error) {
      return messageOf(error);
    }
  };

/** Only for a simulation, which has no gist that could say it. */
function askLogin(person: Typist): Promise<string | null> {
  const form: Form = {
    facts: person.short ? [KNOWS_YOU] : ['', KNOWS_YOU, 'Press Enter alone to do it later.'],
    fields: [
      {
        ...{ name: 'login', label: 'Your GitHub name', hint: 'The part after github.com/ on your page' },
        wrong: wrongFor(loginArgument),
      },
    ],
  };
  return untilRight(
    person,
    form,
    async ({ login = null }) => loginArgument(login),
    ({ message }) => [message],
  );
}

/** Only the three lines, because the person copies all of it. */
const shortGistForm = ({ key }: Identity, origin: string): Form => ({
  facts: [proofText(key.deviceId, origin)],
  fields: [{ name: 'gist', label: 'Address of the gist', hint: 'It becomes public when your work is used' }],
});

const notByGh = (trouble: string): Question<'yes' | 'no'> => ({
  ...{ facts: [trouble], only: [trouble] },
  ask: 'Go on yourself?',
  choices: yesNo('Yes', 'Not now'),
});

const signIn = (login: string | null): string => (login === null ? 'Sign in' : `Sign in as ${login}`);

/** What to do with them, before they are shown. */
const beforeGist = (login: string | null): Question<'yes' | 'no'> => ({
  facts: [ABOUT_GIST, SECRET_GIST],
  only: [
    `${signIn(login)} there. ${OLD_ENOUGH} The next form has three lines: paste only them and choose "Create secret gist". It shows whose account it is. The noticeboard looks once at your pull requests.`,
  ],
  ask: 'Have you opened https://gist.github.com?',
  choices: yesNo('Yes, show me the three lines', 'Not now'),
});

function gistForm(login: string | null, { key }: Identity, origin: string, trouble?: string): Form {
  return {
    facts: [
      '',
      trouble ?? ABOUT_GIST,
      `1. ${signIn(login)} at GitHub and open https://gist.github.com`,
      `2. ${PASTE_GIST}`,
      '',
      proofText(key.deviceId, origin),
      '',
      `3. ${SECRET_GIST}`,
      ...(login === null ? ['Press Enter alone to do it later.'] : []),
    ],
    fields: [{ name: 'gist', label: `4. ${COPY_GIST} and paste it here` }],
  };
}

const connectedBefore = ({ board, enrolled }: Identity): Connected => ({
  ...{ isConnected: true, fresh: false },
  lines: [
    `This computer is already connected to ${board} as ${enrolled!.login}.`,
    `To use another GitHub name: ${PRODUCT.bin} disconnect, and then ${PRODUCT.bin} connect`,
  ],
});

export const NOT_KNOWN = 'The board does not know this computer any more.';
const FORGOTTEN =
  'The board does not know this computer any more, so it has to be connected again. The gist from before still counts, because the three lines stay the same.';
/** Without an answer, what is saved here counts. */
export const isForgotten = (ctx: Context, identity: Identity): Promise<boolean> =>
  ctx
    .client(identity.board, identity)
    .exportMine()
    .then(
      () => false,
      (error) => error instanceof Forgotten,
    );

const connectedNow = (origin: string, { login, standing, isNew }: Joined, isShort: boolean): Connected => ({
  ...{ isConnected: true, fresh: true },
  lines: [
    `This computer is connected to ${origin} as ${login}.`,
    ...(isNew
      ? [
          'You are in. For the first weeks, the other people on each change are ones that the noticeboard knows longer.',
        ]
      : []),
    ...(standing === 'simulated'
      ? ['It is a simulation: nothing done here can reach a maintainer.']
      : [...(isShort ? [LOOKED_ONCE] : []), KEEP_GIST]),
    NOBODY_ASKS,
  ],
});

const infoOf = async (ctx: Context, origin: string, simulated: boolean | null): Promise<Info> => {
  const info = await ctx.client(origin, null).info();
  if (simulated && !info.simulated)
    throw new CliError(EXIT.usage, 'This board is real, so it needs a gist. Leave out --simulated.');
  return info;
};

const says = (error: unknown): string | null => (error instanceof BoardError ? error.says : null);
/** The gist does not show what it has to. Anything else, such as no network, says nothing about it. */
const isNoProof = (error: unknown): boolean =>
  says(error) === 'connection_refused' || (error instanceof CliError && error.exit === EXIT.usage);

/** The gist is right, and this account cannot take part all the same. Then nothing of the try is worth keeping. */
function notThisAccount(ctx: Context, error: unknown): Connected {
  const why = says(error);
  if (why !== 'account_too_young' && why !== 'account_blocked') throw error;
  ctx.keys.delete();
  return {
    ...NOT_CONNECTED,
    lines: [
      messageOf(error),
      'Nothing of this is kept on this computer, and you can delete the gist.',
      ...(why === 'account_too_young'
        ? ['If you have another account that is older, sign in to GitHub with that one and connect again.']
        : []),
    ],
  };
}

/** Says what came of it. Null when the person stopped, and then this computer is not connected. */
export async function connectAsking(
  ctx: Context,
  person: Typist,
  given: Given = NOTHING_GIVEN,
): Promise<Connected | null> {
  const before = ctx.requireConfig().board ?? ctx.usualBoard;
  const origin = given.board === null ? before : originArgument(given.board);
  if (origin === null) return { ...NOT_CONNECTED, lines: [NO_BOARD] };
  if (before !== null && origin !== before && !(await moveTo(ctx, person, origin, before))) return null;
  ctx.requireNetwork({ ...ctx.requireConfig(), board: origin });
  // Somebody who is connected already is asked nothing.
  const known = await knownDevice(ctx, origin);
  if (known?.enrolled && !(await isForgotten(ctx, known))) return connectedBefore(known);
  if (known?.enrolled) {
    ctx.keys.markForgotten();
    person.tell('', FORGOTTEN);
  }
  const info = await infoOf(ctx, origin, given.simulated);
  const isReal = !(given.simulated ?? info.simulated);
  if (isReal) person.tell('', `${KNOWS_YOU} ${OLD_ENOUGH}`, LOOKS_ONCE);
  const asked = given.login === null && !isReal ? await askLogin(person) : given.login;
  if (asked === null && !isReal) return null;
  const named = { origin, login: asked === null ? null : loginArgument(asked) };
  try {
    const joined = await prove(ctx, person, named, { info, isReal });
    return joined && connectedNow(origin, joined, person.short);
  } catch (error) {
    return notThisAccount(ctx, error);
  }
}

/** Shows with a gist whose name it is, and hands that in. Null when the person stopped. */
async function prove(
  ctx: Context,
  person: Typist,
  named: Named,
  { info, isReal }: { info: Info; isReal: boolean },
): Promise<Joined | null> {
  const { origin, login } = named;
  const identity = await deviceKey(ctx, origin);
  const connect = (gist: string | null, whose = login): Promise<Joined> =>
    connectDevice(ctx, { origin, login: whose, info, identity, gist });
  if (!isReal) return connect(null);
  const byGh = await gistByGh(ctx, person, named, identity);
  if (byGh === 'stopped') return null;
  let { trouble } = byGh;
  if (byGh.made) {
    try {
      return await connect(byGh.made.gist, byGh.made.login);
    } catch (error) {
      if (!isNoProof(error)) throw error;
      trouble = GONE;
    }
  }
  if (person.short) {
    if (trouble && (await person.choose(notByGh(trouble))) !== 'yes') return null;
    if ((await person.choose(beforeGist(login))) !== 'yes') return null;
  }
  return untilRight(
    person,
    person.short ? shortGistForm(identity, origin) : gistForm(login, identity, origin, trouble),
    ({ gist }) => connect(gist!),
    ({ lines }) => lines,
  );
}
