import { type NextLook, type Said, type SentenceCode, say } from './sentences.ts';

/**
 * Why nobody can take something, for three readers. The maintainer who asked for it learns what they can do about it. A
 * volunteer cannot do anything, so they only learn whether it is taken, waits or needs the maintainer. The evidence
 * keeps our own sentence, which can quote words of strangers and so goes to nobody else.
 */

export interface Reason {
  code: ReasonCode;
  /** For the evidence and for the maintainer's own program. Can contain words of strangers. */
  message: string;
}

export interface Refusal {
  reason: Said;
  /** Whether it can end without the maintainer. */
  passes: boolean;
}

/** They end with what it takes until a pull request is read again. */
const WITH_NEXT = [
  ...(['locked', 'history_too_long', 'label_excludes', 'label_by_program', 'label_by_other'] as const),
  ...(['other_reason', 'pull_request_too_large', 'pull_request_protected', 'pull_request_odd_file'] as const),
  ...(['pull_request_incomplete', 'pull_request_empty', 'pull_request_untestable'] as const),
  'pull_request_title',
] as const;
type WithNextCode = (typeof WITH_NEXT)[number];
type PlainCode = Exclude<
  SentenceCode,
  | WithNextCode
  | 'closed_what_they_opened'
  | 'account_too_young'
  | 'own_checks_later'
  | 'kept_out'
  | 'left_in_review'
  | 'too_many_computers'
  | 'pull_request_open'
  | 'not_the_pull_request'
>;

interface Readers {
  /** Null when there is nothing to tell them: it is finished, or nobody asks for it any more. */
  maintainer: WithNextCode | PlainCode | null;
  /** Whether it can end without the maintainer. */
  passes?: true;
  /** Left out when it is enough for them that the maintainer has something to do. */
  volunteer?: PlainCode;
}

const both = (code: PlainCode): Readers => ({ maintainer: code, volunteer: code });
const linesFor = <Code extends string>(lines: Record<Code, Readers>): Record<Code, Readers> => lines;

/** Every reason has a line here. One without does not compile, wherever it is given. */
const LINES = linesFor({
  closed: { maintainer: null, volunteer: 'issue_unknown' },
  gone: { maintainer: null, volunteer: 'issue_unknown' },
  not_asked_for: { maintainer: null },

  // Somebody is on it, or it comes later.
  assigned: { maintainer: 'assigned', passes: true, volunteer: 'issue_taken' },
  wanted_by_somebody: { maintainer: 'wanted_by_somebody', volunteer: 'issue_taken' },
  other_pull_request: { maintainer: 'other_pull_request', passes: true, volunteer: 'issue_taken' },
  maybe_taken: { maintainer: 'maybe_taken', passes: true, volunteer: 'issue_taken' },
  blocked: { maintainer: 'blocked', passes: true, volunteer: 'issue_waits' },
  comes_last: { maintainer: 'comes_last', passes: true, volunteer: 'issue_waits' },
  just_changed: { maintainer: 'just_changed', passes: true, volunteer: 'issue_waits' },
  not_shown: { maintainer: 'github_did_not_show_it', passes: true, volunteer: 'github_unreadable' },
  tried: { maintainer: 'tried', volunteer: 'issue_used_up' },

  // The issue or the description of the pull request.
  locked: { maintainer: 'locked' },
  split_already: { maintainer: 'split_already' },
  split_into_parts: { maintainer: 'split_into_parts' },
  history_too_long: { maintainer: 'history_too_long' },
  text_too_long: { maintainer: 'text_too_long' },
  text_too_long_shown: { maintainer: 'text_too_long_shown' },
  text_unreadable: { maintainer: 'text_unreadable' },
  text_hides_characters: { maintainer: 'text_hides_characters' },
  text_about_security: { maintainer: 'text_about_security' },
  text_unusable: { maintainer: 'text_unusable' },
  too_many_criteria: { maintainer: 'too_many_criteria' },
  no_criteria: { maintainer: 'no_criteria' },
  kind_unclear: { maintainer: 'kind_unclear' },
  kind_not_accepted: { maintainer: 'kind_not_accepted' },

  // The label.
  label_excludes: { maintainer: 'label_excludes' },
  label_by_program: { maintainer: 'label_by_program' },
  label_by_other: { maintainer: 'label_by_other' },
  label_from_template: { maintainer: 'label_from_template' },
  edited_after_label: { maintainer: 'edited_after_label' },
  edited_by_author: { maintainer: 'edited_by_author' },
  changed_after_label: { maintainer: 'changed_after_label' },

  // The change in a pull request.
  pull_request_too_large: { maintainer: 'pull_request_too_large' },
  pull_request_protected: { maintainer: 'pull_request_protected' },
  pull_request_odd_file: { maintainer: 'pull_request_odd_file' },
  pull_request_incomplete: { maintainer: 'pull_request_incomplete' },
  pull_request_empty: { maintainer: 'pull_request_empty' },
  pull_request_untestable: { maintainer: 'pull_request_untestable' },
  pull_request_title: { maintainer: 'pull_request_title' },

  // The project. Everybody can see these.
  project_not_public: both('project_not_public'),
  project_moved: both('project_moved'),
  project_closed: both('project_closed'),
  policy_missing: both('policy_missing'),
  policy_has_mistakes: both('policy_has_mistakes'),
  policy_off: both('policy_off'),
  policy_forbids: both('policy_forbids'),
  policy_for_another: both('policy_for_another'),
  rules_for_people: both('rules_for_people'),
  too_many_confirmations: both('too_many_confirmations'),
  not_invited: both('not_invited'),

  // Whoever asks.
  not_on_their_list: both('not_on_their_list'),
  other_assistant: both('other_assistant'),
  enough_from_you: both('enough_from_you'),
  wants_a_plan: both('wants_a_plan'),
  person_has_to_sign: both('person_has_to_sign'),
});

export type ReasonCode = keyof typeof LINES;
export const REASON_CODES = Object.keys(LINES) as ReasonCode[];

/** While a new version of the board starts, one half of it can know a reason that the other does not. */
const readersOf = ({ code }: Reason): Readers => LINES[code] ?? { maintainer: 'other_reason' };

/** For the evidence. */
export const sentencesOf = (reasons: readonly Reason[]): string[] => reasons.map(({ message }) => message);

const NEEDS_NEXT: ReadonlySet<string> = new Set(WITH_NEXT);
const inWords = (code: WithNextCode | PlainCode, next: NextLook): Said =>
  NEEDS_NEXT.has(code) ? say(code as WithNextCode, { next }) : say(code as PlainCode);

/** The first thing that the maintainer can change, or else what has to pass. Null when there is nothing to tell. */
export function refusalOf(reasons: readonly Reason[], next: NextLook = 'nothing'): Refusal | null {
  const all = reasons.map(readersOf);
  if (all.some(({ maintainer }) => maintainer === null)) return null;
  const first = all.find(({ passes }) => !passes) ?? all[0];
  return first?.maintainer
    ? { reason: inWords(first.maintainer, next), passes: first.passes === true }
    : null;
}

/** The same for somebody who wanted to work on it and can change nothing about it. */
export function forVolunteers(reasons: readonly Reason[]): Said {
  const known = reasons.flatMap((reason) => readersOf(reason).volunteer ?? []);
  // Whatever else holds, there is nothing left to do.
  return say(known.find((code) => code === 'issue_unknown') ?? known[0] ?? 'issue_not_ready');
}
