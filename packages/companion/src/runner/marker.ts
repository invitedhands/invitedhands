import { randomBytes } from 'node:crypto';
import { Abandoned } from './job.ts';

/** The random number of one run. Lines with it show an assistant where words of other people begin and where they end. */
export const newMarker = (): string => randomBytes(16).toString('hex');

/**
 * Words of others, before they go between such lines. The number is made after they were written, so nobody can know it.
 * If it stands in them all the same, somebody could end their part and speak as we do.
 */
export function unforged(text: string, marker: string): string {
  if (text.includes(marker))
    throw new Abandoned(
      'suspicious_project',
      'Somebody may have tried to trick your assistant with this job. Nothing was sent.',
    );
  return text;
}
