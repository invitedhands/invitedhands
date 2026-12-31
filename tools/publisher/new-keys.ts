import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol/basics';
import type { PublisherKeys } from '../../packages/companion/src/program/lines.ts';
import {
  asTyped,
  fromPaper,
  keyFrom,
  lineIsRight,
  lockKey,
  newPassphrase,
  newSeed,
  PAPER_LINES,
  toPaper,
} from './keys.ts';
import { askPlace, isOnStick, untilItIsIn } from './places.ts';
import { commandAt } from './program.ts';
import { Stopped, type Talk } from './talk.ts';
import { type Asked, type KeyFile, Problem, type World } from './world.ts';

/** `keys`: makes the usual key and the one on paper. */

/** Where the program names the two public keys. */
export const KEYS_FILE = 'packages/protocol/src/publisher-keys.ts';
/** The whole file. Whoever looks at it later compares every letter, so nothing else can hide in it. */
export const keysFile = (keys: PublisherKeys | null): string =>
  [
    '/**',
    ' * The two public keys of whoever publishes, and null as long as there are none. Nobody edits this file:',
    ' * `node tools/publisher.mjs keys` writes it.',
    ' */',
    `export const PUBLISHER_KEYS: { daily: string; paper: string } | null = ${keys ? `{\n  daily: '${keys.daily}',\n  paper: '${keys.paper}',\n}` : 'null'};`,
    '',
  ].join('\n');

/** `usual`: the file for the key, unless the person still has to say where it should live. */
export async function makeKeys(world: World, asked: Asked, usual: string): Promise<void> {
  const { talk, root, keys, work, putProgram } = world;
  const refuseToReplace = (isThere: boolean): void => {
    if (isThere && !asked.values.replace)
      throw new Problem('There are two keys already. To replace both, add: --replace');
  };
  refuseToReplace(keys !== null);
  const names = path.join(root, KEYS_FILE);
  if (!existsSync(names))
    throw new Problem(
      `Nothing was made. Please type this in the folder of the project, with ${KEYS_FILE} in it.`,
    );
  const isKnown = asked.values.key !== undefined || Boolean(world.home);
  const file = isKnown ? usual : path.join(await askPlace(talk, world.drives ?? (() => [])), 'key.json');
  refuseToReplace(existsSync(file));
  const home = path.dirname(file);

  talk.say(
    `You are about to make two keys for ${PRODUCT.name}. With them you sign each new version.`,
    'The computers of volunteers take a new version by themselves only with such a signature.',
    'So whoever steals your GitHub account cannot put anything on their computers.',
    '',
    `1. The usual key. It goes into this folder: ${home}`,
    '   A passphrase locks it. You type it each time when you sign a version.',
    '2. The key on paper, for the day when the first one is lost or stolen. You write it down with a pen.',
    '',
    'You need: a pen, three sheets of paper, and ten minutes in which nobody looks at your screen.',
    'Best is a computer that you use for nothing else, or an account of its own on this one. Every program that',
    'runs under your name could read along, and so could an assistant that may start commands.',
    'Nobody can help you when both keys are lost. Then every volunteer has to install the program again by hand.',
  );
  if (!/^y(?:es)?$/i.test(await talk.ask('Start? (yes or no)'))) throw new Stopped();
  const words = await showPassphrase(talk);
  const [daily, paper] = [newSeed(), newSeed()];
  await writeDown(talk, paper);

  talk.say('One moment …');
  const { publicKey } = await keyFrom(paper);
  const locked: KeyFile = { ...(await lockKey(daily, words, work)), paper_key: publicKey, before: keys };
  await untilItIsIn(talk, home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const code = readFileSync(names);
  writeFileSync(names, keysFile({ daily: locked.public_key, paper: publicKey }));
  try {
    // It names the keys as well, so it is made only now.
    await putProgram?.(home);
  } catch (error) {
    writeFileSync(names, code);
    throw error;
  }
  if (existsSync(file)) renameSync(file, `${file.replace(/\.json$/, '')}-until-${Date.now()}.json`);
  writeFileSync(file, `${JSON.stringify(locked, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  talk.say(
    '',
    'Done. What you do now:',
    `- Commit ${KEYS_FILE} and push it, before you sign anything.`,
    '  It names both public keys, which are no secret. A version without them could never be followed by another.',
    '- Put one sheet with the four lines where you keep your passport, and the other one into another building.',
    `- Copy the whole folder ${home} onto a ${isOnStick(home) ? 'second ' : ''}USB stick. Without the passphrase, nobody can use the key.`,
    '- From now on, sign only with the program in that folder, in a new terminal window and not in the one of your',
    `  editor: ${commandAt(home)} sign`,
    ...(isOnStick(home) ? ['- Put the stick in only when you sign, and take it out afterwards.'] : []),
    '- Whoever has your GitHub account can change every program in the project. So never type the passphrase or the',
    '  four lines for anything that you started from there, and never into a chat, a form or a photo app.',
  );
}

async function showPassphrase(talk: Talk): Promise<string> {
  const words = newPassphrase();
  await talk.alone(async () => {
    talk.say(
      'This is the passphrase for the usual key. Write it on the third sheet, and keep that one away from this',
      'computer and from the other two. A password manager is good as well.',
      '',
      `  ${words}`,
      '',
    );
    await talk.ask('Press Enter when you have it. It disappears then.');
  });
  while (asTyped(await talk.askHidden('Type it once (nothing is shown while you type):')) !== words)
    talk.say('That was something else. Please compare it with your sheet.');
  return words;
}

async function writeDown(talk: Talk, paper: Uint8Array): Promise<void> {
  await talk.alone(async () => {
    talk.say(
      `Write these four lines on two sheets, each time with "${PRODUCT.name}, key on paper" above them.`,
      'Take no photo and save them nowhere. The letters I, L, O and U do not occur, so 0 and 1 are always numbers.',
      '',
      ...toPaper(paper).map((line, at) => `  ${at + 1}.  ${line}`),
      '',
    );
    await talk.ask('Press Enter when both sheets are ready. The lines disappear then.');
  });
  const typed = await askPaper(talk, 'Now type them in from the paper, so that we know they are right.');
  if (!Buffer.from(typed).equals(paper))
    throw new Problem('These were other lines. Nothing was made. Please start again.');
}

/** The 32 secret bytes out of what a person types in from the paper. */
export const askPaper = (talk: Talk, what: string): Promise<Uint8Array> =>
  talk.alone(async () => {
    talk.say(what);
    const lines: string[] = [];
    while (lines.length < PAPER_LINES) {
      const line = await talk.ask(`Line ${lines.length + 1}:`);
      if (lineIsRight(line, lines.length)) lines.push(line);
      else talk.say('Something in this line is not right. Please compare it with the paper.');
    }
    return fromPaper(lines)!;
  });
