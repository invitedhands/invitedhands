import type { SaidByProject } from './api/evidence.ts';
import type { Work } from './api/work.ts';
import { digestOf } from './canonical.ts';
import type { CountedAttestation } from './gate.ts';

/**
 * What somebody of the project said when volunteers could not go on. Everybody who works on the change after that gets
 * it, and is meant to believe it. So whoever has taken over an account there, or runs the board, could tell reviewers
 * that a flaw is meant to be there. Each statement holds fingerprints of what its reviewer was shown, and the evidence
 * holds the words. Then nobody can show other ones afterwards.
 */

type Told = Pick<Work, 'explained' | 'tests_are_right'>;

/** For the field `told` of a statement: a fingerprint of each thing that the job said in the name of the project. */
export const toldIn = ({ explained = [], tests_are_right }: Told): Promise<string[]> =>
  Promise.all(
    [
      ...explained.map((words) => ['explained', words]),
      ...(tests_are_right ? [['tests_are_right'], ...tests_are_right.map((test) => ['test', test])] : []),
    ].map(digestOf),
  );

/** Whether a statement tells of something that is not among these words. */
export async function wasToldMore(
  told: readonly string[] | undefined,
  said: readonly Pick<SaidByProject, 'words' | 'tests'>[],
): Promise<boolean> {
  if (!told || told.length === 0) return false;
  const right = said.filter(({ words }) => words === null);
  const known = await toldIn({
    explained: said.flatMap(({ words }) => words ?? []),
    ...(right.length > 0 ? { tests_are_right: right.flatMap(({ tests }) => tests) } : {}),
  });
  return told.some((one) => !known.includes(one));
}

/**
 * Whoever was already at work when the project said something cannot have read it. Such a review counts, and the
 * maintainer reads this sentence. Only the last thing is looked for, because whoever read that had the ones before it.
 * Null when every review names it, or when the project said nothing.
 */
export async function madeWithoutWords(
  opened: readonly Pick<CountedAttestation, 'assigned_role' | 'predicate'>[],
  said: readonly Pick<SaidByProject, 'words' | 'tests'>[] = [],
): Promise<string | null> {
  const last = said.at(-1);
  if (!last) return null;
  const shown = await toldIn(
    last.words === null ? { tests_are_right: last.tests } : { explained: [last.words] },
  );
  const reviews = opened.filter(
    ({ assigned_role: role, predicate }) =>
      role !== 'implementer' && role !== 'test_run' && predicate.verdict === 'pass',
  );
  const { length: without } = reviews.filter(({ predicate: { told = [] } }) =>
    shown.some((one) => !told.includes(one)),
  );
  if (without === 0) return null;
  const were = without === 1 ? 'was' : 'were';
  return `${without} of ${reviews.length} reviews ${were} made without the last thing that this project said, for example because the work had begun before.`;
}
