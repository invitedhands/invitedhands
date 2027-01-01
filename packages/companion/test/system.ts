import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

/**
 * What the tests need to know about the system they run on.
 *
 * The constants are reasons to skip a test, or `false`. They are only for what a system really does not have.
 * Something that should work there and does not is marked `todo` instead, so that it still runs and stays visible.
 */

const windows = process.platform === 'win32';

export const NO_MODES = windows && 'Windows has no permission bits';
export const NO_PIPES = windows && 'Windows has no named pipes among its files';
export const NO_SHELL = windows && 'Windows has no /bin/sh';

/** Folders that were still in use when their test ended. */
const later = new Set<string>();
process.once('exit', () => {
  for (const folder of later)
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
    } catch (error) {
      console.error(`A folder of a test is still there: ${String(error)}`);
    }
});

/**
 * A new folder that disappears after the test. It has its real name, because the usual one is a link on a Mac and can
 * be a short form on Windows.
 *
 * What a test puts away goes in the order in which it was started, and the first failure ends that. The folder is
 * mostly the first. Windows keeps it while a page has a lock in it, and the page would then stay open for ten minutes.
 * So a folder that is still in use fails nothing and goes at the very end.
 */
export function newFolder(prefix: string, after: (remove: () => void) => void, base = tmpdir()): string {
  const folder = mkdtempSync(join(realpathSync.native(base), prefix));
  after(() => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      later.add(folder);
    }
  });
  return folder;
}

/**
 * Puts the variables of this process back after a test. They are changed one by one, because an ordinary object in
 * place of `process.env` would tell `Path` from `PATH` on Windows.
 */
export function restoreEnvironment(after: (restore: () => void) => void): void {
  const before = { ...process.env };
  after(() => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  });
}

/**
 * Puts a program into `folder` that can be found there by its name, on every system. `source` is a module for Node.
 * On Windows it gets the kind of small file that npm makes there. Returns the file that is found.
 */
export function standIn(folder: string, name: string, source: string): string {
  const file = join(folder, windows ? `${name}.mjs` : name);
  writeFileSync(file, `#!${process.execPath}\n${source}`);
  chmodSync(file, 0o755);
  if (windows) writeFileSync(join(folder, `${name}.cmd`), `@node "%~dp0\\${name}.mjs" %*\r\n`);
  return file;
}

/**
 * What `action` gives back, and how long the processor worked on it in milliseconds. A clock would also count what other programs do in the
 * meantime, and a limit would then fail on a busy computer. Only for actions that wait for nothing.
 */
export function workOf<Result>(action: () => Result): [Result, work: number] {
  const before = process.cpuUsage();
  const result = action();
  const { user, system } = process.cpuUsage(before);
  return [result, Math.round((user + system) / 1000)];
}

/** Windows lets only administrators make links to files, unless its developer mode is on. */
function linkProblem(): string | false {
  if (!windows) return false;
  let remove = (): void => undefined;
  try {
    symlinkSync(
      'nothing',
      join(
        newFolder('link-test-', (done) => (remove = done)),
        'link',
      ),
    );
    return false;
  } catch {
    return 'this account may not make links to files (turn on the developer mode of Windows)';
  } finally {
    remove();
  }
}
export const NO_FILE_LINKS = linkProblem();

/** For a test in which a link to a file is one case of several. Says so when that case has to be left out. */
export function linkFile(t: TestContext, target: string, link: string): boolean {
  if (NO_FILE_LINKS) t.diagnostic(`one case left out: ${NO_FILE_LINKS}`);
  else symlinkSync(target, link);
  return !NO_FILE_LINKS;
}

/** A link to a folder, which on Windows every account may make. Other systems ignore the last argument. */
export const linkFolder = (target: string, link: string): void => symlinkSync(target, link, 'junction');

/** Whether `a` and `A` are the same file, as on most disks of Windows and macOS. `folder` exists. */
export const oneCase = (folder: string): string | false =>
  existsSync(folder.toUpperCase()) &&
  existsSync(folder.toLowerCase()) &&
  'this disk takes a.txt and A.TXT for the same file';
