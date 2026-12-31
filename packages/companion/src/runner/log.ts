import { createHash, randomBytes } from 'node:crypto';
import { type FileHandle, mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A log for the person whose computer this is. It is private to them and never uploaded. Only its fingerprint is
 * signed. If they show the log one day, everybody can see that it is the one from that day.
 */
export interface JobLog {
  readonly path: string;
  section(title: string, text: string): Promise<void>;
  /**
   * Ends the file and returns its fingerprint. Whatever is written later goes into a second file next to it, whose name
   * says whether the fingerprint is part of a signed statement. Such a log stays longer, see `leftovers.ts`.
   */
  seal(is: 'signed' | 'only_here'): Promise<string>;
  close(): Promise<void>;
}

/** The ending of the file that holds the signed statement. */
export const SIGNED = '.signed.log';
const FIRST_LINE = 'A random number, so that nobody can guess from the signed fingerprint what is in here:';

const fingerprint = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** For whoever shows a log: it is the signed one if this is `activity.log` in the statement. */
export const logDigest = async (path: string): Promise<string> => fingerprint(await readFile(path));

export async function openJobLog(directory: string, now: number): Promise<JobLog> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date(now).toISOString().slice(0, 19).replaceAll(':', '-');
  const name = join(directory, `job-${stamp}-${randomBytes(4).toString('hex')}`);
  const path = `${name}.log`;
  let handle: FileHandle | null = await open(path, 'wx', 0o600);
  let ending = '.log';
  await handle.appendFile(`${FIRST_LINE} ${randomBytes(32).toString('hex')}\n\n`);
  const close = async (): Promise<void> => {
    const open_ = handle;
    handle = null;
    await open_?.close();
  };
  return {
    path,
    section: async (title, text) => {
      handle ??= await open(`${name}${ending}`, 'wx', 0o600);
      await handle.appendFile(`== ${title}\n${text.toWellFormed()}\n\n`);
    },
    seal: async (is) => {
      await close();
      ending = is === 'signed' ? SIGNED : '.after.log';
      return logDigest(path);
    },
    close,
  };
}
