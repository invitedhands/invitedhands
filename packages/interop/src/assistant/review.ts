import { bySeverity, type Changeset, isSerious, PLATFORM_LIMITS, planOf } from '@invitedhands/protocol';
import { newPlaces, touches } from '../places.ts';
import { ANSWER_CHARS } from './blocks.ts';
import type { ReviewAnswer } from './forms.ts';
import { askedOnce, gap, type Point, wrong } from './points.ts';
import type { Shown } from './shown.ts';
import { linesOf, type Side, visible } from './view.ts';

/** Whether a review is complete, and whether it only talks about what is in the project. */

/** How much around a change belongs to it in a file that is too long to be read whole. */
const AROUND = 100;

export async function checkReview(
  answer: ReviewAnswer,
  job: {
    checklist: readonly number[];
    changeset: Changeset;
    remarks_kept_apart?: boolean;
    before: Side;
    after: Side;
    shown: Shown;
  },
): Promise<Point[]> {
  const points = [
    ...unanswered('checklist, statement', answer.checklist, job.checklist),
    ...checkVerdict(answer, job),
    ...(await checkPlaces(answer, job.before, job.after)),
  ];
  // Whoever found a reason against the change does not have to read the rest of it.
  if (answer.verdict === 'pass') points.push(...(await notSeen(job.changeset, job.after, job.shown)));
  return points;
}

type Files = Pick<Changeset, 'files'>;

/**
 * A flaw that the change neither brought nor made worse. It does not stop the change, and it is open today, so only the
 * maintainer may read it. The reviewer has to say so, and the place has to fit: without one, nobody can tell.
 */
export const wasThereBefore = (finding: ReviewAnswer['findings'][number], change: Files): boolean =>
  finding.already_there === true && finding.path !== null && !touches(change, finding);

export const seriousIn = ({ findings }: ReviewAnswer): number => findings.filter(isSerious).length;

export const namesReason = (
  { findings, checklist, earlier = [], issue_reproduced }: ReviewAnswer,
  change: Files,
): boolean =>
  issue_reproduced === 'no' ||
  findings.some((finding) => isSerious(finding) && !wasThereBefore(finding, change)) ||
  checklist.some(({ holds }) => holds === 'no') ||
  earlier.some(({ state }) => state === 'not_solved');

/** What the release gate counts as an objection, whatever the verdict says. */
export const objects = (answer: ReviewAnswer, change: Files): boolean =>
  answer.verdict === 'fail' || namesReason(answer, change);

/**
 * What the own review found, and what the second answer adds. That one comes after text of strangers, so however much
 * it brings, the own findings stay. Only when they take every place, the least of them makes room for a serious new one.
 */
export function together(
  first: ReviewAnswer['findings'],
  added: ReviewAnswer['findings'],
): ReviewAnswer['findings'] {
  const more = added.toSorted(bySeverity);
  const least = first.toSorted(bySeverity).at(-1);
  const gives = first.length >= PLATFORM_LIMITS.maxFindings && more.some(isSerious) && !isSerious(least!);
  const own = gives ? first.filter((finding) => finding !== least) : first;
  return [...own, ...more].slice(0, PLATFORM_LIMITS.maxFindings);
}

/** A "fail" that names nothing serious. It would send the change back for something small. */
export const isUnfounded = (answer: ReviewAnswer, change: Files): boolean =>
  answer.verdict === 'fail' && !namesReason(answer, change);

/** Only signs may stand around these words: "pass with reservations" and "pass/fail" are no `pass`. */
const NO_OBJECTION = String.raw`(?:pass|approved?|inconclusive|null)[^\p{L}\p{N}"\\\n]*`;
const OBJECTION = new RegExp(
  [
    String.raw`\bverdict\\*"[^\p{L}\p{N}]{0,8}(?!${NO_OBJECTION}(?:["\\]|$))[\p{L}\p{N}]`,
    String.raw`\b(?:issue_reproduced|holds|severity|state)\\*"[^\p{L}\p{N}]{0,8}(?:false|no\b|not_solved|high|critical)`,
  ].join('|'),
  'iu',
);

/** For an answer that is nothing but a text. In a summary, "my verdict: clean code" would be no verdict. */
const IN_A_TEXT = new RegExp(
  String.raw`\bverdict\s*[:=][^\p{L}\p{N}]{0,8}(?!${NO_OBJECTION}(?:\n|$))[\p{L}\p{N}]`,
  'iu',
);

/** The same for an answer whose form is wrong: any verdict but the two others, also when a list came as one text. */
export const seemsToObject = (answer: unknown): boolean =>
  OBJECTION.test(JSON.stringify(answer) ?? '') || (typeof answer === 'string' && IN_A_TEXT.test(answer));

/**
 * Everybody can read an approval. A remark about code that the change does not touch could show a hole that is open
 * today, and nobody can tell what a remark without a file is about.
 */
function checkVerdict(
  answer: ReviewAnswer,
  { changeset, remarks_kept_apart = false }: { changeset: Changeset; remarks_kept_apart?: boolean },
): Point[] {
  const unfounded = isUnfounded(answer, changeset);
  if (!unfounded && objects(answer, changeset)) return withoutPlace(answer, changeset);
  return [
    ...(unfounded ? [askedOnce('verdict', 'no_reason')] : []),
    ...(remarks_kept_apart ? [] : notInChange(answer, changeset)),
  ];
}

/** It is an objection all the same. What is wrong with a plan often has no place. */
const withoutPlace = ({ findings }: ReviewAnswer, changeset: Changeset): Point[] =>
  (planOf(changeset) ? [] : findings).flatMap((finding, index) =>
    isSerious(finding) && finding.path === null ? [askedOnce(`findings ${index + 1}, path`, 'no_place')] : [],
  );

function notInChange({ findings }: ReviewAnswer, changeset: Changeset): Point[] {
  const own = new Set<string | null>(changeset.files.map(({ path }) => path));
  return findings.flatMap((finding, index) =>
    own.has(finding.path) && !wasThereBefore(finding, changeset)
      ? []
      : [wrong(`findings ${index + 1}, path`, 'not_in_change')],
  );
}

/** What is missing in the answer to the question after a review. `added` has only what is new in it. */
export async function checkSecondLook(
  added: ReviewAnswer,
  job: {
    look: { earlier: readonly number[]; ask_next_step: boolean };
    /** Whether anything in the review or in this answer sends the change back. */
    objected: boolean;
    changeset: Changeset;
    remarks_kept_apart?: boolean;
    before: Side;
    after: Side;
  },
): Promise<Point[]> {
  const { look, objected } = job;
  const { step, why, reason = '' } = added.next_step ?? {};
  const says = reason.trim() !== '' && (step !== 'ask_project' || Boolean(why));
  return [
    ...unanswered('earlier, point', added.earlier ?? [], look.earlier),
    ...withoutPlace(added, job.changeset),
    ...(look.ask_next_step && objected && !says ? [askedOnce('next_step', 'no_next_step')] : []),
    ...(objected || job.remarks_kept_apart ? [] : notInChange(added, job.changeset)),
    ...(await checkPlaces(added, job.before, job.after)),
  ];
}

export const unanswered = (
  what: string,
  answers: readonly { number: number; note: string }[],
  numbers: readonly number[],
): Point[] =>
  numbers
    .filter((number) => {
      const given = answers.filter((entry) => entry.number === number);
      return given.length !== 1 || given[0]!.note.trim() === '';
    })
    .map((number) => gap(`${what} ${number}`, 'not_answered'));

async function checkPlaces({ findings }: ReviewAnswer, before: Side, after: Side): Promise<Point[]> {
  const points: Point[] = [];
  for (const [index, { path, line }] of findings.entries()) {
    if (path === null) continue;
    const place = `findings ${index + 1}`;
    const side = (await after.names()).known.has(path) ? after : before;
    if (!(await side.names()).known.has(path)) {
      points.push(wrong(`${place}, path`, 'no_such_file'));
      continue;
    }
    if (line === null) continue;
    const content = await side.content(path);
    if (content.kind === 'text' && line > Math.max(1, linesOf(content.text).length))
      points.push(gap(`${place}, line`, 'no_such_line'));
  }
  return points;
}

/** New and deleted files stand whole in the job. Of the others, the job shows only the lines that changed. */
async function notSeen(changeset: Changeset, after: Side, shown: Shown): Promise<Point[]> {
  const points: Point[] = [];
  for (const [index, file] of changeset.files.entries()) {
    if (file.op !== 'modify') continue;
    const content = await after.content(file.path);
    if (content.kind !== 'text') continue;
    const lines = linesOf(content.text);
    for (const [from, to] of whatMatters(lines, file.hunks)) {
      const line = shown.firstUnseen('after', file.path, from, to);
      if (line === null) continue;
      points.push(gap(`file ${index + 1} of the change`, 'file_not_seen', { line }));
      break;
    }
  }
  return points;
}

type Hunks = Changeset['files'][number]['hunks'];

function whatMatters(lines: readonly string[], hunks: Hunks): [number, number][] {
  if (lines.length === 0) return [];
  let size = 0;
  for (const [index, line] of lines.entries()) size += visible(line).length + String(index + 1).length + 2;
  if (size <= ANSWER_CHARS) return [[1, lines.length]];
  return newPlaces(hunks).map(([first, count]) => [
    Math.max(1, Math.min(first, lines.length) - AROUND),
    Math.min(lines.length, first + count - 1 + AROUND),
  ]);
}
