import type { FoundPage } from '@invitedhands/github';
import { randomIndex, shuffled } from './assignment.ts';

/**
 * Projects are found by their label at GitHub, so a maintainer needs no account here and never has to register. The
 * policy file is still the consent: a label in a project without it means nothing.
 */

export type Found = FoundPage['projects'][number];

/**
 * What is looked at next. Anybody can put the label into thousands of made-up projects, and they may not push the
 * others out. So nobody gets more places by having more projects, and every second place goes to the owner whose account
 * or organization has been there longest, because nobody can make old ones. The others go by chance, or somebody new
 * would never have a turn.
 */
export function chosen(found: readonly Found[], isForOldest: boolean): Found | undefined {
  const owners = new Map(shuffled(found).map((project) => [project.owner.toLowerCase(), project]));
  const waiting = [...owners.values()].sort((a, b) => a.owner_since - b.owner_since);
  return waiting[isForOldest || waiting.length === 0 ? 0 : randomIndex(waiting.length)];
}
