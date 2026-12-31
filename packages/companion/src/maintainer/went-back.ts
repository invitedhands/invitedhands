import {
  type Counted,
  PRODUCT,
  type RepoRef,
  type ResultList,
  type WentBack,
  type WhyAsked,
} from '@invitedhands/protocol';
import { dayInWords, safe } from '../terminal.ts';

/**
 * Changes in which reviewers found something serious. Volunteers go on with them, so a maintainer only reads how it
 * stands. When more fixes will not help, the project is asked, and then it first reads what went wrong.
 */

/** Our own sentences. What a stranger may have written stands in `test`, `points` and `chosen.words` only. */
export const COUNTED_TEXT = {
  same_test_failed: '{number} of {of} versions failed the same test.',
  same_point_again: 'The same serious point came back in {number} versions.',
  reviewers_disagree: 'What one reviewer asked for, another one objected to.',
  many_versions: 'Versions so far: {number}, and something serious was open in each of them.',
} as const satisfies Record<Counted['says'], string>;
export const REASON_TEXT: Record<WhyAsked, string> = {
  tests_do_not_fit: 'the tests or the checklist do not fit what was asked, or are too strict for it',
  unclear_issue: 'the issue can be read in several ways',
  too_large: 'it is too large for one change',
  reviewers_disagree: 'the reviewers do not agree with each other',
  something_else_first: 'something else in the project has to be changed first',
  other: 'more fixes will not help, for another reason',
};

export const wentBackIn = ({ went_back: all = [] }: ResultList): WentBack[] => all;

/** Whether volunteers wait for a word of this project. */
export const isAsked = ({ state }: WentBack): boolean => state === 'asks_project';
/** It has ended, because nobody answered. Everybody else can still say something about it. */
export const isOver = ({ state }: WentBack): boolean => state === 'put_aside';

export const STAGE: Record<WentBack['state'], string> = {
  writing: 'waits for somebody who fixes it',
  reviewing: 'is being checked again',
  asks_project: 'waits for a word from this project',
  put_aside: 'was put aside',
  newer: 'is at a step that this version of the program does not know yet',
};

/** How many serious points are solved and open. Those about safety are only counted, because everybody can read this. */
function aboutPoints({ points, safety }: WentBack): string {
  const real = points.filter(({ state }) => state !== 'was_none');
  const solved = real.filter(({ state }) => state === 'solved').length;
  return [
    ...(real.length > 0 ? [`Serious points: ${real.length}, solved: ${solved}.`] : []),
    ...(safety.open > 0
      ? [`Open objections about safety: ${safety.open}. Only this project can read them.`]
      : []),
    ...(safety.solved > 0 ? [`Solved ones about safety: ${safety.solved}.`] : []),
  ].join(' ');
}

const aChange = (one: WentBack): string =>
  `a change for this issue, now in version ${one.versions}, which ${STAGE[one.state]}`;

/** On the list, in one paragraph. What went wrong comes before everything else. */
export const wentBackText = (one: WentBack): string =>
  [
    `${aChange(one)}.`,
    ...(isAsked(one) || isOver(one) ? whatWentWrong(one) : [`This is review ${one.review}.`]),
    aboutPoints(one),
    ...(isAsked(one) ? [putAside(one)] : []),
  ]
    .filter(Boolean)
    .join(' ');

export const STILL_OPEN = 'Still open:';
export const THE_TEST = 'The test:';
/** What stands in a box, because a stranger may have written it. The reviews themselves come only when somebody wants them. */
export const inBox = (one: WentBack): { heading: string; lines: string[] } | null => {
  if (!isAsked(one) && !isOver(one))
    return openPoints(one).length > 0 ? { heading: STILL_OPEN, lines: openPoints(one) } : null;
  return one.test ? { heading: THE_TEST, lines: [safe(one.test.name, 200)] } : null;
};

/** First what was counted, because nobody can have made it up, and then what the reviewers chose. */
export function whatWentWrong({ counted, chosen }: WentBack): string[] {
  const facts = counted.slice(0, 2).map((one) => {
    const gaps: { number?: number; of?: number } = 'with' in one ? one.with : {};
    return COUNTED_TEXT[one.says].replace('{number}', String(gaps.number)).replace('{of}', String(gaps.of));
  });
  return [
    ...(facts.length > 0 ? [`Counted: ${facts.join(' ')}`] : []),
    ...(chosen ? [`${chosen.how_many} of ${chosen.of} reviewers say: ${REASON_TEXT[chosen.reason]}.`] : []),
  ];
}

/** Of strangers. The words of the reviewers first, because they say why. */
export const openPoints = ({ points }: WentBack): string[] =>
  points
    .filter(({ state }) => state === 'open' || state === 'not_solved')
    .map(({ text }) => safe(text, 300))
    .filter(Boolean);

// ---------------------------------------------------------------- what the project can do about it

/** Labels have one row of 45 letters. */
export const ANSWERS = {
  test_is_right: { label: 'The test is right, go on', hint: 'Volunteers fix the change, not the test.' },
  explain: { label: 'Say in one sentence what is meant', hint: 'Volunteers go on with that.' },
  split: { label: 'Split the issue into smaller ones', hint: 'Each gets a change of its own.' },
  start_over: { label: 'Start over', hint: 'Again from the code of your project.' },
  finish: { label: 'Let my own AI write the next version', hint: 'It is reviewed like every other one.' },
  change_test: {
    label: 'Change the test or the checklist at GitHub',
    hint: 'Only if it is wrong. It may well be right.',
  },
  go_on: { label: 'I changed something at GitHub, go on', hint: 'Once it is on your main branch.' },
  drop: { label: 'Drop it', hint: 'Nobody works on it. The issue stays open.' },
} as const;
export type AnswerKind = keyof typeof ANSWERS;

/** Strangers choose the reason. So no reason may put `change_test` first, or an AI could talk a test away. */
const FITS: Record<WhyAsked, Exclude<AnswerKind, 'change_test'>> = {
  tests_do_not_fit: 'test_is_right',
  unclear_issue: 'explain',
  too_large: 'split',
  reviewers_disagree: 'explain',
  something_else_first: 'go_on',
  other: 'explain',
};

/** The one that fits what went wrong stands first. None is chosen for anybody. */
export function answersFor(one: WentBack): AnswerKind[] {
  // Volunteers go on by themselves. Whoever steps in all the same needs less.
  if (!isAsked(one)) return ['explain', 'finish', 'start_over', 'drop'];
  const { chosen, counted, test } = one;
  const failed = counted.some(({ says }) => says === 'same_test_failed');
  const aboutTests = test !== null || failed || chosen?.reason === 'tests_do_not_fit';
  const first = chosen ? FITS[chosen.reason] : failed ? 'test_is_right' : 'explain';
  const all = Object.keys(ANSWERS) as AnswerKind[];
  return [
    first,
    ...all.filter(
      (kind) => kind !== first && (aboutTests || (kind !== 'test_is_right' && kind !== 'change_test')),
    ),
  ];
}

export const NO_ANSWER = 'You need not answer.';
export const putAside = ({ put_aside_at: at }: WentBack): string =>
  at === null
    ? NO_ANSWER
    : `${NO_ANSWER} On ${dayInWords(at)} it is put aside by itself, and nobody reminds you.`;

export const answerCommand = (repository: string, issue: number | string): string =>
  `${PRODUCT.bin} answer ${repository} ${issue}`;
export const STEP_IN = 'You need not do anything. To step in all the same, type this in a terminal:';
export const ANSWER =
  'To see everything and choose what happens, type this in a terminal, or ask your assistant for it:';

/** Built here, so that a path of a stranger leads nowhere else. */
export const testLink = ({ owner, name }: RepoRef, path: string): string =>
  `https://github.com/${owner}/${name}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`;
