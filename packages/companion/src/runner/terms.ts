import type { Work } from '@invitedhands/protocol';
import type { Asks } from '../contracts.ts';
import type { InMemory } from '../workspace/index.ts';
import { buildFinalPrompt } from './final-prompts.ts';
import type { Guideline } from './prompt-slots.ts';
import {
  buildAuthorPrompt,
  buildReviewPrompt,
  type Facts,
  type Reviewer,
  type ReviewFacts,
} from './prompts.ts';

/**
 * What differs between a job from the board and one that a maintainer gives to their own AI. These terms are handed to
 * the runner by the part of the program that made the job. They are no field in the job, so nobody who sends one can
 * choose them. Only `own/` has others than `BOARD`, and a test looks that it stays so.
 */
export interface Terms {
  /** Then only the published setup counts, and only the settings that the project publishes. */
  from_board: boolean;
  author(work: Work, guidelines: Guideline[], facts: Facts): string;
  reader(role: Reviewer, work: Work, guidelines: Guideline[], facts: ReviewFacts): string;
  /** The project at the commit of the job, for several runs one after the other. Null: every job gets it itself. */
  project: InMemory | null;
  asks: Asks | null;
}

export const BOARD: Terms = {
  from_board: true,
  author: buildAuthorPrompt,
  reader: (role, work, guidelines, facts) =>
    role === 'final'
      ? buildFinalPrompt(work, guidelines, facts)
      : buildReviewPrompt(role, work, guidelines, facts),
  project: null,
  asks: null,
};
