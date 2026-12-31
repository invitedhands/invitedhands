import { type Computer, folderIn, HERE, partOfWindows, pathOf, variable, windowsFolder } from './computer.ts';

/** The environment of the programs that we start. It is always complete: nothing else is passed on. */

/** Programs on Windows need these to work at all. They name folders of the system and hold nothing secret. */
export const WINDOWS_VARIABLES = [
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'PROGRAMFILES',
  'PROGRAMDATA',
  'TEMP',
  'TMP',
] as const;

/**
 * Windows looks for a program in the current folder before anywhere else, and that can be the project of a stranger.
 * It leaves that out where this variable exists, whatever its value. This is for what our programs start themselves.
 * When we start one, Windows asks our own environment instead, so there only a full path helps.
 */
export const onlyInstalled = (here = HERE): Record<string, string> =>
  here.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {};

const NAMES_WINDOWS = new Set(['SYSTEMROOT', 'WINDIR']);
const isFolderOfWindows = (name: string): boolean =>
  NAMES_WINDOWS.has(name) || ['PROGRAMFILES', 'PROGRAMDATA', 'LOCALAPPDATA'].includes(name);

/** The named variables that are set here, under exactly these names. */
export function pick(names: readonly string[], here = HERE): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      let value = variable(name, here);
      // A folder of Windows that is on a share or relative is not handed on. Programs need the two that name Windows.
      if (value && here.platform === 'win32' && isFolderOfWindows(name))
        value = folderIn(name, here) ?? (NAMES_WINDOWS.has(name) ? windowsFolder(here) : undefined);
      return value ? [[name, value]] : [];
    }),
  );
}

/** Folders with the programs of the system. `first` goes in front. */
export function programPath(here: Computer, first: readonly string[] = []): string {
  const folders = {
    win32: [
      partOfWindows('', here),
      windowsFolder(here),
      partOfWindows('Wbem', here),
      partOfWindows('WindowsPowerShell\\v1.0', here),
    ],
    darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'],
    linux: ['/usr/local/bin', '/usr/bin', '/bin'],
  };
  const { platform } = here;
  const own = platform === 'win32' || platform === 'darwin' ? folders[platform] : folders.linux;
  return [...new Set([...first, ...own])].join(pathOf(here).delimiter);
}

/**
 * For a program that must not see any setting or login of this person. `home` is an empty folder.
 *
 * On Windows, Node adds variables that are missing here from our own environment, and among them is the real home
 * folder. So everything that leads there is set, not left out.
 */
export function bareEnvironment(
  home: string,
  here = HERE,
  first: readonly string[] = [],
): Record<string, string> {
  const env = { PATH: programPath(here, first), HOME: home };
  if (here.platform !== 'win32') return env;
  const { join, parse } = pathOf(here);
  const drive = parse(home).root.replace(/(?<![\\/])[\\/]+$/, '');
  return {
    ...pick(WINDOWS_VARIABLES, here),
    ...onlyInstalled(here),
    ...env,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
  };
}
