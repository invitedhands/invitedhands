import {
  andList,
  bySeverity,
  type Evidence,
  type Finding,
  fromProject,
  isAboutSecurity,
  isSerious,
  newFailures,
  objection,
  type Predicate,
  type ReviewRole,
  statementsOf,
} from '@invitedhands/protocol';
import { type Confirmation, notVolunteers } from './confirm.ts';
import type { OpenedStatement } from './evidence.ts';

/**
 * What the reviewers of a pull request said, for a maintainer who has to decide about it and has never read our rules.
 * Everything comes from what they signed, and nothing from the summary of the board.
 */

export interface Remark {
  /** What it is, in our own words. */
  what: string;
  /** A reviewer named the place, and wrote the text. Show both so that nobody takes them for words of ours. */
  path: string | null;
  line: number | null;
  text: string;
}

export interface Said {
  /** One line. Null when nobody who signed is against it, whatever the board says. */
  summary: string | null;
  objections: Remark[];
  /** Smaller things that stop nothing. */
  remarks: Remark[];
  /** Which reviews there were, how the tests went, and what all of it is worth. */
  done: string[];
  /** No volunteer reviewed it, as the first line says. */
  only_project: boolean;
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count: number): string => NUMBERS[count] ?? String(count);
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** File and line together, or null when the reviewer named none. */
export const placeOf = ({ path, line }: Pick<Remark, 'path' | 'line'>): string | null =>
  path === null ? null : line === null ? path : `${path}, line ${line}`;

function kindOf({ category }: Finding): string {
  if (isAboutSecurity(category)) return 'security problem';
  return category === 'correctness' || category === 'edge_case' ? 'mistake' : 'problem';
}
const fromFinding = (what: string, { path, line, summary: text }: Finding): Remark => ({
  ...{ what, path, line, text },
});
const nowhere = (what: string, text: string): Remark => ({ what, path: null, line: null, text });

/** Everything that this person has against the change, and not only the first point as in `objection`. */
export function objectionsOf(predicate: Predicate, statements: readonly string[]): Remark[] {
  const reason = objection(predicate);
  if (reason === null) return [];
  const { findings, issue_reproduced, earlier, checklist, summary, test_run } = predicate;
  const failures = test_run ? newFailures(test_run) : [];
  const all = [
    ...findings
      .filter(isSerious)
      .toSorted(bySeverity)
      .map((one) =>
        fromFinding(`A ${one.severity === 'critical' ? 'very ' : ''}serious ${kindOf(one)}`, one),
      ),
    ...(checklist ?? []).flatMap(({ holds, note }, at) =>
      holds === 'no'
        ? [
            nowhere(
              `Point ${at + 1} of the project’s own list does not hold`,
              `${statements[at] ?? ''}\n${note}`,
            ),
          ]
        : [],
    ),
    ...(earlier ?? []).flatMap(({ state, note }) =>
      state === 'not_solved' ? [nowhere('A problem that an earlier review found is not solved', note)] : [],
    ),
    ...(issue_reproduced === 'no' ? [nowhere('The described problem could not be found', summary)] : []),
    ...(failures.length > 0 ? [nowhere('The tests fail with this change', failures.join('\n'))] : []),
  ];
  return all.length > 0 ? all : [nowhere('A review rejects the change', summary || reason)];
}

type Reviews = readonly OpenedStatement[];

/** Whether the project checked this itself, or named who does. Then it is no work of strangers. */
function whoChecked(task: Evidence['task'], reviews: Reviews): Pick<Confirmation, 'own' | 'chosen'> {
  const { own, chosen } = fromProject(task, reviews);
  return {
    own: {
      accounts: own.map(({ item }) => item.proof?.account ?? 0),
      all: own.length + chosen.length === reviews.length,
    },
    ...(chosen.length > 0 && { chosen: true as const }),
  };
}

/** Who is no volunteer, at the beginning of a sentence. Null when volunteers did all of it. */
export function whoElse(by: Pick<Confirmation, 'own' | 'chosen'>): string | null {
  const others = notVolunteers(by);
  return others && `${by.own.all ? 'Only' : 'Volunteers and'} ${others}`;
}

const LOOKED: [ReviewRole, string][] = [
  ['correctness', 'looked for mistakes'],
  ['security', 'looked for security problems'],
  ['final', 'had the last look'],
];
function whichReviews(reviews: Reviews): string {
  const parts = LOOKED.flatMap(([role, did]) => {
    const count = reviews.filter(({ assigned_role }) => assigned_role === role).length;
    return count === 0 ? [] : [{ count, did }];
  });
  return `${upper(andList(parts.map(({ count, did }, at) => `${inWords(count)} ${at > 0 ? '' : count === 1 ? 'review ' : 'reviews '}${did}`)))}.`;
}

const breaksTests = ({ predicate: { test_run } }: OpenedStatement): boolean =>
  test_run !== null && newFailures(test_run).length > 0;

function howTheTestsWent({ policy }: Evidence['task'], runs: Reviews, passed: boolean): string {
  if (runs.some(breaksTests)) return 'The tests fail with this change.';
  if (passed) return 'The tests passed.';
  if (runs.length > 0) return 'Whether the tests pass is not clear.';
  return policy.quality.require_independent_test_run
    ? 'Nobody ran the tests.'
    : 'The project runs its tests itself, so nobody ran them here.';
}

function whoIsAgainst(against: number, all: number): string {
  if (all === 1) return 'the review found a problem';
  if (against < all) return `${inWords(against)} of ${inWords(all)} reviews found a problem`;
  return `${all === 2 ? 'both' : `all ${inWords(all)}`} reviews found a problem`;
}

/** `tests_passed`: by our own rules, see `test_results` in the gate. */
export function whatTheySaid(
  { task, candidate_digest }: Evidence,
  opened: readonly OpenedStatement[],
  tests_passed: boolean,
): Said {
  const counted = opened.filter(({ by, candidate }) => !by.revoked && candidate === candidate_digest);
  const reviews = counted.filter(({ assigned_role: role }) => LOOKED.some(([one]) => one === role));
  const runs = counted.filter(({ assigned_role }) => assigned_role === 'test_run');
  const against = (some: Reviews): Remark[][] =>
    some
      .map(({ predicate, assigned_role }) =>
        objectionsOf(predicate, statementsOf(task, assigned_role as ReviewRole)),
      )
      .filter((all) => all.length > 0);
  const [by_reviews, by_tests] = [against(reviews), against(runs)];
  const said = [
    ...(by_reviews.length > 0 ? [whoIsAgainst(by_reviews.length, reviews.length)] : []),
    ...(runs.some(breaksTests)
      ? ['the tests fail with this change']
      : by_tests.length > 0
        ? ['whoever ran the tests found a problem']
        : []),
  ];
  const by = whoChecked(task, reviews);
  const who = whoElse(by);
  const people = counted.some(({ predicate }) => predicate.performed_by === 'person');
  return {
    summary:
      said.length === 0
        ? null
        : who === null
          ? `Objections. ${upper(andList(said))}.`
          : `Objections. ${who} reviewed exactly this commit: ${andList(said)}.`,
    objections: [...by_reviews, ...by_tests].flat(),
    remarks: counted.flatMap(({ predicate }) =>
      predicate.findings
        .filter((one) => !isSerious(one))
        .map((one) => fromFinding(`A smaller ${kindOf(one)}`, one)),
    ),
    done: [
      ...(reviews.length > 0 ? [whichReviews(reviews)] : []),
      howTheTestsWent(task, runs, tests_passed),
      `This is the opinion of ${people ? 'a few people and their AI' : 'AI'}. It blocks nothing, and the maintainers decide.`,
    ],
    only_project: who !== null && by.own.all,
  };
}
