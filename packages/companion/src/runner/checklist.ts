import { type Finding, NOT_SOLVED_YET, PLATFORM_LIMITS, type Predicate } from '@invitedhands/protocol';
import type { ReviewAnswer } from '../contracts.ts';
import { finding, type Job } from './job.ts';
import { statementsFor } from './prompt-slots.ts';
import type { Reviewer } from './prompts.ts';
import { publicText } from './public-text.ts';

/** The statements that a review has to answer, and what a reviewer answered to them. */

type Checklist = NonNullable<Predicate['checklist']>;
type EarlierAnswers = NonNullable<Predicate['earlier']>;

export interface Answers {
  /** By the number of the statement. */
  given: ReadonlyMap<number, Checklist[number]>;
  missing: number[];
  objects: boolean;
  /** In the order of the statements, and only when all are there. Null also when there are none. */
  complete: Checklist | null;
}

export function sortAnswers(job: Job, role: Reviewer, list: ReviewAnswer['checklist']): Answers {
  const given = new Map<number, Checklist[number]>();
  const numbers = statementsFor(job.work.task, role).map(({ number }) => number);
  for (const number of numbers) {
    const [answer, another] = list.filter((entry) => entry.number === number);
    const note = publicText(answer?.note ?? '', 300);
    // Two answers to one statement, or one without a reason, are no answer.
    if (answer && !another && note !== '') given.set(number, { holds: answer.holds, note });
  }
  const missing = numbers.filter((number) => !given.has(number));
  return {
    given,
    missing,
    objects: [...given.values()].some(({ holds }) => holds === 'no'),
    complete: numbers.length > 0 && missing.length === 0 ? numbers.map((number) => given.get(number)!) : null,
  };
}

/** What became of the serious problems so far. */
export interface EarlierState {
  given: ReadonlyMap<number, EarlierAnswers[number]>;
  missing: number[];
  /** As findings, so that the author reads them and they count like every other objection. */
  unsolved: Finding[];
  /** In the order of the problems, and only when all are there. Null also when there are none. */
  complete: EarlierAnswers | null;
}

export function sortEarlier(problems: readonly Finding[], list: ReviewAnswer['earlier'] = []): EarlierState {
  const given = new Map<number, EarlierAnswers[number]>();
  const numbers = problems.map((_, index) => index + 1);
  for (const number of numbers) {
    const answers = list.filter((entry) => entry.number === number);
    // Of two different answers the worse one counts, and one that says nothing about the place is none.
    const answer = answers.find(({ state }) => state === 'not_solved') ?? answers[0];
    const note = publicText(answer?.note ?? '', 300);
    if (answer?.state === 'not_solved' || (answer && answers.length === 1 && note !== ''))
      given.set(number, { state: answer.state, note });
  }
  const missing = numbers.filter((number) => !given.has(number));
  return {
    ...{ given, missing },
    unsolved: problems.flatMap((problem, index) => {
      const answer = given.get(index + 1);
      if (answer?.state !== 'not_solved') return [];
      // The board says it already of a problem that was not solved the last time either.
      const before = problem.summary.replace(NOT_SOLVED_YET, '');
      return [{ ...problem, summary: publicText(`${NOT_SOLVED_YET}${answer.note} ${before}`, 600) }];
    }),
    complete: numbers.length > 0 && missing.length === 0 ? numbers.map((number) => given.get(number)!) : null,
  };
}

/** An incomplete list stays out of the statement, but an objection in it must not get lost. */
export function withObjections(findings: Finding[], { given }: Answers): Finding[] {
  const objections = [...given]
    .filter(([, { holds }]) => holds === 'no')
    .map(([number, { note }]) =>
      finding('high', 'other', `Statement ${number} of the checklist does not hold: ${note}`),
    );
  return [...objections, ...findings].slice(0, PLATFORM_LIMITS.maxFindings);
}
