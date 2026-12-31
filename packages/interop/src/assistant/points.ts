import type { z } from 'zod';
import { type Sentence, say } from './words.ts';

/** What is wrong with an answer: a place in our own words and one of our sentences, never the text itself. */
export interface Point {
  place: string;
  sentence: Sentence;
  numbers?: Record<string, number>;
  /**
   * True when something is only missing. The rest of the answer is then worth keeping. Everything else must not go out
   * or cannot be used.
   */
  gap: boolean;
  /** It is said only once. When it stays like that, the answer is taken all the same. */
  once?: true;
}

export const wrong = (place: string, sentence: Sentence): Point => ({ place, sentence, gap: false });
export const gap = (place: string, sentence: Sentence, numbers: Record<string, number> = {}): Point => ({
  place,
  sentence,
  numbers,
  gap: true,
});

export const askedOnce = (place: string, sentence: Sentence): Point => ({
  ...gap(place, sentence),
  once: true,
});

/** `['findings', 1, 'path']` becomes `findings 2, path`. Only names from our form and numbers can be in it. */
export function formPoints(
  error: z.ZodError,
  sentenceFor: (issue: z.core.$ZodIssue) => Sentence = () => 'form',
): Point[] {
  const points = error.issues.map((issue): [string, Sentence] => {
    const place = issue.path.reduce<string>((place, step) => {
      if (typeof step === 'number') return `${place} ${step + 1}`;
      return place === '' ? String(step) : `${place}, ${String(step)}`;
    }, '');
    return [place || 'answer', sentenceFor(issue)];
  });
  return [...new Map(points)].map(([place, sentence]) => wrong(place, sentence));
}

const MOST = 40;

export const describePoints = (points: readonly Point[]): string =>
  [
    say('missing'),
    ...points.slice(0, MOST).map(({ place, sentence, numbers }) => `- ${place}: ${say(sentence, numbers)}`),
    ...(points.length > MOST ? [say('more_missing', { more: points.length - MOST })] : []),
  ].join('\n');
