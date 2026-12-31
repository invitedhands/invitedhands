import { agentsContributing } from './adapters/agents-contributing.ts';
import { aiPolicy } from './adapters/ai-policy.ts';
import { antipode } from './adapters/antipode.ts';
import { barnraise } from './adapters/barnraise.ts';
import { bernstein } from './adapters/bernstein.ts';
import { vouch } from './adapters/vouch.ts';
import type { SourceAdapter, TextFiles } from './contract.ts';

export const ADAPTERS: readonly SourceAdapter[] = [
  agentsContributing,
  aiPolicy,
  vouch,
  antipode,
  bernstein,
  barnraise,
];

/** Pass these as `text_files` in the one repository query the board already makes. */
export const repositoryFiles = (): string[] => [
  ...new Set(ADAPTERS.flatMap(({ repo_files: files }) => files)),
];

export const markerPresent = (adapter: SourceAdapter, files: TextFiles): boolean =>
  adapter.repo_files.some((path) => (files[path] ?? null) !== null);
