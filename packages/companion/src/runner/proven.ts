import { join } from 'node:path';
import { TEST_PROFILES, type TestProfile } from '@invitedhands/protocol';
import { z } from 'zod';
import { ensurePrivateDir, readPrivate, writePrivate } from '../state/files.ts';

/**
 * What the isolation on this computer was last proven for. Only for asking for work: without it, a person who keeps no
 * images would download them for every question, also when there is no job. A job itself always proves it again.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ProvenSchema = z.strictObject({
  /** The engine and our setup. Another one has to be proven again. */
  key: z.string(),
  profiles: z.array(z.enum(TEST_PROFILES)),
  until: z.int(),
});

const fileOf = (state_dir: string): string => join(state_dir, 'proven.json');

export function provenBefore(state_dir: string, key: string, now: number): TestProfile[] | null {
  try {
    const known = ProvenSchema.parse(JSON.parse(readPrivate(fileOf(state_dir)) ?? ''));
    return known.key === key && now < known.until ? known.profiles : null;
  } catch {
    return null;
  }
}

export function rememberProof(
  state_dir: string,
  key: string,
  profiles: readonly TestProfile[],
  now: number,
): void {
  ensurePrivateDir(state_dir);
  // What is missing today, such as a way to fetch packages, may work tomorrow.
  const until = now + (profiles.includes('custom') ? 30 : 1) * DAY_MS;
  writePrivate(fileOf(state_dir), JSON.stringify({ key, profiles, until }));
}
