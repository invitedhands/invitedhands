import { statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { Engine } from './engine.ts';

/** What an image may cost the volunteer. A stranger chooses the image, so these numbers are fixed here. */

const GB = 1000 ** 3;

export const IMAGE_LIMITS = {
  /** From here on the person is asked before the download. Compressed, as the registry counts. */
  ask_bytes: 2 * GB,
  /** Never downloaded above this, whatever the person says. */
  download_bytes: 6 * GB,
  /** The most that one image may take on the disk while it arrives. A small download can unpack to anything. */
  disk_bytes: 25 * GB,
  /** Always left free for everything else on this computer. */
  keep_free_bytes: 5 * GB,
  /** Many disks hold only so many files, however small they are. Images of whole toolkits have some hundred thousand. */
  disk_files: 1_000_000,
  keep_free_files: 100_000,
} as const;
export type ImageLimits = { [name in keyof typeof IMAGE_LIMITS]: number };

/** Some engines keep the download next to the unpacked files, which are usually two to three times as large. */
const ON_DISK = 4;

/** What an image of this size takes on the disk, roughly and rather too much than too little. */
export const diskNeed = (bytes: number): number => bytes * ON_DISK;

export const inGB = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;

/** What is left on one disk. */
export interface Free {
  bytes: number;
  /** Infinite where the disk has no fixed number of files, or does not say. */
  files: number;
}

/**
 * What is free in each place where the engine keeps images. An engine in a virtual machine has folders that do not exist
 * here, and its disk is a file of this person. An empty list means that nothing could be measured.
 */
export async function freeSpace(engine: Pick<Engine, 'storage'>): Promise<Free[]> {
  const measure = async (path: string): Promise<Free[]> => {
    const disk = await statfs(path).catch(() => null);
    if (!disk) return [];
    return [{ bytes: disk.bavail * disk.bsize, files: disk.files > 0 ? disk.ffree : Infinity }];
  };
  const own = (await Promise.all((engine.storage ?? []).map(measure))).flat();
  return own.length > 0 ? own : measure(homedir());
}
