import {
  bySeverity,
  type Changeset,
  endsInReport,
  type Finding,
  isAboutSecurity,
  isSerious,
  type NextStep,
  namesOtherFile,
  shorten,
  type WorkType,
} from '@invitedhands/protocol';
import type { ReviewAnswer } from '../contracts.ts';
import type { Answers, EarlierState } from './checklist.ts';
import { finding, type Job } from './job.ts';
import { publicText } from './public-text.ts';

/**
 * What a reviewer wrote that only the maintainer may read, because it could name a flaw that everybody can use today.
 * The word of the reviewer decides who reads it. Whether it stops the change is another question, and there the word is
 * not enough.
 */

/** One finding of the reviewer, after it was read. */
export interface Remark {
  item: Finding;
  /** The reviewer says that the project had this flaw before the change. */
  said_old: boolean;
  /** Its place fits to that, so it does not stop the change. */
  old: boolean;
}

/** Whether this one is a reason against the change. */
export const isAgainst = ({ item, old }: Remark): boolean => isSerious(item) && !old;

/**
 * As many as there is room for. The least serious ones are left out first. Those that stop a change keep their order,
 * because the last ones were written after text of strangers, and "critical" is quickly said.
 */
export function mostSerious(findings: readonly Finding[], room: number): Finding[] {
  if (findings.length <= room) return [...findings];
  const others = findings.filter((finding) => !isSerious(finding)).toSorted(bySeverity);
  return [...findings.filter(isSerious), ...others].slice(0, room);
}

/**
 * Whether it is, or could be, about code that is part of the project already. The board decides the same, and there an
 * ordinary mistake outside may stay. Here it goes to the maintainer as well, because an assistant can choose the wrong
 * category.
 */
function isElsewhere({ path, category }: Finding, changed: readonly string[], type: WorkType): boolean {
  const outside = path === null || !changed.includes(path);
  // A plan is read as a whole, and it names files of the project to explain what it means.
  return outside && (type !== 'plan' || isAboutSecurity(category));
}

/**
 * What nobody but the maintainer may read. An objection to the work of a volunteer goes to its author only, who has to
 * learn from it what breaks in other files. Everything else is public, whatever it says.
 */
export function onlyForMaintainer(
  remarks: readonly Remark[],
  { type, changeset, objects }: { type: WorkType; changeset: Changeset; objects: boolean },
): Remark[] {
  const changed = changeset.files.map(({ path }) => path);
  const everybodyReads = !objects || endsInReport(type);
  return remarks.filter(
    ({ item, said_old }) => said_old || (everybodyReads && isElsewhere(item, changed, type)),
  );
}

/** The board refuses a private remark about a line that the change brings, so there the place moves into the words. */
export const remarkFor =
  ({ files }: Changeset) =>
  ({ item, old }: Remark): Finding => {
    const { path, line } = item;
    if (old || !files.some((file) => file.path === path)) return item;
    const place = `${path}${line === null ? '' : `:${line}`}`;
    return { ...item, path: null, line: null, summary: shorten(`${place}: ${item.summary}`, REMARK_CHARS) };
  };

/** As many as the board takes next to a review. */
const MOST_REMARKS = 20;
const REMARK_CHARS = 600;

/**
 * Stands where others can read it, instead of the words of a reviewer who also noted something for the maintainer.
 * Whoever found a hole has often described it a second time, and no program can tell.
 */
const OWN_WORDS = {
  pass: 'The reviewer has no objection to this change. What they wrote about it went only to the maintainer.',
  fail: 'The reviewer objects to this change. What they wrote about it went only to the maintainer.',
  inconclusive: 'What the reviewer wrote went only to the maintainer.',
  reason: 'What the reviewer wrote about it went only to the maintainer.',
  note: 'Checked. What the reviewer wrote about it went only to the maintainer.',
} as const;
export const summaryInstead = (verdict: ReviewAnswer['verdict']): string => OWN_WORDS[verdict];

type AllAnswers = Answers & { earlier: EarlierState; next_step: NextStep | null };

/** The author of a change needs the reason why a statement does not hold. In a public report nobody may read it. */
export function withoutNotes(answers: AllAnswers, type: WorkType): AllAnswers {
  const readByWriter = !endsInReport(type);
  const quiet = <T extends { note: string }>(entry: T, objects: boolean): T =>
    objects && readByWriter ? entry : { ...entry, note: OWN_WORDS.note };
  return {
    ...answers,
    given: new Map([...answers.given].map(([number, entry]) => [number, quiet(entry, entry.holds === 'no')])),
    complete: answers.complete?.map((entry) => quiet(entry, entry.holds === 'no')) ?? null,
    earlier: {
      ...answers.earlier,
      complete: answers.earlier.complete?.map((entry) => quiet(entry, entry.state === 'not_solved')) ?? null,
    },
    next_step: answers.next_step && { ...answers.next_step, reason: OWN_WORDS.reason },
  };
}

/** The remarks, and after them everything else that this reviewer wrote. */
export function withWords(
  remarks: readonly Finding[],
  summary: string,
  { given, earlier, next_step }: AllAnswers,
): Finding[] {
  const first = mostSerious(remarks, MOST_REMARKS - 1);
  const said = [
    ...(first.length < remarks.length
      ? ['Not every remark had room here. The serious ones came first.']
      : []),
    summary,
    ...[...given].map(([number, { note }]) => `Statement ${number}: ${note}`),
    ...[...earlier.given].map(([number, { note }]) => `Earlier problem ${number}: ${note}`),
    ...(next_step ? [`How to go on: ${next_step.reason}`] : []),
  ];
  return [...first, ...asRemarks(said, MOST_REMARKS - first.length)];
}

function asRemarks(said: readonly string[], room: number): Finding[] {
  const text = publicText(said.join('\n'), Number.MAX_SAFE_INTEGER);
  const pieces =
    text.match(new RegExp(`[^]{1,${REMARK_CHARS - 1}}(?:\\s|$)|[^]{1,${REMARK_CHARS}}`, 'gu')) ?? [];
  return pieces.slice(0, room).map((piece) => finding('info', 'other', piece));
}

/**
 * The words about an earlier problem that name a file outside the change. They could describe a hole that is open today,
 * so the board refuses an approval that has them. Only these move to the maintainer and the rest stays, because "and/or"
 * looks like a file as well.
 */
export function moveNotes(
  { complete, ...earlier }: EarlierState,
  { files }: Changeset,
): { earlier: EarlierState; moved: Finding[] } {
  const own = files.map(({ path }) => path);
  const said: string[] = [];
  const kept = complete?.map((entry, index) => {
    if (!namesOtherFile(entry.note, own)) return entry;
    said.push(`Earlier problem ${index + 1}: ${entry.note}`);
    return { ...entry, note: OWN_WORDS.note };
  });
  return { earlier: { ...earlier, complete: kept ?? null }, moved: asRemarks(said, MOST_REMARKS) };
}

export async function tellAside(job: Job, remarks: readonly Finding[]): Promise<void> {
  await job.log.section(
    'about code that is part of the project already, only for the maintainer',
    JSON.stringify(remarks, null, 2),
  );
  job.options.onProgress(
    `Your assistant noted something about code that is part of the project already. Others could use it as long as it is open, so the note ${job.terms.from_board ? 'goes only to the maintainer' : 'stays on this computer'}.`,
  );
}
