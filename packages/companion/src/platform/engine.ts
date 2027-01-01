import { existsSync } from 'node:fs';
import { accountHome, type Computer, HERE, homeOf, isInProject } from './computer.ts';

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
  const home = set && !fromProject(set, here, cwd, account) ? set : account;
  const own = here.platform === 'darwin' ? `${home ?? ''}/.docker/run/docker.sock` : null;
  return `unix://${own && exists(own) ? own : '/var/run/docker.sock'}`;
}

/**
 * A pipe can also belong to another computer, which then has its name where the dot is, and so can a socket, with a
 * name between the second and the third slash. A socket in the project could lead anywhere.
 */
export function isOnThisComputer(
  address: string,
  here: Computer = HERE,
  cwd: string = process.cwd(),
  account: string | null = accountHome(),
): boolean {
  if (/^npipe:\/\/\/\/\.\/pipe\//.test(address)) return true;
  return address.startsWith('unix:///') && !fromProject(address.slice('unix://'.length), here, cwd, account);
}

/**
 * The variables for the one question about the Docker context, without those that would take the answer from the
 * project. The home folder is then the one of the account. It is set and not left out, because on Windows Node would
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
    if (!value || !fromProject(value, here, cwd, account)) continue;
    replaced = true;
    if (name !== 'DOCKER_CONFIG' && account) result[name] = account;
    else delete result[name];
  }
  // It names one of the contexts in those settings.
  const context = result.DOCKER_CONTEXT;
  if (context && (replaced || /[\\/]/.test(context))) delete result.DOCKER_CONTEXT;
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
