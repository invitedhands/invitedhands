import type { Changeset } from '@invitedhands/protocol';

/** Which lines of a file a change is responsible for. The board and the reviewer's program ask the same function. */

type Hunks = Changeset['files'][number]['hunks'];

/** What a change does to a line, it often does by putting something above it or taking something away there. */
const NEAR = 10;

/**
 * Whether a flaw at this place can come from the change: in a new or a deleted file, in a changed file without a line,
 * and on or near a line that was added, altered or taken out. In doubt it can. That costs time, and the other mistake
 * would let a hole through.
 */
export function touches(
  { files }: Pick<Changeset, 'files'>,
  { path, line }: { path: string | null; line: number | null },
): boolean {
  const file = files.find((one) => one.path === path);
  if (!file) return false;
  if (file.op !== 'modify' || line === null) return true;
  return newPlaces(file.hunks).some(([first, count]) => line >= first - NEAR && line < first + count + NEAR);
}

/** The first new line of each hunk, counted in the new file, and how many there are. */
export function newPlaces(hunks: Hunks): [first: number, count: number][] {
  let shift = 0;
  return hunks.map(({ start, remove, add }) => {
    const first = start + shift + 1;
    shift += add.length - remove.length;
    return [first, add.length];
  });
}
