import { existsSync } from 'node:fs';
import { type Computer, HERE, homeOf } from './computer.ts';

/** Where Docker listens when it does not say so itself. */
export function usualAddress(here: Computer = HERE, exists: (file: string) => boolean = existsSync): string {
  if (here.platform === 'win32') return 'npipe:////./pipe/docker_engine';
  // Docker Desktop on a Mac only makes the usual address when the person allows it.
  const own = here.platform === 'darwin' ? `${homeOf(here) ?? ''}/.docker/run/docker.sock` : null;
  return `unix://${own && exists(own) ? own : '/var/run/docker.sock'}`;
}

/** A pipe can also belong to another computer, which then has its name where the dot is. */
export const isOnThisComputer = (address: string): boolean =>
  /^(?:unix:\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(address);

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
