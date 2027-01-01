import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { findSecrets, matchesAny, pathProblem } from '@invitedhands/protocol';
import { Folder } from '../discovery/folder.ts';
import { assignsSecret, maySecret, ProjectFiles } from '../draft/files.ts';
import { CliError, EXIT } from '../errors.ts';
import { bareEnvironment, findProgram, gitSettings, neutralFolder } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { lstatOrNull } from '../state/files.ts';
import { plural } from '../terminal.ts';
import {
  AGENT_FILES,
  asText,
  isAgentFile,
  type MemoryFile,
  MemoryTree,
  readRegular,
  TREE_LIMITS,
  type Tree,
} from '../workspace/index.ts';

/**
 * A copy of the files that other people get, which are the files that Git knows. Whatever else lies in the folder of a
 * maintainer, such as private notes and local settings, stays out: a volunteer does not have it, and an assistant or a
 * test must not see it by accident. The copy is in memory. Who needs it as a folder removes that folder again.
 */

export interface ProjectCopy {
  project: Tree;
  files: number;
  /** What was left out and why, as sentences. */
  notes: string[];
}

const GIT_LIMIT = 16 * 1024 * 1024;

const listFiles = (git: string, cwd: string, allowed: string[]) =>
  runManaged({
    file: git,
    // Nothing that the settings of the project name may start.
    args: [
      ...['core.fsmonitor=false', ...gitSettings(git), ...allowed].flatMap((setting) => ['-c', setting]),
      ...['ls-files', '-z', '--stage'],
    ],
    cwd,
    env: {
      ...bareEnvironment(neutralFolder()),
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    },
    timeout_ms: 30_000,
    max_stdout: GIT_LIMIT,
  });

/** Folders of other accounts that this person allowed Git to read, as settings. Their other settings stay unread. */
async function allowedFolders(git: string): Promise<string[]> {
  const { XDG_CONFIG_HOME } = process.env;
  const { stdout } = await runManaged({
    file: git,
    args: ['config', '-z', '--get-all', 'safe.directory'],
    cwd: neutralFolder(),
    env: { ...bareEnvironment(homedir()), ...(XDG_CONFIG_HOME ? { XDG_CONFIG_HOME } : {}) },
    timeout_ms: 30_000,
    max_stdout: GIT_LIMIT,
  });
  return stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((folder) => `safe.directory=${folder}`);
}

/**
 * Names and modes. The mode comes from Git and not from the disk, because that is what volunteers get, and because
 * Windows has none. Null without a Git checkout.
 */
async function trackedFiles(folder: Folder): Promise<Map<string, string> | null> {
  let top = folder.root;
  while (!lstatOrNull(path.join(top, '.git'))) {
    const parent = path.dirname(top);
    if (parent === top) return null;
    top = parent;
  }
  const git = findProgram('git');
  let listed = git ? await listFiles(git, folder.root, []) : null;
  const of_others = listed?.stderr.includes('dubious ownership') === true;
  if (git && of_others) listed = await listFiles(git, folder.root, await allowedFolders(git));
  if (listed?.code !== 0)
    throw new CliError(
      EXIT.problem,
      `Git could not list the files of ${folder.root}, so it is unclear which ones are public. Nothing was started.`,
      of_others
        ? 'The folder belongs to another account of this computer. "git status" shows there how to allow it.'
        : 'Check that "git ls-files" works there.',
    );
  return new Map(
    [...listed.stdout.toString('utf8').matchAll(/(\d{6}) [0-9a-f]+ \d\t([^\0]+)\0/g)].map(
      ([, mode, name]) => [name!, mode!],
    ),
  );
}

export type Keep = (path: string, content: Buffer) => string | null;

/** Everything that a volunteer gets. */
export const everything: Keep = () => null;

/** What a maintainer already told agents in plain words is worth reading. The rest only configures a program. */
const WRITTEN_FOR_AGENTS =
  /(?:^|\/)(?:(?:AGENTS|CLAUDE|GEMINI)[^/]*\.md|\.cursorrules|\.windsurfrules)$|^\.github\/copilot-instructions\.md$|^\.cursor\/rules\/[^/]+$/;

/** An assistant reads text. It never gets files that may hold secrets, or settings that configure an assistant. */
export const forAssistant: Keep = (name, content) => {
  if (maySecret(name)) return 'may hold passwords or keys';
  if (isAgentFile(name) && !WRITTEN_FOR_AGENTS.test(name))
    return matchesAny(AGENT_FILES, name) === null
      ? 'are hidden files that may configure a program'
      : 'configure an AI assistant';
  if (content.length > 1024 * 1024) return 'are too large to read';
  const text = asText(content);
  if (text === null) return 'are not text';
  return findSecrets(text).length > 0 || assignsSecret(text) ? 'seem to contain a password or a key' : null;
};

export async function copyProject(folder: Folder, keep: Keep): Promise<ProjectCopy> {
  const tracked = await trackedFiles(folder);
  const names = tracked?.keys() ?? new ProjectFiles(folder).walk().files;
  const files = new Map<string, MemoryFile>();
  const skipped = new Map<string, number>();
  const skip = (why: string): void => void skipped.set(why, (skipped.get(why) ?? 0) + 1);
  let size = 0;
  for (const name of names) {
    const stats = pathProblem(name) === null ? lstatOrNull(path.join(folder.root, name)) : null;
    if (!stats) continue;
    // On Windows, Git writes a link as an ordinary file with the place in it.
    if (!stats.isFile() || tracked?.get(name) === '120000') {
      skip('are links or other projects inside this one');
      continue;
    }
    const bytes = await readRegular(folder.root, name).catch(() => null);
    const why = bytes === null ? 'could not be read' : keep(name, bytes);
    if (bytes === null || why !== null) {
      skip(why!);
      continue;
    }
    size += bytes.length;
    const executable = tracked ? tracked.get(name) === '100755' : (stats.mode & 0o111) !== 0;
    files.set(name, { bytes, executable });
    if (files.size > TREE_LIMITS.files || size > TREE_LIMITS.total_bytes)
      throw new CliError(EXIT.problem, 'This project is too large for that. Nothing was started.');
  }
  if (files.size === 0)
    throw new CliError(
      EXIT.problem,
      `There are no files in ${folder.root} that Git knows. Nothing was started.`,
      'Volunteers only get files that are committed. Add them with "git add" first.',
    );
  const notes = [...skipped].map(([why, count]) => `${plural(count, 'file')} left out: they ${why}.`);
  if (!tracked) notes.unshift('This is no Git checkout, so all files count, also those that are not public.');
  return { project: new MemoryTree(files), files: files.size, notes };
}

/** Writes the copy into a new private temporary folder. Whoever asks for it removes it. */
export async function writeCopy(copy: ProjectCopy, platform: NodeJS.Platform): Promise<string> {
  const { files } = await copy.project.walk();
  const dir = mkdtempSync(path.join(tmpdir(), 'invitedhands-setup-'));
  try {
    if (platform !== 'win32') chmodSync(dir, 0o700);
    const prefix = dir + path.sep;
    for (const name of files.keys()) {
      if (pathProblem(name) !== null) continue;
      const dest = path.resolve(dir, name);
      if (!dest.startsWith(prefix)) continue;
      mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const bytes = await copy.project.read(name);
      writeFileSync(dest, bytes, { mode: 0o600, flag: 'wx' });
    }
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** The copy as a folder, for what only reads folders. It is gone when `use` is done. */
export async function withSeen<T>(
  copy: ProjectCopy,
  platform: NodeJS.Platform,
  use: (seen: Folder) => T,
): Promise<T> {
  const dir = await writeCopy(copy, platform);
  try {
    return use(new Folder(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
