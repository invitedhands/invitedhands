import { touches, wasThereBefore } from '@invitedhands/interop/assistant';
import {
  type Changeset,
  type Finding,
  type GateCheck,
  isAboutSecurity,
  isSerious,
  type NextStep,
  PLATFORM_LIMITS,
  type Predicate,
  staticChecks,
} from '@invitedhands/protocol';
import type { ReviewAnswer } from '../contracts.ts';
import { findSiteCode, type SiteCode } from '../sandbox/site-docs.ts';
import { asText, collectChangeset, type MemoryTree, type Tree } from '../workspace/index.ts';
import { answerOf, readGuidelines, runAgent } from './agent.ts';
import { ReviewAnswerSchema } from './answers.ts';
import {
  mostSerious,
  moveNotes,
  type Remark,
  remarkFor,
  summaryInstead,
  tellAside,
  withoutNotes,
  withWords,
} from './aside.ts';
import { sortAnswers, sortEarlier, withObjections } from './checklist.ts';
import { Abandoned, finding, type Job, predicateFor, withChange } from './job.ts';
import { newMarker } from './marker.ts';
import { mayChange } from './may-change.ts';
import { buildPlanReviewPrompt, lastPlan } from './plan-prompts.ts';
import { statementsFor } from './prompt-slots.ts';
import { buildSecondLook, type Earlier, type Reviewer, type Volunteer } from './prompts.ts';
import { publicText } from './public-text.ts';
import { decide } from './verdict.ts';
import { fits, gatherWhole, notRead, type Whole, whyIncomplete } from './whole.ts';

/** A review of a change or of a plan. */

export function failedChecks({ work: { task }, terms }: Job, changeset: Changeset): GateCheck[] {
  const allowed = changeset.files.every(({ path }) => mayChange(task.policy, path, terms.asks));
  return staticChecks(task.policy, task.type, changeset).filter(
    ({ id, status }) => status === 'fail' && !(id === 'paths_allowed' && allowed),
  );
}

const sentenceOf = ({ path, problem }: SiteCode): string => `${path} ${problem}`;

/** A task about documentation must not add text that the project's own tool runs as code. */
const forbidden = ({ work }: Job, code: readonly SiteCode[]): string[] =>
  work.task.type === 'documentation' ? code.map(sentenceOf) : [];

export const unsafeDocs = async (job: Job, changed: Tree, changeset: Changeset): Promise<string[]> =>
  forbidden(job, await findSiteCode(job.source.tree, changed, changeset));

/**
 * Places that a pattern found and that a reviewer has to judge. For the work of volunteers these are only
 * doubts, because anything certain has ended the review before.
 */
const hints = ({ work: { task } }: Job, changeset: Changeset, code: readonly SiteCode[]): string[] =>
  [
    ...staticChecks(task.policy, task.type, changeset)
      // This one says as well which files it could not read.
      .filter(({ id, status }) => status !== 'pass' || id === 'newly_does')
      .map(({ id, detail }) => `${id}: ${detail}`),
    ...code.map(sentenceOf),
  ].map((line) => publicText(line, 1500));

const MOST_NOTICED = 10;

/**
 * What only this computer can notice, because nobody else in the system has the files of the project. It goes into the
 * signed statement whatever the reviewer says about it. Otherwise a reviewer who overlooks it would be the only one who
 * saw it, and the board could leave it out without anybody noticing. The other hints can be worked out again from the
 * change itself.
 */
const noticedBy = (code: readonly SiteCode[]): Finding[] =>
  code.slice(0, MOST_NOTICED).map(({ path, problem }) => ({
    ...finding('low', 'scope', `This file ${problem}`),
    path,
  }));

/** Room for both. Of the reviewer's own findings the serious ones stay, because they are the reason for a verdict. */
const withNoticed = (findings: readonly Finding[], noticed: readonly Finding[]): Finding[] => [
  ...mostSerious(findings, PLATFORM_LIMITS.maxFindings - noticed.length),
  ...noticed,
];

export interface Reviewed {
  predicate: Predicate;
  /** What nobody else may read, see `aside.ts`. */
  for_maintainer: Finding[];
}

export const review = (job: Job, role: Reviewer): Promise<Reviewed> =>
  // A plan has no last look, and `checkWork` has refused such a job before.
  job.work.task.type === 'plan' && role !== 'final' ? reviewPlan(job, role) : reviewChange(job, role);

async function reviewChange(job: Job, role: Reviewer): Promise<Reviewed> {
  const { work } = job;
  const { changeset } = work.candidate!;
  const candidate = await withChange(job, changeset);
  if (typeof candidate === 'string') return rejected(job, [candidate]);
  const code = await findSiteCode(job.source.tree, candidate, changeset);
  if (work.task.type !== 'pull_request') {
    const problems = [...brokenRules(job, changeset), ...forbidden(job, code)];
    if (problems.length > 0) return rejected(job, problems);
  }

  const whole = role === 'security' && work.task.part?.last ? await gatherWhole(job, candidate) : null;
  const marker = newMarker();
  const prompt = job.terms.reader(role, work, await readGuidelines(job), {
    automatic: hints(job, changeset, code),
    files: job.source.files.keys(),
    ...{ whole, marker },
  });
  const earlier = role === 'final' ? null : await lastVersion(job, candidate);
  return askReviewer(job, role, {
    ...{ prompt, marker, whole, earlier },
    ...{ seen: candidate, noticed: noticedBy(code) },
  });
}

/**
 * What sent the last version back, and what its author did about it. Null for a first version. `now`: the project with
 * this change, or null for a plan, which changes nothing.
 */
async function lastVersion(job: Job, now: MemoryTree | null): Promise<Earlier | null> {
  const { earlier, task } = job.work;
  if (!earlier || (earlier.points.length === 0 && !earlier.ask_next_step)) return null;
  const { review: number, points: problems, proposed, ask_next_step } = earlier;
  const said = { number, problems, proposed, ask_next_step };
  if (now === null) return { ...said, since: null, last_plan: lastPlan(job.work) };
  const before = await withChange(job, earlier.changeset);
  const since = typeof before === 'string' ? null : await collectChangeset(before, now, task.baseline.commit);
  return { ...said, since: since?.kind === 'changed' ? since.changeset : null };
}

/** Nothing is applied: the plan is shown as text, next to the project as it is. */
async function reviewPlan(job: Job, role: Volunteer): Promise<Reviewed> {
  const { work, source } = job;
  const problems = brokenRules(job, work.candidate!.changeset);
  if (problems.length > 0) return rejected(job, problems);
  const marker = newMarker();
  const files = source.files.keys();
  const prompt = buildPlanReviewPrompt(role, work, await readGuidelines(job), { files, marker });
  return askReviewer(job, role, {
    prompt,
    marker,
    whole: null,
    earlier: await lastVersion(job, null),
    seen: source.tree,
    noticed: [],
  });
}

const brokenRules = (job: Job, changeset: Changeset): string[] =>
  failedChecks(job, changeset).map((check) => `${check.id}: ${check.detail}`);

/** These facts need no opinion, so nobody's allowance is spent on them. */
const rejected = (job: Job, problems: string[]): Reviewed =>
  only(
    predicateFor(job, null, {
      verdict: 'fail',
      issue_reproduced: 'not_attempted',
      findings: problems
        .slice(0, PLATFORM_LIMITS.maxFindings)
        .map((problem) => finding('critical', 'scope', problem)),
      test_run: null,
      summary: 'Rejected by automatic checks before a review was started.',
    }),
  );

const only = (predicate: Predicate): Reviewed => ({ predicate, for_maintainer: [] });

interface Asked {
  prompt: string;
  marker: string;
  /** What all parts changed, when they are reviewed together. */
  whole: Whole | null;
  earlier: Earlier | null;
  /** The project as it would be, for the places that the reviewer names. */
  seen: Tree;
  noticed: Finding[];
}

async function askReviewer(
  job: Job,
  role: Reviewer,
  { prompt, marker, whole, earlier: before, seen, noticed }: Asked,
): Promise<Reviewed> {
  const { task, candidate } = job.work;
  const { type } = task;
  const { changeset } = candidate!;
  const checklist = statementsFor(task, role).map(({ number }) => number);
  const { problems = [], ask_next_step = false, since = null } = before ?? {};
  const about = {
    ...{ kind: 'review' as const, changeset, checklist },
    ...(before && {
      second_look: {
        text: buildSecondLook(before, marker),
        ...{ earlier: problems.map((_, index) => index + 1), ask_next_step },
      },
    }),
    // Whoever looks for harm gets no second try, because the change could have been made to confuse them.
    may_change_its_mind: role === 'correctness',
  };
  const result = await runAgent(job, role, job.source.tree, { prompt, marker, about });
  const answer = answerOf(ReviewAnswerSchema, result);
  const earlier = sortEarlier(problems, answer.earlier);
  const remarks = [
    ...(await readRemarks(job, answer, { whole, seen })).filter((remark) => !isLate(remark, role, since)),
    // Last, because these can do without a place: the board keeps an earlier problem open by the answer to it.
    ...earlier.unsolved.map((item) => ({ item, said_old: false, old: false })),
  ];
  const next_step = ask_next_step ? nextStep(answer) : null;
  const answers = { ...sortAnswers(job, role, answer.checklist), earlier, next_step };
  const { missing } = answers;
  const open = { objects: answers.objects, missing: [...missing, ...earlier.missing] };
  const { verdict, objects, hidden } = decide(answer, remarks, open, { type, changeset });
  const unread = whole ? notRead(whole, result.whole_job_read === true) : [];
  const incomplete = whole && whyIncomplete(whole, unread);
  if (!objects && incomplete) throw incompleteWhole(incomplete);

  const aside = hidden.length > 0;
  const { moved, ...rest } = objects || aside ? { moved: [], earlier } : moveNotes(earlier, changeset);
  const for_maintainer = aside ? withWords(hidden.map(remarkFor(changeset)), answer.summary, answers) : moved;
  if (for_maintainer.length > 0) await tellAside(job, for_maintainer);
  const shown = aside ? withoutNotes(answers, type) : { ...answers, ...rest };
  const summary = aside
    ? summaryInstead(answer.verdict === 'pass' && verdict === 'inconclusive' ? 'pass' : verdict)
    : answer.summary;
  const findings = remarks.filter((remark) => !hidden.includes(remark)).map(({ item }) => item);
  const left_open = [
    ...new Set([
      ...earlier.missing.map((number) => `earlier, point ${number}`),
      // `ASKED_BACK` says why.
      ...(result.left_open ?? []).filter((place) => !(result.asked_back && place === 'verdict')),
    ]),
  ];
  const predicate = predicateFor(job, result, {
    verdict,
    // A reviewer cannot run code, so "yes" is not something it can know. "no" is an objection and is kept.
    issue_reproduced: answer.issue_reproduced === 'yes' ? 'not_attempted' : answer.issue_reproduced,
    findings: withNoticed(shown.complete ? findings : withObjections(findings, shown), noticed),
    test_run: null,
    ...(shown.complete ? { checklist: shown.complete } : {}),
    ...(shown.earlier.complete ? { earlier: shown.earlier.complete } : {}),
    ...(shown.next_step && verdict === 'fail' ? { next_step: shown.next_step } : {}),
    ...(whole && fits(unread) ? { unread } : {}),
    summary: `${result.asked_back ? ASKED_BACK : ''}${verdict === 'inconclusive' ? withGaps(summary, missing, left_open) : summary}`,
  });
  return { predicate, for_maintainer };
}

function nextStep({ next_step }: ReviewAnswer): NextStep | null {
  const reason = publicText(next_step?.reason ?? '', 300);
  if (!next_step || reason === '') return null;
  const { step, why = null } = next_step;
  return { step, why: step === 'ask_project' ? (why ?? 'other') : null, reason };
}

/**
 * Something small in lines that the last version had already. Whoever brings it up now is too late. Never something
 * about safety: it sends nothing back either, and somebody could have a first version refused only to get rid of it.
 */
const isLate = ({ item, said_old }: Remark, role: Reviewer, since: Changeset | null): boolean =>
  since !== null &&
  item.path !== null &&
  !(isSerious(item) || said_old || role === 'security' || isAboutSecurity(item.category)) &&
  !touches(since, item);

async function readRemarks(
  job: Job,
  { findings }: ReviewAnswer,
  { whole, seen }: { whole: Whole | null; seen: Tree },
): Promise<Remark[]> {
  const { changeset } = job.work.candidate!;
  // Names on the list of files are as good as those of the project. A finding can be about a file that is gone.
  const known = new Set([
    ...[...job.source.files.keys(), ...changeset.files.map(({ path }) => path)],
    ...(whole?.pages ?? []).map(({ path }) => path),
  ]);
  // For all parts together, what an earlier part brought is as new as the change itself.
  const parts = new Set([...(whole?.pages ?? []), ...(whole?.left_out ?? [])].map(({ path }) => path));
  const lines = await countLines([seen, job.source.tree], findings);
  return findings.map(({ already_there, ...found }): Remark => {
    const path = found.path !== null && known.has(found.path) ? found.path : null;
    const item: Finding = {
      ...found,
      path,
      line: path === null ? null : found.line,
      summary: publicText(found.summary, 600) || '(no description)',
    };
    const old =
      !(path && parts.has(path)) &&
      wasThereBefore({ ...item, already_there }, changeset) &&
      // A place that does not exist proves nothing. Then a serious flaw stops the change and does not get lost.
      (item.line === null || item.line <= (lines.get(path!) ?? 0));
    return { item, said_old: already_there === true, old };
  });
}

/** How many lines the files have that somebody found something in, in the first version that has the file. */
async function countLines(
  versions: readonly Tree[],
  findings: ReviewAnswer['findings'],
): Promise<Map<string, number>> {
  const counted = new Map<string, number>();
  for (const tree of versions) {
    const { files } = await tree.walk();
    for (const { path } of findings)
      if (path !== null && files.has(path) && !counted.has(path))
        counted.set(path, (asText(await tree.read(path)) ?? '').replace(/\n$/, '').split('\n').length);
  }
  return counted;
}

/** Everybody who reads the statement learns of the first answer. Its words can show an open flaw, so they stay here. */
const ASKED_BACK =
  'This review first said "fail" and named nothing serious, so our program asked it once more. ';

/** Says why a review that sounds like an approval is none. */
function withGaps(summary: string, missing: readonly number[], left_open: readonly string[]): string {
  if (missing.length > 0)
    return `Statement ${missing.join(', ')} of the checklist was not answered, so this is no approval. ${summary}`;
  if (left_open.length === 0) return summary;
  const rest = left_open.length - 3;
  const places = [...left_open.slice(0, 3), ...(rest > 0 ? [`${rest} more`] : [])];
  return `This review left something open (${places.join('; ')}), so it is no approval. ${summary}`;
}

const incompleteWhole = (why: string): Abandoned =>
  new Abandoned(
    'agent_failed',
    `This review covers all parts of the work together, and it would not count, because ${why}. So it was not sent.`,
  );
