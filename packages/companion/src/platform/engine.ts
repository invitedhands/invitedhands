import { existsSync, lstatSync } from 'node:fs';
import { accountHome, type Computer, HERE, homeOf, isIn, isInProject, isOwnPlace } from './computer.ts';

/** Whether a variable leads into the folder that this was started in, which can be the project of a stranger. */
const fromProject = (place: string, here: Computer, cwd: string, account: string | null): boolean =>
  isInProject(place, cwd, account ?? homeOf(here) ?? '', here);

/** Where Docker listens when it does not say so itself. */
export function usualAddress(
  here: Computer = HERE,
  exists: (file: string) => boolean = existsSync,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
): string {
  if (here.platform === 'win32') return 'npipe:////./pipe/docker_engine';
  // Docker Desktop on a Mac only makes the usual address when the person allows it.
  const set = homeOf(here);
  const home = account ?? (set && !fromProject(set, here, cwd, account) ? set : null);
  const own = here.platform === 'darwin' ? `${home ?? ''}/.docker/run/docker.sock` : null;
  return `unix://${own && exists(own) ? own : '/var/run/docker.sock'}`;
}

/** The names under which Docker and Podman listen on Windows. */
const ENGINE_PIPE = /^npipe:\/\/\/\/\.\/pipe\/(?:docker_engine|dockerDesktopLinuxEngine|podman-[\w.-]+)$/i;

/**
 * A pipe can also belong to another computer, which then has its name where the dot is, and so can a socket, with a
 * name between the second and the third slash. A socket in the project could lead anywhere, so only the places of the
 * system and of this account count.
 */
export function isOnThisComputer(
  address: string,
  here: Computer = HERE,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
): boolean {
  if (ENGINE_PIPE.test(address)) return true;
  if (!address.startsWith('unix:///')) return false;
  const socket = address.slice('unix://'.length);
  if (socket.split('/').includes('..') || fromProject(socket, here, cwd, account)) return false;
  if (/^\/(?:var\/)?run\//.test(socket)) return true;
  const home = account ?? homeOf(here);
  return home !== null && isIn(home, socket, here) && !isSomethingElse(socket, here);
}

/**
 * Whether something is there on this very system that is no socket itself, such as a link, which could lead anywhere.
 * Not asked in the folders of the system, where installations make links.
 */
function isSomethingElse(file: string, { platform }: Computer): boolean {
  if (platform === 'win32' || platform !== process.platform) return false;
  try {
    return !lstatSync(file).isSocket();
  } catch {
    return false;
  }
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
