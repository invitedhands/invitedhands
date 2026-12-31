import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { acquireLock, Busy, type Lock } from '../state/lock.ts';

/**
 * One job at a time on this computer, also when it is only a maintainer who tries their own tests. While it runs, no
 * other command removes what it uses.
 */
export async function alone<T>(ctx: Context, body: () => Promise<T>): Promise<T> {
  let lock: Lock;
  try {
    lock = acquireLock(ctx.paths.workLock, 0);
  } catch (error) {
    if (!(error instanceof Busy)) throw error;
    throw new CliError(EXIT.blocked, 'Another job is running on this computer. Only one runs at a time.');
  }
  try {
    return await body();
  } finally {
    lock.release();
  }
}
