import { lstatSync, statSync } from 'node:fs';
import { accountHome, type Computer, HERE, homeOf, isIn, isInProject, isOwnPlace } from './computer.ts';

/** Whether a variable leads into the folder that this was started in, which can be the project of a stranger. */
const fromProject = (place: string, here: Computer, cwd: string, account: string | null): boolean =>
  isInProject(place, cwd, account ?? homeOf(here) ?? '', here);

/** Whether this is a socket itself, and not a link to one or a file with its name. */
function isSocketFile(file: string): boolean {
  try {
    return lstatSync(file).isSocket();
  } catch {
    return false;
  }
}

/** Where Docker listens when it does not say so itself. */
export function usualAddress(
  here: Computer = HERE,
  exists: (file: string) => boolean = isSocketFile,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
): string {
  if (here.platform === 'win32') return 'npipe:////./pipe/docker_engine';
  // Docker Desktop on a Mac only makes the usual address when the person allows it. Without the account there is no
  // home folder to trust, see `isOnThisComputer`.
  const own = here.platform === 'darwin' && account !== null ? `${account}/.docker/run/docker.sock` : null;
  return `unix://${own && exists(own) && !fromProject(own, here, cwd, account) ? own : '/var/run/docker.sock'}`;
}

/** The names under which Docker and Podman listen on Windows. */
const ENGINE_PIPE = /^npipe:\/\/\/\/\.\/pipe\/(?:docker_engine|dockerDesktopLinuxEngine|podman-[\w.-]+)$/i;

interface Entry {
  uid: number;
  isSocket: () => boolean;
}

/** What is known about the files of the computer. `lstat` describes a link itself, `stat` what it leads to. */
export interface SocketFiles {
  lstat: (file: string) => Entry | null;
  stat: (file: string) => Entry | null;
  /** The number of the user who runs this. */
  uid: number | undefined;
}

const orNull =
  (read: (file: string) => Entry) =>
  (file: string): Entry | null => {
    try {
      return read(file);
    } catch {
      return null;
    }
  };

/** Files can only be looked at on this very system, and only where they have an owner with a number. */
const filesOf = ({ platform }: Computer): SocketFiles =>
  platform === 'win32' || platform !== process.platform
    ? { lstat: () => null, stat: () => null, uid: undefined }
    : { lstat: orNull(lstatSync), stat: orNull(statSync), uid: process.getuid?.() };

/** Where the system itself puts them. Installations make links here. */
const SYSTEM_SOCKETS = new Set(
  ['docker.sock', 'podman/podman.sock'].flatMap((name) => [`/run/${name}`, `/var/run/${name}`]),
);
/** The folder of one user's running programs, named after their number. */
const USER_SOCKET = /^\/(?:var\/)?run\/user\/(\d+)\/./;

/**
 * A pipe can also belong to another computer, which then has its name where the dot is, and so can a socket, with a
 * name between the second and the third slash. A socket in the project could lead anywhere, so only the places of the
 * system and of this account count. A socket that is not there yet counts by its place.
 */
export function isOnThisComputer(
  address: string,
  here: Computer = HERE,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
  files: SocketFiles = filesOf(here),
): boolean {
  if (ENGINE_PIPE.test(address)) return true;
  if (!address.startsWith('unix:///')) return false;
  const socket = address.slice('unix://'.length);
  if (socket.split('/').includes('..') || fromProject(socket, here, cwd, account)) return false;
  if (SYSTEM_SOCKETS.has(socket)) {
    const found = files.stat(socket);
    return found === null || (found.isSocket() && (found.uid === 0 || found.uid === files.uid));
  }
  const user = USER_SOCKET.exec(socket)?.[1];
  if (user !== undefined) {
    if (Number(user) !== files.uid) return false;
  }
  // Variables can name any folder as the home folder, so without the account there is no home folder to trust.
  else if (account === null || !isIn(account, socket, here)) return false;
  const found = files.lstat(socket);
  return found === null || (found.isSocket() && found.uid === files.uid);
}

/**
 * The variables for the one question about the Docker context, without those that would take the answer from the
 * project or from outside of the account. The home folder is then the one of the account. It is set and not left out, because on Windows Node would
 * add ours.
 */
export function contextVariables(
  env: Record<string, string>,
  here: Computer = HERE,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
): Record<string, string> {
  const result = { ...env };
  let replaced = false;
  for (const name of ['HOME', 'USERPROFILE', 'DOCKER_CONFIG'] as const) {
    const value = result[name];
    if (!value) continue;
    if (account ? isOwnPlace(value, cwd, account, here) : !fromProject(value, here, cwd, account)) continue;
    replaced = true;
    if (name !== 'DOCKER_CONFIG' && account) result[name] = account;
    else delete result[name];
  }
  // It names one of the contexts in those settings.
  const context = result.DOCKER_CONTEXT;
  if (context && (replaced || /[\\/]/.test(context))) delete result.DOCKER_CONTEXT;
  // Docker repeats this one as its answer. An address of another machine stays, so that it is refused and said.
  const host = result.DOCKER_HOST;
  if (host && /^(?:unix|npipe):/i.test(host) && !isOnThisComputer(host, here, cwd, account))
    delete result.DOCKER_HOST;
  return result;
}

/** What Docker reads to find its own settings. */
export const DOCKER_VARIABLES = [
  ...['HOME', 'USERPROFILE'],
  ...['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'],
] as const;

/** Podman keeps its images and connections below these folders. */
export const PODMAN_VARIABLES = [
  ...['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'],
  ...['XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'DBUS_SESSION_BUS_ADDRESS'],
] as const;
