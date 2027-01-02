import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';

/**
 * Everything that differs between Linux, macOS and Windows is in this folder. Each function is told which system it
 * decides for, so that the tests cover all three on any of them.
 */
export interface Computer {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
}

export const HERE: Computer = {
  platform: process.platform,
  // Looked up each time, because it can be replaced as a whole.
  get env() {
    return process.env;
  },
};

/** Rules for file names of that system, not of the one that runs this. */
export const pathOf = ({ platform }: Pick<Computer, 'platform'>): path.PlatformPath =>
  platform === 'win32' ? path.win32 : path.posix;

/**
 * Whether this path means the same place wherever a program is started. On Windows `\tools` does not, although Node
 * calls it absolute: it is a folder on whatever drive is the current one.
 */
export const isFullPath = (place: string, { platform }: Pick<Computer, 'platform'> = HERE): boolean =>
  platform === 'win32' ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(place) : path.posix.isAbsolute(place);

/** Windows does not tell `Path` from `PATH`, but an ordinary object does. */
export function variable(name: string, { platform, env }: Computer): string | undefined {
  if (env[name] !== undefined || platform !== 'win32') return env[name];
  return Object.entries(env).find(([other]) => other.toUpperCase() === name.toUpperCase())?.[1];
}

/** On a drive of Windows. A share (`\\\\server\\share`) is a full path too, but whoever runs that server fills it. */
export const isOnDrive = (place: string): boolean => /^[a-z]:[\\/]/i.test(place);

/** Where Windows and the data of programs lie. None of these is ever on a share or relative. */
const ON_DRIVE = new Set(['SYSTEMROOT', 'WINDIR', 'PROGRAMFILES', 'PROGRAMDATA', 'LOCALAPPDATA']);

/**
 * Windows stands directly on a drive, under one of these names. A project can set the variable that names it, and we
 * start programs from there, so no other folder is believed.
 */
const WINDOWS_FOLDER = /^[a-z]:[\\/]+(?:windows|winnt)[\\/]*$/i;
const NAMES_OF_WINDOWS = new Set(['SYSTEMROOT', 'WINDIR']);

/** As far as it exists, the folder that a path really leads to. */
function realOf(place: string): string {
  try {
    return realpathSync(place);
  } catch {
    const above = path.dirname(place);
    return above === place ? place : path.join(realOf(above), path.basename(place));
  }
}

/** Whether a place is this folder or lies in it, by its name or, on this very system, by where it leads. */
export function isIn(folder: string, place: string, { platform }: Pick<Computer, 'platform'>): boolean {
  const rules = pathOf({ platform });
  const within = (above: string, below: string): boolean => {
    const way = rules.relative(above, below);
    return way !== '..' && !way.startsWith(`..${rules.sep}`) && !rules.isAbsolute(way);
  };
  return within(folder, place) || (platform === process.platform && within(realOf(folder), realOf(place)));
}

/**
 * Whether a place lies in the folder that the program was started in, which can be the project of a stranger, also
 * without any mark of Git. Somebody who works in their home folder, or above it, has no project that could be told
 * apart from it. A folder below the home folder of the account stays a project, also when a variable calls it home.
 */
export function isInProject(
  place: string,
  cwd: string | undefined,
  home: string,
  here: Pick<Computer, 'platform'>,
): boolean {
  if (!cwd || !isFullPath(cwd, here)) return false;
  // `HOME` and `USERPROFILE` are variables too, so the account is asked as well.
  const account = here.platform === process.platform ? accountHome() : null;
  if (
    account
      ? isIn(cwd, account, here) ||
        // A home folder outside the one of the account, as tests make one up.
        (!isIn(account, cwd, here) && isIn(home, cwd, here) && isIn(cwd, home, here))
      : isIn(cwd, home, here)
  )
    return false;
  return isIn(cwd, place, here);
}

/**
 * Whether a place that a variable names can be taken as one of this account: a full path in its home folder, and not in
 * the project.
 */
export const isOwnPlace = (
  place: string,
  cwd: string,
  account: string,
  here: Pick<Computer, 'platform'>,
): boolean =>
  isFullPath(place, here) && !isInProject(place, cwd, account, here) && isIn(account, place, here);

/**
 * An absolute folder from the environment. Anything else would depend on where this program was started. On Windows the
 * folders of the system and of program data have to be on a drive, because a project can set these variables.
 */
export function folderIn(name: string, here: Computer): string | null {
  const value = variable(name, here);
  if (!value || !isFullPath(value, here)) return null;
  if (here.platform !== 'win32') return value;
  if (NAMES_OF_WINDOWS.has(name.toUpperCase())) return WINDOWS_FOLDER.test(value) ? value : null;
  return ON_DRIVE.has(name.toUpperCase()) && !isOnDrive(value) ? null : value;
}

export const homeOf = (here: Computer): string | null =>
  folderIn(here.platform === 'win32' ? 'USERPROFILE' : 'HOME', here);

export const windowsFolder = (here: Computer): string => folderIn('SYSTEMROOT', here) ?? 'C:\\Windows';

/** A program that is part of Windows. */
export const partOfWindows = (name: string, here: Computer): string =>
  path.win32.join(windowsFolder(here), 'System32', name);

/**
 * Where a program starts that needs no folder. On Windows every user may create folders in `C:\`, which is what `/`
 * means there, and some programs load settings and add-ons from the folder they start in.
 */
export const neutralFolder = (here = HERE): string => (here.platform === 'win32' ? windowsFolder(here) : '/');

/**
 * The home folder to fall back to on Windows. `os.homedir()` follows `USERPROFILE`, so when that is not on a drive the
 * account is asked instead. An account whose own home is on a share keeps it.
 */
export const windowsHome = (home: string, account: () => string | null = accountHome): string =>
  isOnDrive(home) ? home : (account() ?? home);

/**
 * The home folder as the account of this computer has it, whatever the variables say. Null where the account stands in
 * no list of the computer, as in some containers.
 */
export function accountHome(): string | null {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}
