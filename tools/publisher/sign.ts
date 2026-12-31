import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  canonicalJson,
  type DeviceKey,
  type Envelope,
  PRODUCT,
  signEnvelope,
} from '@invitedhands/protocol/basics';
import {
  compareVersions,
  END_TYPE,
  type EndLine,
  readLines,
  VERSION_TYPE,
  VERSIONS_FILE,
  type VersionLine,
  VersionSchema,
  WAIT_DAYS,
} from '../../packages/companion/src/program/lines.ts';
import {
  type Files,
  fingerprint,
  isNeeded,
  makePackage,
} from '../../packages/companion/src/program/package.ts';
import { bringToBoard } from './board.ts';
import { keyFrom, openKey } from './keys.ts';
import { contentOf, readMemory, remember } from './memory.ts';
import { askPaper, KEYS_FILE, keysFile } from './new-keys.ts';
import { isOnStick, untilItIsIn } from './places.ts';
import { isOfSigner, makeSigner, renewSigner } from './program.ts';
import {
  ADDRESS,
  type Asked,
  knownKeys,
  listed,
  offerVersion,
  once,
  orProblem,
  PLUGIN_FILE,
  Problem,
  readFor,
  readKey,
  type WholeList,
  type World,
  wholeList,
  writeList,
} from './world.ts';
import { askAboutOthers, askWhich, commandOf } from './yours.ts';

/** PowerShell usually refuses to start the script that is called `npm` on Windows. */
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** `sign`, `end` and `end-key`: each adds a signed line to the list at the top of the project. */

export async function signVersion(world: World, asked: Asked, key: string): Promise<void> {
  const { talk, root } = world;
  const { lines: list, noGitHub, noBoard } = await wholeList(world, (await readMemory(world, key)).lines);
  // A version can wait, and a list that lacks lines would take them away from everybody.
  if (noGitHub || noBoard)
    throw new Problem('Not every list could be read. Nothing was signed. Please try again later.');
  const { last, used, ended } = await askAboutOthers(world, key, list);
  if (last && (await renewSigner(world, last))) return;

  const commit = await world.newest();
  const all = await world.sourceAt(commit);
  const source = new Map([...all].filter(([name]) => isNeeded(name)));
  const manifest = new TextDecoder().decode(source.get('packages/companion/package.json'));
  const version = VersionSchema.parse((JSON.parse(manifest) as { version: string }).version);
  if (ended.has(version) || used.some((one) => compareVersions(version, one) <= 0))
    throw new Problem(`Version ${version} was signed or ended already. First give this one a higher number.`);
  refuseOtherKeys(world, source, commit);
  refuseUnfilled(source);
  const files = orProblem(() => makePackage(source));
  const folder = path.join(path.dirname(key), `${PRODUCT.slug}-${version}`);
  if (existsSync(folder)) throw new Problem(`${folder} is there already. Please move it away first.`);
  talk.say(
    `Version:      ${version}${last ? ` (the last one was ${last.version})` : ' (the first one)'}`,
    `Commit:       ${ADDRESS}/commit/${commit}, the newest one at GitHub`,
    last
      ? `What is new:  ${ADDRESS}/compare/${last.commit}...${commit}`
      : `What is new:  everything. It is compared with this folder: ${root}`,
    '',
    ...whatIsNew(last ? await world.sourceAt(last.commit) : inFolder(root, all), all),
    `${WAIT_DAYS} days after they saw it, the computers of volunteers take it by themselves.`,
    'Open the address and look whether you know every change. If you do not, close this window.',
    '',
  );
  const by = await signers(world, asked, key, list);
  for (const [name, bytes] of files) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), bytes);
  }
  const line: VersionLine = {
    ...{ form: 1, version, commit, node: process.versions.node },
    ...{ source: fingerprint(source), package: fingerprint(files) },
  };
  await keep(world, key, list, await signAll([[VERSION_TYPE, canonicalJson(line)]], by));
  const isOffered = offerVersion(root, version);
  talk.say(
    '',
    'Signed. What is left, in this order:',
    // A project can bring settings for npm that lead somewhere else, so this happens in the folder of the package.
    '1. Publish the finished package, in its own folder:',
    // Unlike `cd`, it also changes to another drive in every terminal of Windows.
    `   pushd "${folder}"`,
    `   ${NPM} publish --access public`,
    '   Confirm it with your phone, and never with something that is on this computer.',
    `   If npm does not know you yet, type first: ${NPM} login`,
    '2. Go back and compare what npm gives out with what you signed:',
    '   popd',
    `   ${commandOf(world)} check ${version}`,
    `3. When it says yes to everything, commit and push ${VERSIONS_FILE}${isOffered ? ` and ${PLUGIN_FILE}` : ''}.`,
    ...(isOffered ? ['   In the second one, only the number may be new. Look with: git diff'] : []),
    '   Nobody hears of this version before that.',
    ...(isOnStick(path.dirname(key)) ? ['4. Take the USB stick out.'] : []),
  );
}

/** Whoever installs a version believes the keys in it from then on, so a wrong one could never be repaired. */
function refuseOtherKeys(world: World, source: Files, commit: string): void {
  const named = source.get(KEYS_FILE);
  if (named && Buffer.from(named).equals(Buffer.from(keysFile(knownKeys(world))))) return;
  throw new Problem(
    [
      `The newest commit at GitHub does not name your two keys in ${KEYS_FILE}.`,
      'Whoever got this version could never get another one from you. Nothing was signed.',
      'If you did not commit and push that file yet, do it now, and then type the same command again.',
      `If you did, somebody else changed it: ${ADDRESS}/blob/${commit}/${KEYS_FILE}`,
    ].join('\n'),
  );
}

/** What is filled in on the day of the release. A version without it would follow no noticeboard and no record. */
const FILLED_IN: [file: string, what: string, filled: RegExp][] = [
  ['packages/protocol/src/constants.ts', 'board', /^\s*board: '[^']+'/m],
  ['packages/protocol/src/constants.ts', 'board_keys', /^\s*board_keys: \[\s*'[^']+'/m],
  ['packages/companion/src/record/ours.ts', 'RECORD_ON', /^export const RECORD_ON(?:: boolean)? = true;/m],
  [
    'packages/companion/src/record/ours.ts',
    'REPOSITORY',
    /^const REPOSITORY(?:: string \| null)? = '[^']+';/m,
  ],
  ['packages/companion/src/record/ours.ts', 'KEYS', /^export const KEYS: BoardKeys = \[\s*\{/m],
];

/** It reads the text of the commit, and runs nothing of it. */
function refuseUnfilled(source: Files): void {
  const missing = FILLED_IN.filter(
    ([file, , filled]) => !filled.test(new TextDecoder().decode(source.get(file))),
  );
  if (missing.length === 0) return;
  throw new Problem(
    [
      'The newest commit at GitHub is not ready for a release. Nothing was signed.',
      ...missing.map(([file, what]) => `  ${what} is not filled in: ${file}`),
      'Fill them in, commit and push, and then type the same command again.',
    ].join('\n'),
  );
}

/** `atBoard`: whether the board has the new lines. Null when there is no board. */
const whereTheListIs = (root: string, atBoard: boolean | null, unread: string | null): string[] => [
  unread
    ? `1. ${VERSIONS_FILE} was not changed, because the list ${unread} could not be read. Type the same command again when it answers.`
    : `1. The new list is ${path.join(root, VERSIONS_FILE)}. It belongs at the top of the project: commit and push it.`,
  atBoard
    ? '   The board has it already. Computers that use no board see it only then.'
    : `   ${atBoard === null ? 'Until' : 'The board did not take it. Until'} then, nobody sees it.`,
];

/** Which list could not be read. Lines may stand only there, so the one in the folder must not be replaced. */
const unreadOf = ({ noGitHub, noBoard }: WholeList): string | null =>
  noGitHub ? 'at GitHub' : noBoard ? 'of the board' : null;

/** What this folder has of these files. Before the first version there is nothing else to compare with. */
const inFolder = (root: string, now: Files): Files =>
  new Map(
    [...now.keys()]
      .filter((name) => isOfSigner(name) && existsSync(path.join(root, name)))
      .map((name) => [name, new Uint8Array(readFileSync(path.join(root, name)))]),
  );

/** The names, because a list of 40 changed files does not say by itself which of them lead to the key. */
function whatIsNew(before: Files, now: Files): string[] {
  const isSame = (name: string): boolean => {
    const [one, other] = [before.get(name), now.get(name)];
    return one !== undefined && other !== undefined && Buffer.from(one).equals(other);
  };
  const changed = [...new Set([...before.keys(), ...now.keys()])]
    .filter((name) => isOfSigner(name) && !isSame(name))
    .sort();
  const ofSigner = new Set([...orProblem(() => makeSigner(now)).names, 'package-lock.json']);
  const [first, others] = [true, false].map((one) => changed.filter((name) => ofSigner.has(name) === one));
  return [
    ...(first!.length > 0
      ? ['The program that signs will use these new files from the next version on. Look at them first:']
      : []),
    ...listed(first!),
    `${first!.length > 0 ? 'Other files' : 'Files'} that are new, changed or gone: ${others!.length}`,
    ...listed(others!),
    '',
  ];
}

/** The passphrase or the lines from the paper come next. Whoever types those means it, so nothing else is asked. */
const LAST_WORD = ['If you do not want that, press Ctrl+C now.', ''];

export async function endVersions(world: World, asked: Asked, key: string): Promise<void> {
  const { talk, root } = world;
  const versions = asked.rest;
  const { lines, used, ended } = await readMemory(world, key);
  const whole = await wholeList(world, lines);
  const [list, unread] = [whole.lines, unreadOf(whole)];
  const sets = await readFor(world, list);
  const known = [...new Set([...used, ...sets.flatMap(({ versions: signed }) => [...signed.keys()])])];
  if (versions.length === 0 || !versions.every((one) => VersionSchema.safeParse(one).success)) {
    const gone = new Set([...ended, ...sets.flatMap((set) => [...set.ended])]);
    const left = known.filter((one) => !gone.has(one)).sort((a, b) => compareVersions(b, a));
    throw new Problem(
      left.length > 0
        ? `Name the version, for example: ${commandOf(world)} end ${left[0]}\nNot ended yet: ${left.join(', ')}`
        : 'There is no version that could be ended.',
    );
  }
  const unknown = versions.filter((one) => !known.includes(one));
  if (unknown.length > 0) talk.say(`Careful: this program knows no signed version ${unknown.join(' or ')}.`);
  const all = versions.join(' and ');
  talk.say(
    `This ends ${all}. On every computer that has it, no volunteer work starts any more, within about an hour.`,
    `It cannot be taken back. A new version still needs ${WAIT_DAYS} days until it arrives by itself.`,
    'Warnings about other programs go on.',
    ...LAST_WORD,
  );
  const line: EndLine = { ended_versions: versions, ended_keys: [] };
  const signed = await signAll([[END_TYPE, canonicalJson(line)]], await signers(world, asked, key, list));
  // First, because it helps also when something goes wrong on this computer.
  const atBoard = await bringToBoard(world, signed);
  await keep(world, key, list, signed, unread !== null);
  talk.say('', 'Signed.', ...whereTheListIs(root, atBoard, unread));
}

export async function endKey(world: World, key: string): Promise<void> {
  const { talk, root } = world;
  talk.say(
    'This ends the usual key for ever, with the one on paper. Do it when somebody may have copied its file.',
    'What was signed with it counts no more.',
    ...LAST_WORD,
  );
  const paper = await paperKey(world);
  const keys = [knownKeys(world), world.older].find((one) => one?.paper === paper.publicKey);
  if (!keys) throw new Problem('This is not the paper of this program. Nothing was signed.');
  const memory = await readMemory(world, key);
  const whole = await wholeList(world, memory.lines);
  const [list, unread] = [whole.lines, unreadOf(whole)];
  const line: EndLine = { ended_versions: [], ended_keys: [keys.daily] };
  const end = await signAll([[END_TYPE, canonicalJson(line)]], [paper]);
  const still = new Set((await readLines([...list, ...end], keys)).valid.map(({ id }) => id));
  const lost = (await readLines(list, keys)).valid.flatMap(({ id, envelope }) =>
    still.has(id) ? [] : [envelope],
  );
  const mine = lost.length > 0 ? await askWhich(world, lost, memory) : [];
  const signed = [...end, ...(await signAll(mine.map(withoutKeys), [paper]))];
  const atBoard = await bringToBoard(world, signed);
  await keep(world, key, list, signed, unread !== null);
  talk.say(
    '',
    'Signed. What is left, in this order:',
    ...whereTheListIs(root, atBoard, unread),
    '   From then on, the old key is worth nothing.',
    ...(keys === world.older
      ? []
      : [`2. In the folder of the project, make two new keys: ${commandOf(world)} keys --replace`]),
    `3. Give the program a new number, commit and push, and sign it: ${commandOf(world)} sign --paper`,
    '   Take the OLD paper for that, because the programs out there know only that one. Keep it as well.',
  );
}

/** Of which kind a line is, and its text. */
type Line = [string, string];

/** The key on paper may end other keys, and the usual one may not. So nothing of that is signed again. */
function withoutKeys(line: Envelope): Line {
  const says = contentOf(line);
  return says && 'ended_keys' in says
    ? [END_TYPE, canonicalJson({ ...says, ended_keys: [] } satisfies EndLine)]
    : [line.payloadType, Buffer.from(line.payload, 'base64').toString()];
}

// ---------------------------------------------------------------- with which key

/**
 * Usually one. After both keys were replaced, older programs know only the old one on paper and newer ones only the new
 * keys, so with that paper it takes the new usual key as well.
 */
async function signers(
  world: World,
  asked: Asked,
  file: string,
  list: readonly Envelope[],
): Promise<DeviceKey[]> {
  const by = asked.values.paper ? [await paperKey(world)] : [];
  if (by[0]?.publicKey !== knownKeys(world).paper) by.push(await usualKey(world, file));
  // Nobody should believe that something is signed when the programs pass over it.
  const probe = canonicalJson({ ended_versions: ['0.0.0'], ended_keys: [] });
  const tried = await signEnvelope(by.at(-1)!, END_TYPE, probe);
  const { ended } = await readLines([...list, tried], knownKeys(world));
  if (!ended.has('0.0.0')) throw new Problem('The programs do not trust this key. Nothing was signed.');
  return by;
}

async function usualKey({ talk }: World, file: string): Promise<DeviceKey> {
  await untilItIsIn(talk, path.dirname(file));
  const locked = readKey(file);
  if (!locked) throw new Problem(`There is no key at ${file}. With the one on paper: add --paper`);
  for (let left = 3; left > 0; left--) {
    const words = await talk.askHidden('Your passphrase (nothing is shown while you type):');
    talk.say('One moment …');
    const key = await openKey(locked, words);
    if (key) return key;
    talk.say('That is not the passphrase of this key.');
  }
  throw new Problem('Nothing was signed.');
}

async function paperKey({ talk }: World): Promise<DeviceKey> {
  // The screen for the four lines hides what was said until now, and that has to be read first.
  await talk.ask('Press Enter when the paper lies in front of you.');
  return keyFrom(await askPaper(talk, 'Please type in the four lines from the paper.'));
}

const signAll = (lines: readonly Line[], by: readonly DeviceKey[]): Promise<Envelope[]> =>
  Promise.all(by.flatMap((key) => lines.map(([type, text]) => signEnvelope(key, type, text))));

/** Next to the key first. What is not written there looks like the work of somebody else the next time. */
async function keep(
  { root, talk }: World,
  key: string,
  list: readonly Envelope[],
  signed: readonly Envelope[],
  /** The list was not whole, so the one in the folder stays as it is. The lines wait next to the key. */
  onlyRemember = false,
): Promise<void> {
  await untilItIsIn(talk, path.dirname(key));
  const here = remember(key, signed);
  if (onlyRemember) return;
  writeList(root, once([...list, ...signed]), here.toReversed());
}
