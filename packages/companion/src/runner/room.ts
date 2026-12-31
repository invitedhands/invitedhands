import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/** The space on the disk that a job needs. The project itself is never on it. */

const MB = 1024 * 1024;
/** For the packages that the tests of a project need, which are kept until the job is over. */
export const ROOM_FOR_TESTS = 500 * MB;
/** For the log and a few small files. */
export const ROOM_FOR_A_JOB = 50 * MB;

/** Checked before an assistant starts, because a disk that fills up later costs the allowance and gives nothing. */
export async function whyNoRoom(least: number): Promise<string | null> {
  const { bavail, bsize } = await statfs(tmpdir());
  const free = bavail * bsize;
  return free >= least
    ? null
    : `Only ${Math.floor(free / MB)} MB are free on this computer, and a job needs ${Math.ceil(least / MB)} MB.`;
}

const FULL = new Set(['ENOSPC', 'EDQUOT']);
/** Also for what other programs say, because they report it only in words. */
export const isFull = (error: unknown): boolean =>
  error instanceof Error &&
  (FULL.has((error as NodeJS.ErrnoException).code ?? '') ||
    /no space left on device|disk quota exceeded|not enough space on the disk/i.test(error.message));
