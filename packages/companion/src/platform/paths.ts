import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol/basics';
import {
  accountHome,
  type Computer,
  folderIn,
  isFullPath,
  isIn,
  isInProject,
  pathOf,
  windowsHome,
} from './computer.ts';

/** Where this program keeps its own files. Nothing outside these two directories is ever written. */
export interface StatePaths {
  configDir: string;
  stateDir: string;
  config: string;
  key: string;
  backups: string;
  history: string;
  ledger: string;
  notices: string;
  lookups: string;
  /** Names of the projects that welcome help, for plugins that must not use the network. */
  publicList: string;
  /** What the plugin has shown at the start of a conversation. Only the plugin writes it. */
  saidAtStart: string;
  /** Lists of other platforms, see `discover --elsewhere`. */
  elsewhere: string;
  /** Leads the browser to the local page, on systems where the address itself would be visible to others. */
  leadOn: string;
  /** Splits of large work that a maintainer reads or posts, so that an interrupted one can go on. */
  splits: string;
  /** Which projects this computer watches, and what it saw of them. */
  watched: string;
  /** Which versions of this program there are, and since when this computer knows it. */
  versions: string;
  stateLock: string;
  workLock: string;
  splitLock: string;
  /** Job logs, written by the runner. */
  logs: string;
}

/** Whether this home folder lies in a project: in a folder below the one of the account, where this was started. */
const homeInProject = (
  home: string,
  cwd: string | undefined,
  account: string,
  here: Pick<Computer, 'platform'>,
): boolean =>
  cwd !== undefined && !isIn(cwd, account, here) && isIn(account, cwd, here) && isIn(cwd, home, here);

/**
 * `HOME` and `USERPROFILE` are variables, and an assistant can hand on those of a project. So for a program that
 * really runs, a home folder outside the one of the account, or inside the project in the folder `cwd`, does not count.
 */
export function trustedHome(home: string, cwd?: string, account: string | null = accountHome()): string {
  const here = { platform: process.platform };
  if (!account) return home;
  return isIn(account, home, here) && !homeInProject(home, cwd, account, here) ? home : account;
}

/**
 * Where Windows programs keep what is for this computer only. The same for our files and for the timer. A project can
 * set the variable, so it only counts inside the home folder and outside of the folder `cwd`.
 */
export function localAppData(env: Computer['env'], home: string, cwd?: string): string {
  const here = { platform: 'win32' } as const;
  // `USERPROFILE` is a variable too.
  const account = process.platform === 'win32' ? accountHome() : null;
  const own = windowsHome(account && isInProject(home, cwd, account, here) ? account : home);
  const set = folderIn('LOCALAPPDATA', { ...here, env });
  return set && isIn(own, set, here) && !isInProject(set, cwd, own, here)
    ? set
    : path.win32.join(own, 'AppData', 'Local');
}

/** The folder that this program was started in. Unknown when it was deleted meanwhile, or for another system. */
function startedIn(platform: NodeJS.Platform): string | undefined {
  try {
    return platform === process.platform ? process.cwd() : undefined;
  } catch {
    return undefined;
  }
}

export function statePaths(
  env: Computer['env'],
  platform: NodeJS.Platform,
  home: string,
  cwd = startedIn(platform),
  // Not where another system is only described.
  account: string | null = platform === process.platform ? accountHome() : null,
): StatePaths {
  const { join } = pathOf({ platform });
  // Our files never go into the project, also when a variable calls a folder there the home folder.
  if (account !== null && homeInProject(home, cwd, account, { platform })) home = account;
  // Not where the home folder is made up, as in tests.
  const within = account !== null && isIn(account, home, { platform }) ? account : null;
  // The XDG specification says relative values must be ignored. One that leads into a project, or out of the home
  // folder of the account, is ignored too.
  const absolute = (value: string | undefined, fallback: string): string =>
    value &&
    isFullPath(value, { platform }) &&
    !isInProject(value, cwd, home, { platform }) &&
    (within === null || isIn(within, value, { platform }))
      ? value
      : fallback;
  let configDir: string;
  let stateDir: string;
  if (platform === 'win32') {
    // Not the folder for settings that follow a person to other computers: the key and the permissions given here are
    // for this computer only. Windows has no permission bits. This folder inherits the rights of the user's profile,
    // which lets in that user, the system and administrators.
    configDir = join(localAppData(env, home, cwd), PRODUCT.slug);
    stateDir = join(configDir, 'State');
  } else if (platform === 'darwin') {
    configDir = join(home, 'Library', 'Application Support', PRODUCT.slug);
    stateDir = join(configDir, 'State');
  } else {
    configDir = join(absolute(env.XDG_CONFIG_HOME, join(home, '.config')), PRODUCT.slug);
    stateDir = join(absolute(env.XDG_STATE_HOME, join(home, '.local', 'state')), PRODUCT.slug);
  }
  return {
    configDir,
    stateDir,
    config: join(configDir, 'config.json'),
    key: join(configDir, 'device-key.json'),
    backups: join(configDir, 'backups'),
    history: join(stateDir, 'history.jsonl'),
    ledger: join(stateDir, 'started-jobs.json'),
    notices: join(stateDir, 'notices.json'),
    lookups: join(stateDir, 'package-lookups.json'),
    publicList: join(stateDir, 'public-projects.json'),
    saidAtStart: join(stateDir, 'said-at-start.json'),
    elsewhere: join(stateDir, 'other-platforms.json'),
    leadOn: join(stateDir, 'open-page.html'),
    splits: join(stateDir, 'splits.json'),
    watched: join(stateDir, 'watched-projects.json'),
    versions: join(stateDir, 'versions.json'),
    stateLock: join(stateDir, 'state.lock'),
    workLock: join(stateDir, 'work.lock'),
    splitLock: join(stateDir, 'split.lock'),
    logs: join(stateDir, 'job-logs'),
  };
}

/** Versions of this program that this computer checked. `start.mjs` looks for them there. */
export interface ProgramPaths {
  /** Has one folder for each version. */
  folder: string;
  /** Names the version that counts, and is replaced in one step. */
  which: string;
  /** What the timer starts. Its place never changes. */
  start: string;
}

/**
 * `home` comes from the account (`accountHome`). An assistant can hand on the variables of a project, so no variable
 * may say where a program of ours lies.
 */
export function programPaths(platform: NodeJS.Platform, home: string): ProgramPaths {
  const { join } = pathOf({ platform });
  const folder = join(statePaths({}, platform, home).stateDir, 'program');
  return { folder, which: join(folder, 'which.json'), start: join(folder, 'start.mjs') };
}
