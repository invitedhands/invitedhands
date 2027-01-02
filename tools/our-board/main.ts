import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { type AdminRequest, generateKey, type Info, InfoSchema } from '@invitedhands/protocol';
import { PLACES_FOR_DATA, type PlaceForData, PlaceRefused } from '../../packages/board/src/config.ts';
import { askAsOperator, requestFrom } from '../../packages/board/src/operate.ts';
import { plain, Stopped, type Talk, terminal } from '../publisher/talk.ts';
import { Problem } from '../publisher/world.ts';
import { type Cloudflare, cloudflare } from './cloudflare.ts';
import { configurationFor, isFree } from './configuration.ts';
import { type BoardFile, makeFolder, operatorKey, readBoard, writeBoard } from './folder.ts';
import { shown, type Version, versionOf, whatGoesUp } from './version.ts';

/** The commands of `tools/our-board.mjs`, and the number with which the program ends. */

export interface Asked {
  command: string;
  rest: string[];
  values: { real?: boolean; 'github-key'?: boolean; 'data-in'?: string };
}

/** Everything that the commands touch. Tests replace all of it. */
export interface World {
  talk: Talk;
  root: string;
  cloudflare: Cloudflare;
  fetch: typeof fetch;
  /** Whether a person sits there who can type a key. */
  is_terminal: boolean;
  /** How long a new address may take until it answers. */
  patience_ms: number;
  /** What would go up. Left out, nobody asks: a test has no version. */
  version?: () => Version;
}

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const thisWorld = (): World => ({
  talk: terminal,
  root: ROOT,
  cloudflare: cloudflare(ROOT),
  fetch,
  is_terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  patience_ms: 3 * 60_000,
  version: () => versionOf(ROOT),
});

export async function ourBoard(asked: Asked, world: World = thisWorld()): Promise<number> {
  try {
    return (await command(asked, world)) ? 0 : 1;
  } catch (error) {
    if (!(error instanceof Problem) && !(error instanceof Stopped)) throw error;
    world.talk.say('', error instanceof Stopped ? 'Stopped.' : plain(error.message));
    return 1;
  }
}

async function command({ command: name, rest, values }: Asked, world: World): Promise<boolean> {
  const folder = path.resolve(rest[0]!);
  if (name === 'new')
    return begin(world, folder, rest[1]!, values.real ?? false, placeFrom(values['data-in'] ?? 'eu'));
  const board = readBoard(folder);
  if (name === 'up') return putUp(world, folder, board, values['github-key'] ?? false);
  if (name === 'delete') return takeDown(world, folder, board);
  if (name === 'look') return look(world, folder, board);
  if (name === 'ask') return ask(world, folder, board, rest.slice(1));
  if (name === 'back') return goBack(world, folder, board, rest.slice(1));
  return turn(world, folder, board, name === 'go', rest[1]);
}

const PARTS = ['work', 'releases'];
/** Whoever names one part leaves the other one as it is. */
async function turn(
  world: World,
  folder: string,
  board: BoardFile,
  on: boolean,
  part?: string,
): Promise<boolean> {
  if (part !== undefined && !PARTS.includes(part))
    throw new Problem(`The board has no part called "${part}". There are "work" and "releases".`);
  const now = part === undefined ? null : ourInfo(board, await info(world, board));
  await tell(world, folder, board, {
    action: 'kill_switch',
    work: part === 'releases' ? now!.accepting_work : on,
    releases: part === 'work' ? now!.releases_enabled : on,
  });
  return look(world, folder, board);
}

async function begin(
  { talk, root }: World,
  folder: string,
  address: string,
  real: boolean,
  data_in: PlaceForData,
): Promise<boolean> {
  const board = await makeFolder(root, folder, address, real, data_in);
  talk.say(
    `The folder for your board is ready: ${folder}`,
    `Its address will be ${board.address}`,
    real
      ? 'It is a real one: people prove their accounts, and what it signs counts.'
      : 'It is for trying: nobody proves an account, and no pull request can ever open.',
    `Its database will be ${PLACES[data_in]}. That cannot change later.`,
    '',
    'Nothing is on the internet yet. Next:',
    `  ${line('up', folder)}`,
  );
  return true;
}

const PLACES: Record<PlaceForData, string> = {
  eu: 'in the European Union',
  us: 'in the United States',
  anywhere: 'anywhere in the world, where Cloudflare finds it best',
};
function placeFrom(typed: string): PlaceForData {
  const place = PLACES_FOR_DATA.find((name) => name === typed);
  if (!place)
    throw new Problem(`"${typed}" is no place for the data. There are: ${PLACES_FOR_DATA.join(', ')}.`);
  return place;
}

async function putUp(world: World, folder: string, board: BoardFile, new_key: boolean): Promise<boolean> {
  const { talk } = world;
  const is_first = !board.is_up;
  if (world.version) talk.say(whatGoesUp(world.version(), board.real));
  if (is_first) await refuseOther(world, board);
  const secrets: Record<string, string> = {};
  if (is_first || new_key) secrets.GITHUB_TOKEN = await githubKey(world);
  let board_key = board.board_key ?? '';
  if (is_first) {
    const { exported } = await generateKey();
    board_key = exported.publicKey;
    secrets.BOARD_PRIVATE_KEY = exported.privateKey;
  }
  const operator = await operatorKey(folder);
  const configuration = configurationFor(world.root, board, {
    board: board_key,
    operator: operator.publicKey,
  });
  talk.say('', 'Now Cloudflare asks who you are. Open its link, type the code and agree.', '');
  if (
    !(await world.cloudflare(['deploy'], {
      configuration,
      ...(Object.keys(secrets).length > 0 && { secrets }),
      before: async (there) => {
        if (there) refuseOthers(there, board);
        else if (!is_first)
          throw new Problem(
            'This account at Cloudflare does not have your board. Is it another account? If you deleted the board there, everything it knew is gone: make a new folder and begin again.',
          );
        if (there && !is_first && (there.BOARD_DATA_IN ?? 'eu') !== board.data_in)
          throw new Problem(
            'This board keeps its data in another place. It would begin again with an empty database, so nothing was changed. For another place, make a new folder and a new board.',
          );
        // Before it goes up, so that a try that was stopped halfway is recognised as ours.
        writeBoard(folder, { ...board, board_key });
      },
    }))
  )
    throw new Problem(
      'It is not up. Cloudflare says above why. You can type the same again; nothing is half done.',
    );
  const up = { ...board, board_key, is_up: true };
  writeBoard(folder, up);
  talk.say('', 'It is up, and you are signed out again. Waiting until the address answers.');
  await firstAnswer(world, up);
  return look(world, folder, up, is_first);
}

/** At the address. It can be a board in another account, or something else that people use. */
async function refuseOther(world: World, board: BoardFile): Promise<void> {
  const there = await info(world, board);
  if ('board_key' in there) {
    if (there.board_key === board.board_key) return;
    throw new Problem(
      `Another board answers at ${board.address} already. Delete that one first, from its own folder.`,
    );
  }
  // Every free address answers with 404 before something is there. After a first try, what is there may be ours.
  const is_free = there.status === null || there.status === 404 || board.board_key !== null;
  if (!is_free && !isFree(new URL(board.address).hostname))
    throw new Problem(
      `Something is at ${board.address} already: ${there.why}. If you have just deleted a board there, wait some minutes.`,
    );
}

/** In the account. It would lose its key, which nobody has a copy of, and everything that it knows. */
function refuseOthers(there: Record<string, string>, board: BoardFile): void {
  const { BOARD_PUBLIC_KEY: key, BOARD_ORIGIN: address } = there;
  if (key !== undefined && key === board.board_key) return;
  throw new Problem(
    `Another board has this place in your account at Cloudflare, and it stays as it is: ${shown(address ?? 'without an address')}, key ${shown(key ?? 'unknown')}.\nOnly the folder that it was made with can change or delete it.`,
  );
}

const KEY_FORM =
  'https://github.com/settings/personal-access-tokens/new?name=InvitedHands+board&description=Only+reads+what+is+public&expires_in=none';

/** One that can do more would be a danger for no reason: the board only reads what everybody can read. */
async function githubKey({ talk, is_terminal }: World): Promise<string> {
  if (!is_terminal)
    throw new Problem('This asks for a key. Please open a terminal yourself and type the same there.');
  talk.say(
    'The board reads public projects at GitHub and needs a key for that. Open this page:',
    `  ${KEY_FORM}`,
    'Change nothing there. Click "Generate token", and copy what it shows.',
    '',
  );
  const question = 'Paste the key here (nothing shows), then Enter:';
  const read = (): Promise<string> => talk.askHidden(question);
  const key = await (talk.around ? talk.around(read) : read());
  if (/^gh[a-z]_/.test(key))
    throw new Problem(
      'That key can do more than read. Make one with the link above, and type the same again.',
    );
  if (!/^github_pat_\w{20,}$/.test(key))
    throw new Problem('That is not the whole key. It begins with "github_pat_". Please type the same again.');
  return key;
}

interface NoBoard {
  /** Null when nothing answers. */
  status: number | null;
  why: string;
}
const info = async ({ fetch }: World, { address }: BoardFile): Promise<Info | NoBoard> => {
  let status: number | null = null;
  try {
    const response = await fetch(new URL('/v1/info', address), { redirect: 'manual' });
    status = response.status;
    const text = await response.text();
    if (response.ok) return InfoSchema.parse(JSON.parse(text));
    return { status, why: `it answers with ${status}: ${shown(text)}` };
  } catch {
    return { status, why: 'nothing there answers as a board does' };
  }
};
function ourInfo(board: BoardFile, found: Info | NoBoard): Info {
  if (!('board_key' in found)) throw new Problem(`${board.address} does not answer: ${found.why}.`);
  if (found.board_key !== board.board_key)
    throw new Problem(`Another board answers at ${board.address}. Its key is not the one of this folder.`);
  return found;
}
/** The board should send a number here, and what comes from an address can be anything. */
const count = (value: unknown): string => shown(String(value));

/** A new address of Cloudflare needs a moment, sometimes some minutes. */
async function firstAnswer(world: World, board: BoardFile): Promise<void> {
  const until = Date.now() + world.patience_ms;
  for (;;) {
    const answer = await info(world, board);
    if ('board_key' in answer && answer.board_key === board.board_key) return;
    if (Date.now() >= until) return;
    await wait(Math.min(5000, world.patience_ms / 4));
  }
}

async function look(world: World, folder: string, board: BoardFile, is_new = false): Promise<boolean> {
  const { talk } = world;
  if (!board.is_up) throw new Problem(`It was never put up. Type: ${line('up', folder)}`);
  const answer = await info(world, board);
  if (!('board_key' in answer))
    throw new Problem(
      answer.why.includes(PlaceRefused.ANSWER)
        ? noSuchPlace(folder, board)
        : `${board.address} does not answer yet: ${answer.why}.\nA new address can take some minutes. Then type: ${line('look', folder)}\nIf that does not help, compare the address with the one that Cloudflare shows.`,
    );
  const found = ourInfo(board, answer);
  const { metrics, data_in, went_back_halfway } = (await tell(world, folder, board, {
    action: 'metrics',
  })) as {
    metrics: Record<string, number>;
    data_in: string | null;
    went_back_halfway?: boolean;
  };
  talk.say(
    '',
    `Your board answers: ${board.address}`,
    `Its key: ${shown(board.board_key ?? '')}`,
    found.simulated ? 'It is for trying. No pull request can open.' : 'It is a real one.',
    `Hands out work: ${yes(found.accepting_work)}. Lets pull requests open: ${yes(found.releases_enabled)}.`,
    data_in === (board.data_in === 'anywhere' ? null : board.data_in)
      ? `Its database is ${PLACES[board.data_in]}.`
      : `Its database is NOT ${PLACES[board.data_in]}, as this folder says. Cloudflare says: ${shown(data_in ?? 'anywhere')}. Something is wrong.`,
    `${count(metrics.accounts)} people with ${count(metrics.devices)} computers, ${count(metrics.repositories)} projects.`,
    ...((metrics.kept_out_accounts ?? 0) > 0
      ? [
          `${accounts(metrics.kept_out_accounts!)} no work for a while, because reviewers kept finding something dangerous in what they wrote. A program decided that. To end it for one: ${line('ask', folder)} unblock_owner login=<name>`,
        ]
      : []),
    ...(went_back_halfway
      ? [
          `Going back to an older state STOPPED HALFWAY. People who had deleted their data can be there again. Type the same as last time once more: ${line('back', folder)} <day> <time>`,
        ]
      : []),
    timer('Deadlines', metrics.minutes_since_upkeep),
    timer(
      found.simulated ? 'Second timer (searches GitHub only on a real board)' : 'Looking at GitHub',
      metrics.minutes_since_look_around,
    ),
  );
  if (!is_new && !found.simulated && needsHelp(metrics.minutes_since_look_around))
    talk.say(
      `If this one stays so, the key for GitHub may be wrong. A new one: ${line('up', folder)} --github-key`,
    );
  return true;
}
/** Their documentation names no plan that cannot do it. So this is for the case that it is wrong, or has changed. */
const noSuchPlace = (folder: string, { data_in, real }: BoardFile): string =>
  [
    `Cloudflare does not keep the data ${PLACES[data_in]} for this account, so the board does not start. Nobody has used it, and nothing is lost.`,
    `Delete it: ${line('delete', folder)}`,
    'Then make a new folder for a new board, with this at the end of the line: --data-in anywhere',
    ...(real
      ? ['Before you do that, change docs/guides/privacy.md. It promises the European Union to everybody.']
      : []),
  ].join('\n');

const yes = (is: boolean): string => (is ? 'yes' : 'no');
const many = (n: number, what: string): string => `${count(n)} ${what}${n === 1 ? '' : 's'}`;
const accounts = (n: number): string => (n === 1 ? '1 account gets' : `${count(n)} accounts get`);

/** The board notes it about once an hour. */
const needsHelp = (minutes: number | undefined): boolean => minutes === undefined || minutes > 90;

function timer(what: string, minutes: number | undefined): string {
  if (minutes === undefined) return `${what}: not yet. The first time can take half an hour.`;
  if (needsHelp(minutes)) return `${what}: NOT for ${count(minutes)} minutes. Something is wrong.`;
  return `${what}: works, noted ${count(minutes)} minutes ago.`;
}

async function tell(
  { fetch }: World,
  folder: string,
  { address }: BoardFile,
  request: AdminRequest,
): Promise<unknown> {
  const key = await operatorKey(folder);
  const answer = await askAsOperator(address, key, request, fetch).catch(() => null);
  if (!answer) throw new Problem(`${address} does not answer.`);
  if (!answer.ok) throw new Problem(`The board refused: ${shown(answer.text)}`);
  try {
    return JSON.parse(answer.text);
  } catch {
    throw new Problem(`The board answered with something that cannot be read: ${shown(answer.text)}`);
  }
}

async function ask(world: World, folder: string, board: BoardFile, words: string[]): Promise<boolean> {
  let request: AdminRequest;
  try {
    request = requestFrom(words);
  } catch (error) {
    throw new Problem(error instanceof Error ? error.message : String(error));
  }
  world.talk.say(plain(JSON.stringify(await tell(world, folder, board, request), null, 2)));
  return true;
}

/** What a person types, by the clock of this computer. */
function momentFrom([day = '', time = '']: string[]): Date {
  const isWhole = /^\d{4}-\d\d-\d\d$/.test(day) && /^\d\d:\d\d$/.test(time);
  const moment = new Date(`${day}T${time}`);
  if (!isWhole || Number.isNaN(moment.getTime()))
    throw new Problem('Type a day and a time, such as 2026-12-29 14:00, or undo.');
  return moment;
}

async function goBack(world: World, folder: string, board: BoardFile, words: string[]): Promise<boolean> {
  const { talk, is_terminal } = world;
  if (!is_terminal)
    throw new Problem('This sets a whole board back. Please open a terminal yourself and type the same.');
  const moment = words[0] === 'undo' ? null : momentFrom(words);
  talk.say(
    moment === null
      ? 'This brings back what the board knew right before it was set back the last time.'
      : `This sets the whole board back to ${moment}.`,
    'Everything that it learned since then is gone: who connected, what was handed in and what was reviewed.',
    'Whoever deleted their data since then is deleted again, and whoever was shut out stays out.',
    'Whoever you unblocked since then is blocked again. Write down who that is, and unblock them once more.',
    `It hands out nothing until you have looked and typed: ${line('go', folder)}`,
  );
  if ((await talk.ask('Type "back" to go on:')) !== 'back') throw new Stopped();
  const to = moment === null ? 'undo' : moment.toISOString();
  const done = (await tell(world, folder, board, { action: 'go_back', to }).catch((error: unknown) => {
    if (!(error instanceof Problem)) throw error;
    throw new Problem(
      `${error.message}\nUnless it says that nothing changed, type the same once more. That finishes what is left, such as deleting people again.`,
    );
  })) as { left_again: number; blocked_again: number; projects_again: number };
  talk.say(
    '',
    'It is done.',
    `Deleted again: ${many(done.left_again, 'computer')}. Shut out again: ${many(done.blocked_again, 'account')} and ${many(done.projects_again, 'project')}.`,
    `To undo it, within 30 days: ${line('back', folder)} undo`,
  );
  return look(world, folder, board);
}

async function takeDown(world: World, folder: string, board: BoardFile): Promise<boolean> {
  const { talk, is_terminal } = world;
  if (!is_terminal)
    throw new Problem('This deletes a board. Please open a terminal yourself and type the same.');
  if (board.board_key === null)
    throw new Problem('No board was ever put up from this folder, so there is nothing to delete.');
  const operator = await operatorKey(folder);
  const keys = { board: board.board_key, operator: operator.publicKey };
  const configuration = configurationFor(world.root, board, keys);
  talk.say('', 'Now Cloudflare asks who you are. Open its link, type the code and agree.', '');
  const before = async (there: Record<string, string> | null): Promise<void> => {
    if (!there)
      throw new Problem(
        `This account at Cloudflare has no board of ours called ${configuration.name}. Is it another account? If you deleted the board there yourself, only this folder is left: ${folder}`,
      );
    refuseOthers(there, board);
    const people = await tell(world, folder, board, { action: 'metrics' }).then(
      (answer) => `${count((answer as { metrics: Record<string, number> }).metrics.accounts)} people use it.`,
      () => 'It does not answer, so nobody knows how many people use it.',
    );
    talk.say(
      '',
      `This takes ${shown(there.BOARD_ORIGIN ?? board.address)} off the internet and deletes everything it knows. ${people}`,
      'Nobody can bring it back.',
    );
    const read = (): Promise<string> => talk.ask('Type "delete" to go on:');
    if ((await (talk.around ? talk.around(read) : read())) !== 'delete') throw new Stopped();
  };
  // `--force` is the way for which Cloudflare writes down that the data goes as well.
  if (!(await world.cloudflare(['delete', '--force'], { configuration, before })))
    throw new Problem('It may still be there. Cloudflare says above why. You can type the same again.');
  // A board that begins again needs a new key, see `folder.ts`.
  writeBoard(folder, { ...board, board_key: null, is_up: false });
  const { hostname } = new URL(board.address);
  talk.say(
    '',
    'The board is deleted. What is left, and only you can delete:',
    '  The key that reads GitHub: https://github.com/settings/personal-access-tokens',
    `  This folder: ${folder}`,
    ...(isFree(hostname)
      ? []
      : [`  The certificate for ${hostname}, at Cloudflare under SSL/TLS, Edge Certificates`]),
  );
  return true;
}

/** Ready to be typed. */
const line = (name: string, folder: string): string =>
  `node tools/our-board.mjs ${name} ${/\s/.test(folder) ? `"${folder}"` : folder}`;
