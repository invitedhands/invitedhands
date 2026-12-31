import { compareVersions, type KnownVersions, type VersionLine } from '@invitedhands/protocol/versions';

/** When a version that the signed lines name may be taken. */

export * from '@invitedhands/protocol/versions';

const DAY = 24 * 60 * 60 * 1000;
/** As long as nobody outside has to review a version, everybody gets this much time to say "look at this". */
export const WAIT_DAYS = 7;
/** No reviewer of our project sees what is inside of another version of a library. */
export const LIBRARY_DAYS = 14;

export type Next =
  | { kind: 'none' }
  | { kind: 'waits'; version: string; until: number }
  /** The newest first. When that one cannot be made here, the one before it may bring what is missing. */
  | { kind: 'ready'; lines: VersionLine[] };

/**
 * `seenAt`: since when this computer has seen the line for this version, with everything that it says. A date in a
 * commit is written by its author.
 */
export function nextVersion(
  known: Pick<KnownVersions, 'versions' | 'ended'>,
  current: string,
  seenAt: (version: string) => number | null,
  now: number,
): Next {
  const newer = [...known.versions.values()]
    .filter(({ version }) => compareVersions(version, current) > 0 && !known.ended.has(version))
    .sort((a, b) => compareVersions(b.version, a.version));
  const until = ({ version }: VersionLine): number => (seenAt(version) ?? now) + WAIT_DAYS * DAY;
  const lines = newer.filter((line) => until(line) <= now);
  if (lines.length > 0) return { kind: 'ready', lines };
  const [first] = newer.toSorted((a, b) => until(a) - until(b));
  return first ? { kind: 'waits', version: first.version, until: until(first) } : { kind: 'none' };
}
