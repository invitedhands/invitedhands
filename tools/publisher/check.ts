import { gunzipSync } from 'node:zlib';
import { readCapped } from '../../packages/companion/src/http.ts';
import { unpack } from '../../packages/companion/src/program/library.ts';
import { compareVersions, readLines } from '../../packages/companion/src/program/lines.ts';
import {
  type Files,
  fingerprint,
  isNeeded,
  makePackage,
} from '../../packages/companion/src/program/package.ts';
import { fromBoard } from './board.ts';
import { ADDRESS, knownKeys, Problem, readList, type World } from './world.ts';

/** `check`: for everybody. Makes a version again and compares it with the signed line, and with what lies at npm. */

const MOST_BYTES = 100 * 1024 * 1024;
/** As it comes from npm. An update takes no larger one either. */
const MOST_PACKED = 30 * 1024 * 1024;

/** Whether everything fits. */
export async function checkVersion(world: World, wanted: string | undefined): Promise<boolean> {
  const keys = knownKeys(world);
  const { versions, twice, ended, valid } = await readLines(readList(world.root), keys);
  const version = wanted ?? [...versions.keys(), ...twice].sort(compareVersions).at(-1);
  if (version && twice.has(version))
    throw new Problem(`Two different versions were signed with the number ${version}. Do not use it.`);
  const line = version ? versions.get(version) : undefined;
  if (!line)
    throw new Problem(version ? `Nobody signed version ${version}.` : 'Nobody signed a version yet.');

  const source = new Map([...(await world.sourceAt(line.commit))].filter(([name]) => isNeeded(name)));
  const made = madeFrom(source);
  const atNpm = made && (await fromNpm(world.fetch, nameOf(made), line.version));
  const other = line.node === process.versions.node ? '' : ` (only certain with Node.js ${line.node})`;
  const atBoard = await fromBoard(world);
  const here = new Set(valid.map(({ id }) => id));
  const isAllHere = async (): Promise<boolean> =>
    (await readLines(atBoard ?? [], keys)).valid.every(({ id }) => here.has(id));
  const checks: [boolean, string][] = [
    [fingerprint(source) === line.source, 'The source at GitHub is the one that was signed.'],
    [isSame(made, line.package), `Made here from that source, the package is the signed one${other}.`],
    [isSame(atNpm, line.package), 'The package at npm is the signed one.'],
    [!ended.has(line.version), 'This version was not ended.'],
    ...(atBoard
      ? [
          [await isAllHere(), 'The list here has every signed line that the board knows.'] as [
            boolean,
            string,
          ],
        ]
      : []),
  ];
  world.talk.say(
    `Version ${line.version}, ${ADDRESS}/tree/${line.commit}`,
    ...checks.map(([ok, text]) => `${ok ? 'yes' : 'NO '}  ${text}`),
    ...(world.board && !atBoard ? ['?    The board did not answer, so its list was not compared.'] : []),
  );
  return checks.every(([ok]) => ok);
}

const isSame = (files: Files | null, signed: string): boolean =>
  files !== null && fingerprint(files) === signed;

function madeFrom(source: Files): Files | null {
  try {
    return makePackage(source);
  } catch {
    return null;
  }
}

const nameOf = (made: Files): string =>
  (JSON.parse(new TextDecoder().decode(made.get('package.json'))) as { name: string }).name;

/** Null when npm has no such version, or when it cannot be read. */
async function fromNpm(fetcher: typeof fetch, name: string, version: string): Promise<Files | null> {
  const file = `${name.split('/').at(-1)}-${version}.tgz`;
  try {
    const response = await fetcher(`https://registry.npmjs.org/${name}/-/${file}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 200) return null;
    const packed = await readCapped(response, MOST_PACKED);
    return unpack(gunzipSync(packed, { maxOutputLength: MOST_BYTES }));
  } catch {
    return null;
  }
}
