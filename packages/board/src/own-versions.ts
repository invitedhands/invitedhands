import { readVersionList } from '@invitedhands/github';
import { deviceIdOf, type Envelope, fromBase64, sha256 } from '@invitedhands/protocol';
import {
  compareVersions,
  END_TYPE,
  EndLineSchema,
  PUBLISHER_KEYS,
  type PublisherKeys,
  readLines,
  type SignedLine,
  toKeep,
  VersionListSchema,
} from '@invitedhands/protocol/versions';
import { z } from 'zod';
import { shuffled } from './assignment.ts';
import { LIMITS } from './limits.ts';

/**
 * The signed lines about versions of our own program, for computers that ask here as well as at GitHub. Whoever has our
 * account at GitHub can take the line away that ends a version with a hole. Here it stays. We cannot make one up
 * either: each computer checks the signatures itself, and the keys for them are not here.
 */

export interface OwnVersions {
  keys: PublisherKeys;
  /** The list as it stands at GitHub. */
  read: () => Promise<string>;
}
/** Null as long as there are no keys. Then nobody is asked. */
export const OWN_VERSIONS: OwnVersions | null = PUBLISHER_KEYS && {
  keys: PUBLISHER_KEYS,
  read: () => readVersionList(),
};

export interface VersionList {
  /** Every line that ever counted. Only the key on paper takes lines away, by ending the usual key. */
  kept: readonly SignedLine[];
  /** When GitHub showed us its list the last time. */
  read_at: number | null;
  /** Counts the changes, so that two at the same moment do not lose one. */
  change: number;
  /** Of the text that GitHub showed then, and of our keys. While they stay the same there is nothing to check. */
  seen: string | null;
}
export const NO_VERSIONS: VersionList = { kept: [], read_at: null, change: 0, seen: null };

/** All of it is one value in the database, which takes two megabytes at most. A usual line has less than one KiB. */
const MOST_BYTES = 1024 * 1024;

const Claimed = z.object({
  payloadType: z.string(),
  signatures: z.tuple([z.object({ keyid: z.string() })]),
});
const signerOf = ({ signatures }: { signatures: readonly { keyid: string }[] }): string =>
  signatures[0]!.keyid;

/** Whether all of these are in the list already. */
export const holds = ({ kept }: VersionList, lines: readonly unknown[]): boolean => {
  const have = new Set(kept.map(({ envelope }) => JSON.stringify(envelope)));
  return lines.length > 0 && lines.every((line) => have.has(JSON.stringify(line)));
};

export async function readFromGitHub(
  { keys, read }: OwnVersions,
  before: VersionList,
  now: number,
): Promise<VersionList> {
  const text = await read();
  const seen = await sha256(`${keys.paper} ${keys.daily} ${text}`);
  if (seen === before.seen) return { ...before, read_at: now };
  const have = new Set(before.kept.map(({ envelope }) => JSON.stringify(envelope)));
  const signers = await signersNow(keys, before.kept);
  const fresh = VersionListSchema.parse(JSON.parse(text)).lines.flatMap((line) => {
    const { success, data } = Claimed.safeParse(line);
    const isFresh = success && signers.has(signerOf(data)) && !have.has(JSON.stringify(line));
    return isFresh ? [{ line, ends: data.payloadType === END_TYPE }] : [];
  });
  // By chance and some of each kind, so that damaged lines do not keep the others out for ever.
  const [ends, names] = [true, false].map((kind) => shuffled(fresh.filter((one) => one.ends === kind)));
  const some = [...ends!.slice(0, LIMITS.signaturesAtOnce / 2), ...names!]
    .slice(0, LIMITS.signaturesAtOnce)
    .map(({ line }) => line);
  const kept = await withLines(keys, before.kept, some);
  return { ...before, kept, read_at: now, seen: some.length === fresh.length ? seen : null };
}

/** The same list, and not only an equal one, when nothing in it is new. What it had was checked when it came. */
export async function withLines(
  keys: PublisherKeys,
  kept: readonly SignedLine[],
  lines: readonly unknown[],
): Promise<readonly SignedLine[]> {
  const known = await readLines(lines, keys);
  if (known.valid.length === 0) return kept;
  const all = [...kept, ...known.valid];
  const signers = await signersNow(keys, all);
  const paper = await deviceIdOf(keys.paper);
  const once = new Map<string, SignedLine>();
  for (const one of all) {
    if (!signers.has(signerOf(one.envelope))) continue;
    // The paper can sign once more what the usual key had signed, and only its line stays when that key ends.
    if (!once.has(one.id) || signerOf(one.envelope) === paper) once.set(one.id, one);
  }
  const left = [...once.values()];
  const isEnd = ({ names }: SignedLine): boolean => names === null;
  const ordered = [...left.filter(isEnd), ...left.filter((one) => !isEnd(one))];
  const next = withinBytes(toKeep({ ...known, valid: ordered }, newestOf(ordered)).kept);
  return textOf(next) === textOf(kept) ? kept : next;
}
const textOf = (list: readonly SignedLine[]): string => JSON.stringify(list.map(({ envelope }) => envelope));

/** Whose lines count: both keys, or only the paper once it has ended the usual one. */
async function signersNow(keys: PublisherKeys, kept: readonly SignedLine[]): Promise<Set<string>> {
  const [paper, daily] = await Promise.all([deviceIdOf(keys.paper), deviceIdOf(keys.daily)]);
  const isOver = kept.some(
    ({ names, envelope }) =>
      names === null && signerOf(envelope) === paper && endedKeys(envelope).includes(keys.daily),
  );
  return new Set(isOver ? [paper] : [paper, daily]);
}
/** Of a line whose signature was checked already. */
const endedKeys = ({ payload }: Envelope): string[] =>
  EndLineSchema.parse(JSON.parse(new TextDecoder().decode(fromBase64(payload)))).ended_keys;

function newestOf(valid: readonly SignedLine[]): string {
  const versions = valid.flatMap(({ names }) =>
    names === null || names === 'something newer' ? [] : [names.version],
  );
  return versions.sort(compareVersions).at(-1) ?? '0.0.0';
}

/** What matters most comes first. */
function withinBytes(kept: readonly SignedLine[]): readonly SignedLine[] {
  let left = MOST_BYTES;
  const over = kept.findIndex((one) => {
    left -= JSON.stringify(one).length;
    return left < 0;
  });
  return over < 0 ? kept : kept.slice(0, over);
}
