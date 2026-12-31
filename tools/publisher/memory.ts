import path from 'node:path';
import { deviceIdOf, type Envelope } from '@invitedhands/protocol/basics';
import {
  AnyLineSchema,
  compareVersions,
  type EndLine,
  EndLineSchema,
  type VersionLine,
  VersionLineSchema,
} from '../../packages/companion/src/program/lines.ts';
import { readPrivate, writePrivate } from '../../packages/companion/src/state/files.ts';
import { ADDRESS, nameOf, Problem, type World } from './world.ts';

/**
 * What was signed on this computer, in a file next to the key. Whoever has our GitHub account can take lines out of the
 * list there, and with a stolen key add some. This file is out of their reach, so only it says what was really ours.
 * Lines from elsewhere come in after a yes, and stay marked, because somebody can say yes too fast.
 */

const fileOf = (key: string): string => path.join(path.dirname(key), 'signed.json');
const MOST_BYTES = 8 * 1024 * 1024;

interface Kept {
  line: Envelope;
  /** When the person said that this line is theirs, in milliseconds. Null when it was signed here. */
  said_yes: number | null;
}

export interface Memory {
  /** The oldest first. */
  lines: Envelope[];
  /** Those that still count. What a key signed that was ended afterwards does not, unless the paper signed it again. */
  counts: readonly Envelope[];
  /** By the payload of each line: when the person said yes to it, or null when it was signed here. */
  since: ReadonlyMap<string, number | null>;
  /** The newest version that still counts and was not ended, and when the person said yes to it, as in `since`. */
  last: (VersionLine & { said_yes: number | null }) | null;
  /** Every number that was ever used. */
  used: readonly string[];
  ended: ReadonlySet<string>;
}

function read(file: string): Kept[] {
  try {
    const kept = JSON.parse(readPrivate(file, MOST_BYTES) ?? '[]') as Kept[];
    return kept.map(({ line, said_yes }) => {
      if (said_yes !== null && !Number.isSafeInteger(said_yes)) throw new Error('no moment');
      return { line: AnyLineSchema.parse(line), said_yes };
    });
  } catch {
    throw new Problem(`${file} is damaged. Please delete it. You are asked then which versions are yours.`);
  }
}

export async function readMemory({ keys, older }: World, key: string): Promise<Memory> {
  const kept = read(fileOf(key));
  const lines = kept.map(({ line }) => line);
  const papers = await idsOf([keys, older].flatMap((one) => one?.paper ?? []));
  // Only the one on paper can end a key.
  const byPaper = lines.filter(({ signatures }) => papers.includes(signatures[0]!.keyid));
  const gone = await idsOf(endsOf(byPaper).flatMap(({ ended_keys }) => ended_keys));
  const counts = lines.filter(({ signatures }) => !gone.includes(signatures[0]!.keyid));
  const ended = new Set(endsOf(counts).flatMap(({ ended_versions }) => ended_versions));
  const since = new Map(kept.map(({ line, said_yes }) => [line.payload, said_yes]));
  const left = counts.flatMap((line) =>
    versionsOf([line])
      .filter(({ version }) => !ended.has(version))
      .map((says) => ({ ...says, said_yes: since.get(line.payload) ?? null })),
  );
  return {
    ...{ lines, counts, since, ended, used: versionsOf(lines).map(({ version }) => version) },
    last: left.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null,
  };
}

/** What stands in a signature for the key. */
const idsOf = (keys: readonly string[]): Promise<string[]> =>
  Promise.all(keys.map((key) => deviceIdOf(key).catch(() => '')));

/** `said_yes`: they were signed somewhere else, and the person said at this moment that they are theirs. Returns all. */
export function remember(
  key: string,
  signed: readonly Envelope[],
  said_yes: number | null = null,
): Envelope[] {
  const kept = new Map(read(fileOf(key)).map((one) => [nameOf(one.line), one]));
  for (const line of signed)
    if (said_yes === null || !kept.has(nameOf(line))) kept.set(nameOf(line), { line, said_yes });
  const all = [...kept.values()];
  writePrivate(fileOf(key), `${JSON.stringify(all, null, 2)}\n`);
  return all.map(({ line }) => line);
}

// ---------------------------------------------------------------- what a line says

type Says = VersionLine | EndLine;

/** Null for a line in a newer form. */
export function contentOf({ payload }: Envelope): Says | null {
  const content: unknown = JSON.parse(Buffer.from(payload, 'base64').toString());
  for (const schema of [VersionLineSchema, EndLineSchema]) {
    const parsed = schema.safeParse(content);
    if (parsed.success) return parsed.data;
  }
  return null;
}

const versionsOf = (lines: readonly Envelope[]): VersionLine[] =>
  lines.map(contentOf).filter((one) => one !== null && 'version' in one);
const endsOf = (lines: readonly Envelope[]): EndLine[] =>
  lines.map(contentOf).filter((one) => one !== null && 'ended_keys' in one);

export const dayOf = (ms: number): string =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export function inWords(line: Envelope): string {
  const says = contentOf(line);
  if (!says) return 'something that this program is too old to read';
  if ('version' in says) return `version ${says.version}  ${ADDRESS}/commit/${says.commit}`;
  return `the end of ${[...says.ended_versions, ...says.ended_keys.map(() => 'a key')].join(' and ')}`;
}
