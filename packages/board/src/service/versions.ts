import { ApiError, type Envelope, say } from '@invitedhands/protocol';
import { VersionListSchema } from '@invitedhands/protocol/versions';
import { LIMITS } from '../limits.ts';
import { holds, NO_VERSIONS, readFromGitHub, withLines } from '../own-versions.ts';
import { type Board, parse } from './board.ts';

/** The signed lines about versions of our own program, see `own-versions.ts`. */

export async function versions(board: Board): Promise<{ lines: Envelope[]; read_at: number | null }> {
  const { kept, read_at } = board.options.versions ? await board.store.versionList() : NO_VERSIONS;
  return { lines: kept.map(({ envelope }) => envelope), read_at };
}

/**
 * Whoever publishes can bring a line here as well, for the day on which somebody else has our account at GitHub. The
 * signature says enough, so nobody has to say who they are.
 */
export async function addVersions(
  board: Board,
  body: unknown,
): Promise<{ lines: Envelope[]; read_at: number | null }> {
  const { lines } = parse(VersionListSchema, body);
  const { versions: ours } = board.options;
  for (let tries = 0; ours && lines.length <= LIMITS.signaturesAtOnce && tries < 3; tries++) {
    const before = await board.store.versionList();
    const kept = await withLines(ours.keys, before.kept, lines);
    // Anybody can send back what we gave out. When that counted as a change, it could keep out what comes from GitHub.
    if (kept === before.kept && holds(before, lines)) return versions(board);
    if (kept === before.kept) break;
    if (await board.store.keepVersions({ ...before, kept })) return versions(board);
  }
  const detail = `Send at most ${LIMITS.signaturesAtOnce} lines, signed with a key for our versions that still counts.`;
  throw new ApiError('unprocessable', say('request_not_accepted'), detail);
}

/** False when it was not the time for it. */
export async function readVersions(board: Board): Promise<boolean> {
  const { versions: ours } = board.options;
  if (!ours) return false;
  const before = await board.store.versionList();
  const now = board.now();
  if (now - (before.read_at ?? 0) < LIMITS.versionsAgainMs) return false;
  await board.store.keepVersions(await readFromGitHub(ours, before, now));
  return true;
}
