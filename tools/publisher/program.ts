import { existsSync, globSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol/basics';
import { librariesFor } from '../../packages/companion/src/program/make.ts';
import { type OwnPackage, readLibraries } from '../../packages/companion/src/program/on-disk.ts';
import {
  addCode,
  asJson,
  type Files,
  isNeeded,
  lockFor,
  manifestsOf,
  placeOf,
  readerOf,
  refuseSurprises,
} from '../../packages/companion/src/program/package.ts';
import { move, writeWhole } from '../../packages/companion/src/program/place.ts';
import { dayOf, type Memory } from './memory.ts';
import { hereIn } from './places.ts';
import { Stopped } from './talk.ts';
import { listed, orProblem, Problem, type World } from './world.ts';

/**
 * The program that signs lies next to the key and not in the project. Whoever has our GitHub account can change
 * everything in the project, and would have the key as soon as somebody typed the passphrase there. So this copy takes
 * nothing from the project but data, and only a version that was signed with it can replace it.
 */

const START = 'tools/publisher.mjs';
const PART = /^tools\/publisher(?:\.mjs|\/[\w-]+\.ts)$/;
/** Everything that has to be read to make it. */
export const isOfSigner = (name: string): boolean => PART.test(name) || isNeeded(name);

export interface Signer {
  files: Files;
  /** What it is made of, as the files are called in the source. */
  names: string[];
}

export function makeSigner(source: Files): Signer {
  const text = readerOf(source);
  const manifests = manifestsOf(text);
  const files = new Map<string, Uint8Array>();
  const { names, libraries } = addCode(START, text, manifests, files);
  refuseSurprises(names.filter((name) => !PART.test(name)));
  const { dependencies } = manifests.get('protocol')!;
  // Without the number of the version, so that it stays the same when nothing of it changed.
  const about = {
    ...{ name: 'publisher', version: '0.0.0', type: 'module' },
    dependencies: Object.fromEntries(libraries.map((name) => [name, dependencies[name]!])),
  };
  files.set('package.json', asJson(about));
  files.set('npm-shrinkwrap.json', asJson(lockFor(about, text('package-lock.json'))));
  return { files, names };
}

/** In the folder of the key. */
export const startOf = (home: string): string => path.join(home, 'publisher.mjs');
/** How it is started. The name of a USB stick can have a space in it. */
export function commandAt(home: string): string {
  const start = startOf(home);
  return `node ${start.includes(' ') ? `"${start}"` : start}`;
}
const programOf = (home: string): string => path.join(home, 'program');

export async function putSigner(home: string, made: Pick<OwnPackage, 'files' | 'libraries'>): Promise<void> {
  const [now, next, old] = [programOf(home), path.join(home, 'program-new'), path.join(home, 'program-old')];
  for (const left of [next, old]) rmSync(left, { recursive: true, force: true });
  await writeWhole(next, made);
  if (existsSync(now)) await move(now, old);
  await move(next, now);
  rmSync(old, { recursive: true, force: true, maxRetries: 5 });
  writeFileSync(
    startOf(home),
    `// Signs new versions of ${PRODUCT.name}. It lies here, because nobody can change it through GitHub.\nimport './program/${START}';\n`,
    { mode: 0o600 },
  );
}

/** Out of a copy of the project, which whoever makes the keys has to trust once. */
export async function firstSigner(home: string, root: string): Promise<void> {
  const { files } = makeSigner(readAll(root));
  const { dependencies } = JSON.parse(readerOf(files)('package.json')) as { dependencies: object };
  const libraries = readLibraries(Object.keys(dependencies), path.join(root, 'packages', 'protocol'));
  await putSigner(home, { files, libraries });
}

const PLACES = [
  'package-lock.json',
  'packages/*/package.json',
  'packages/*/src/**/*.ts',
  'tools/publisher*/**',
];
const readAll = (root: string): Files =>
  new Map(
    globSync([...PLACES, START], { cwd: root })
      .map((name) => name.replaceAll('\\', '/'))
      .filter((name) => isOfSigner(name) && statSync(path.join(root, name)).isFile())
      .map((name) => [name, new Uint8Array(readFileSync(path.join(root, name)))]),
  );

/** Takes over what is new in the last version that was signed with it. Returns whether something was. */
export async function renewSigner(
  { talk, home, fetch, sourceAt }: World,
  last: NonNullable<Memory['last']>,
): Promise<boolean> {
  if (!home) return false;
  const source = await sourceAt(last.commit);
  const { files, names } = orProblem(() => makeSigner(source));
  const read = (name: string): Uint8Array | null => {
    const file = path.join(programOf(home), name);
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
  };
  const isNew = (place: string): boolean => {
    const here = read(place);
    return here === null || !Buffer.from(here).equals(files.get(place)!);
  };
  if (![...files.keys()].some(isNew)) return false;
  const changed = names.filter((name) => isNew(placeOf(name)));
  const { version, said_yes } = last;
  const whose =
    said_yes === null
      ? 'which you signed'
      : `which was not signed ${hereIn(home)} (you said yes to it on ${dayOf(said_yes)})`;
  talk.say(
    `Before version ${version}, ${whose}, the program that signs was a different one. New in it:`,
    ...listed([...changed, ...(isNew('npm-shrinkwrap.json') ? ['package-lock.json'] : [])]),
    '',
    ...(said_yes === null
      ? [
          'Whoever changes these files can steal your key. If you looked at them when you signed that version, say yes.',
        ]
      : [
          'Whoever changes these files can steal your key. Say yes only when you remember where you signed that version.',
          `If you do not, somebody else may have your key. Say no, and end it with the one on paper: ${commandAt(home)} end-key`,
        ]),
  );
  if (!/^y(?:es)?$/i.test(await talk.ask('Use the new ones from now on? (yes or no)'))) throw new Stopped();
  const own = (): OwnPackage => {
    const lock = new Map([['npm-shrinkwrap.json', read('npm-shrinkwrap.json')!]]);
    const { packages } = JSON.parse(readerOf(lock)('npm-shrinkwrap.json')) as { packages: object };
    const there = Object.keys(packages).flatMap((name) => name.split('node_modules/')[1] ?? []);
    return { version: '', files: lock, libraries: readLibraries(there, programOf(home)) };
  };
  try {
    await putSigner(home, { files, libraries: await librariesFor({ fetch, own }, files, Infinity) });
  } catch (error) {
    throw new Problem(
      `The new files could not be put there: ${(error as Error).message}. Nothing was signed.`,
    );
  }
  talk.say('', 'Done. Nothing was signed yet: please type the same command again.');
  return true;
}
