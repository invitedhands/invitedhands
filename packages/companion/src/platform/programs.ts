import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path/win32';
import { type Computer, HERE, homeOf, isFullPath, pathOf, variable } from './computer.ts';

/** Finds programs and says how to start them, always without a shell. */

/** Replaced in tests, because the folders of one system do not exist on another. */
export interface Disk {
  isProgram(file: string): boolean;
  read(file: string): string;
}

const DISK: Disk = {
  isProgram(file) {
    try {
      if (!statSync(file).isFile()) return false;
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  read: (file) => readFileSync(file, 'utf8').slice(0, 64 * 1024),
};

/**
 * Installers use these folders without always adding them to PATH. A program that is started by another one, for
 * example by an editor on a Mac, often gets a shorter PATH than a terminal.
 */
function usualFolders(here: Computer): string[] {
  const home = homeOf(here);
  const own = (...parts: string[]): string[] => (home ? [pathOf(here).join(home, ...parts)] : []);
  if (here.platform !== 'darwin') return own('.local', 'bin');
  return [
    ...own('.local', 'bin'),
    ...own('.docker', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/Applications/Docker.app/Contents/Resources/bin',
  ];
}

/** `npm run` and `npx` put this folder of the current project in front of PATH, and its programs came with the project. */
const OF_A_PROJECT = /[\\/]node_modules[\\/]+\.bin[\\/]*$/i;

/** Every folder in which programs are looked for, in order. Never one that depends on where this was started. */
export function searchFolders(here: Computer): string[] {
  const { delimiter } = pathOf(here);
  const named = (variable('PATH', here) ?? '')
    .split(delimiter)
    .map((folder) => (here.platform === 'win32' ? folder.replaceAll('"', '') : folder));
  return [...new Set([...named, ...usualFolders(here)])].filter(
    (folder) => isFullPath(folder, here) && !OF_A_PROJECT.test(folder),
  );
}

const FOLDER = '"%(?:~dp0|dp0%)\\\\';
const NATIVE = new RegExp(`^[ \\t@]*${FOLDER}([^"%\\r\\n]{1,500}\\.exe)"[ \\t]+%\\*[ \\t]*$`, 'gim');
const SCRIPT = new RegExp(
  `(?:"%_prog%"|${FOLDER}node\\.exe"|\\bnode(?:\\.exe)?)[ \\t]+${FOLDER}([^"%\\r\\n]{1,500}\\.[cm]?js)"[ \\t]+%\\*[ \\t]*$`,
  'gim',
);

/**
 * npm and pnpm install a program on Windows as a small `.cmd` file that calls the real one. Node refuses to start such
 * a file without a shell, and a shell would read the text of strangers as commands. So the real program is started
 * instead. Null when the file does anything else than calling exactly one program or one script for Node.
 */
export function behindShim(file: string, text: string): string | null {
  const targets = new Set([...text.matchAll(NATIVE), ...text.matchAll(SCRIPT)].map(([, target]) => target!));
  const [target] = targets;
  if (targets.size !== 1 || target === undefined) return null;
  if (text.includes('"%_prog%"') && !/^[ \t]*SET "_prog=node"\s*$/im.test(text)) return null;
  return pathOf({ platform: 'win32' }).join(dirname(file), target);
}

function find(name: string, here: Computer, disk: Disk): { program: string | null; shim: string | null } {
  let shim: string | null = null;
  for (const folder of searchFolders(here)) {
    const file = pathOf(here).join(folder, name);
    if (here.platform !== 'win32') {
      if (disk.isProgram(file)) return { program: file, shim };
      continue;
    }
    if (disk.isProgram(`${file}.exe`)) return { program: `${file}.exe`, shim };
    if (!disk.isProgram(`${file}.cmd`)) continue;
    shim ??= `${file}.cmd`;
    const real = behindShim(`${file}.cmd`, disk.read(`${file}.cmd`));
    if (real && disk.isProgram(real)) return { program: real, shim };
  }
  return { program: null, shim };
}

/** Full path of an installed program. Only names are looked at; nothing is started. */
export const findProgram = (name: string, here = HERE, disk = DISK): string | null =>
  find(name, here, disk).program;

/** Why `findProgram` found nothing, for the person at this computer. */
export function whyMissing(name: string, here = HERE, disk = DISK): string {
  const { shim } = find(name, here, disk);
  return shim
    ? `${shim} cannot be started safely. Install ${name} with the installer from its own website instead`
    : `${name} was not found`;
}

/** The file to start and what goes before its arguments. Windows cannot start a script by itself. */
export const startOf = (file: string, here = HERE): [file: string, before: string[]] =>
  here.platform === 'win32' && /\.[cm]?js$/i.test(file) ? [process.execPath, [file]] : [file, []];
