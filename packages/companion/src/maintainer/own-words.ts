import { andList, changesetStats, PRODUCT, renderDiff } from '@invitedhands/protocol';
import { findingLine, POINT } from '../flow/result-words.ts';
import { ROWS, rowsOf } from '../mcp/rows.ts';
import {
  aboutTheList,
  aboutTheReadings,
  type HowOftenRead,
  type Labelled,
  type LookFirst,
  MAX_TRIES,
  type MainBranch,
  OWN_LIMITS,
  type OwnJob,
  type OwnResult,
  type OwnUpload,
  type Reading,
  whatUploadDoes,
} from '../own/index.ts';
import { fullText, plural, safe } from '../terminal.ts';
import { type OwnEntry, type OwnState, stateOf } from './own-store.ts';

/**
 * What a maintainer reads about the work of their own AI. Titles, texts, summaries, paths and findings come from GitHub
 * or from the AI, so each of them stands behind a line or has lost whatever could control a terminal.
 */

type Written = Extract<OwnResult, { outcome: 'written' }>;
type Checked = Extract<OwnResult, { outcome: 'checked' }>;
type Asks = Extract<OwnResult, { outcome: 'asks' }>;

export const nameOf = ({ request, title }: Pick<OwnJob, 'request' | 'title'>): string =>
  request.kind === 'issue'
    ? `issue ${request.number}`
    : request.kind === 'check'
      ? `pull request ${request.number}`
      : `"${safe(title, 60)}"`;
/** With the project, because a question can come in the middle of something else. */
const withProject = (job: OwnJob): string =>
  `${nameOf(job)} in ${job.repository.owner}/${job.repository.name}`;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const NOTES: Record<OwnJob['notes'][number], string> = {
  volunteers_may_do_it:
    'It also has the label for volunteers, so somebody else may be working on it at the same time.',
  somebody_is_assigned: 'Somebody is assigned to it.',
  comments_are_left_out: 'It has comments. Your AI does not get them.',
  is_a_draft: 'It is still a draft.',
};
const noteLines = ({ notes }: OwnJob): string[] => notes.map((note) => NOTES[note]);

/** Everything that the assistant gets of the request, word for word. */
const jobText = ({ request, title, text }: OwnJob): string[] =>
  request.kind === 'sentence' ? [fullText(text)] : [fullText(title), '  |', fullText(text)];

export const textsOf = (jobs: readonly OwnJob[]): string =>
  jobs.flatMap((job) => ['', `${capital(nameOf(job))}:`, ...jobText(job)]).join('\n');

// ---------------------------------------------------------------- before the start

/** The assistants that the person can choose from. Only one once they have chosen. */
export interface Helper {
  id: string;
  display_name: string;
  provider: string;
  /** What stops it, when it costs money and no part of a plan. */
  paid: string | null;
}
export interface Start {
  /** `owner/name` */
  project: string;
  jobs: readonly OwnJob[];
  helpers: readonly Helper[];
  /** The name of another assistant that reads the change. */
  reader: string | null;
  how_often_read: HowOftenRead;
  run_tests: boolean;
  /** Issues that have the label and are not among the jobs. */
  left_out: Labelled['left_out'];
  more: boolean;
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const writes = ({ request }: OwnJob): boolean => request.kind !== 'check';

/** How often one job starts an assistant: the change, its readings, and the same again after an objection. */
function runsOfOne(jobs: readonly OwnJob[], how_often_read: HowOftenRead): string {
  const [least, most] = { when_it_matters: [1, 2], always_twice: [2, 2], always_once: [1, 1] }[
    how_often_read
  ] as [number, number];
  const writing = jobs.some(writes);
  const from = jobs.every(writes) ? 1 + least : least;
  const to = writing ? MAX_TRIES * (1 + most) : most;
  return from === to
    ? `${NUMBERS[to]}${to === 1 ? ' time' : ' times'}`
    : `${NUMBERS[from]} to ${NUMBERS[to]} times`;
}

const EYES: Record<HowOftenRead, string> = {
  when_it_matters: 'reads it with fresh eyes, and a second time when more is at stake',
  always_twice: 'reads it twice with fresh eyes, the second time only for whether it is safe',
  always_once: 'reads it once with fresh eyes, because you chose one reading for every change',
};

const costs = (helpers: readonly Helper[]): string[] =>
  helpers.map(
    ({ display_name, provider, paid }) =>
      `  ${display_name} ${paid === null ? 'uses your own plan' : `costs money, with your API key (${paid})`}. Your provider (${provider}) receives the request and what it reads of the project.`,
  );

const listed = (jobs: readonly OwnJob[]): string[] =>
  jobs.flatMap((job) => [
    `  ${capital(nameOf(job))}${job.request.kind === 'sentence' ? '' : ':'}`,
    ...(job.request.kind === 'sentence' ? [] : [fullText(safe(job.title, 200), '    | ')]),
    ...noteLines(job).map((line) => `    ${line}`),
  ]);

/** One question before the start. It shows all jobs, who does them, how much that uses, and what does not happen. */
export function startLines({ project, jobs, helpers, reader, ...how }: Start): string[] {
  const [first] = jobs;
  const one = jobs.length === 1;
  const who = helpers.length === 1 ? helpers[0]!.display_name : 'Your AI';
  const reads = reader === null ? '' : ` ${reader} does the reading.`;
  return [
    '',
    ...(one
      ? [
          `For ${project}. This is what your AI gets to read${first!.request.kind === 'sentence' ? '' : ` about ${nameOf(first!)}`}:`,
          ...jobText(first!),
          ...noteLines(first!),
        ]
      : [`For ${project}, one after the other:`, ...listed(jobs)]),
    ...leftOut(how),
    ...(first!.copy_of === null
      ? []
      : [`This project is a copy of ${safe(first!.copy_of, 200)}. Everything stays in your copy.`]),
    '',
    jobs.some(writes)
      ? `  ${who} writes the change on this computer and then ${EYES[how.how_often_read]}. After a mistake it tries again, at most twice.${reads}`
      : `  ${who} ${EYES[how.how_often_read]}.${reads}`,
    `  So one job uses it ${runsOfOne(jobs, how.how_often_read)}, each time for ${plural(OWN_LIMITS.minutes, 'minute')} at most.`,
    ...costs(helpers),
    '  It cannot run a command, open other files of this computer or use the network.',
    ...(how.run_tests ? ['  The tests of your project run here, in a closed container.'] : []),
    jobs.some(writes)
      ? '  Nothing goes up before you have read the change and said yes once more.'
      : '  Nothing is written at GitHub.',
    '  Nobody else checks it, and our noticeboard is not asked.',
  ];
}

export const leftOut = ({ left_out, more }: Pick<Start, 'left_out' | 'more'>): string[] => [
  ...(left_out.length > 0
    ? [
        'These have the label too, and are left out:',
        ...left_out.map(
          ({ number, title, why }) =>
            `  Issue ${number}: ${safe(why.join('; '), 300)}\n    | ${safe(title, 100)}`,
        ),
      ]
    : []),
  ...(more ? ['There are more with this label than this program looks through at once.'] : []),
];

const inNumbers = (jobs: readonly OwnJob[]): string => {
  const numbers = jobs.map(({ request }) =>
    request.kind === 'sentence' ? 'a sentence' : String(request.number),
  );
  const most = 8;
  return numbers.length > most
    ? `${numbers.slice(0, most).join(', ')} and ${numbers.length - most} more`
    : andList(numbers);
};

/** The same in three rows of a form. */
export function startBriefly({ jobs, helpers, how_often_read }: Start): string[] {
  const [first] = jobs;
  const what =
    jobs.length > 1
      ? `${jobs.every(writes) ? 'Issues' : 'Numbers'} ${inNumbers(jobs)}, one after the other.`
      : `  | ${first!.request.kind === 'sentence' ? '' : `${capital(nameOf(first!))}: `}${safe(first!.title, 200)}`;
  const uses = helpers.every(({ paid }) => paid === null)
    ? 'uses your plan'
    : helpers.every(({ paid }) => paid !== null)
      ? 'costs money, with your API key'
      : 'uses your plan or costs money';
  return [
    jobs.length > 1 ? what : inARow(what),
    `${jobs.length > 1 ? 'Each one' : 'It'} ${uses}, ${runsOfOne(jobs, how_often_read)}. ${jobs.some(writes) ? 'Nothing goes up without another yes.' : 'Nothing is written at GitHub.'}`,
  ];
}
/** A row of a form. What a stranger wrote has a mark in front of it. */
const WORDS_IN_ROW = 72;
/** The part comes first, so that the question has room for a long name. */
export const askSentence = (project: string, part: number, of: number): string =>
  `${of > 1 ? `Part ${part} of ${of}. ` : ''}Should your AI do this in ${project}?`;

/** What an assistant handed in, whole. Each page has as many rows as the question above it leaves in a form. */
export function sentencePages(text: string, project: string): string[][] {
  const room = Math.max(1, ROWS - rowsOf(askSentence(project, 99, 99)).length);
  const rows = text.split('\n').flatMap((line) => rowsOf(safe(line, text.length), WORDS_IN_ROW));
  const pages: string[][] = [];
  for (let from = 0; from < rows.length; from += room)
    pages.push(rows.slice(from, from + room).map((row) => `  | ${row}`));
  return pages;
}
const inARow = (line: string): string =>
  line.length > WORDS_IN_ROW ? `${line.slice(0, WORDS_IN_ROW - 1)}…` : line;

// ---------------------------------------------------------------- where to look first

const fileOf = (path: string): string => safe(path.slice(path.lastIndexOf('/') + 1), 60);

function whyFirst({ path, is_off_limits, runs_in, installed_in }: LookFirst): string {
  const secret = runs_in.filter(({ reaches_secrets }) => reaches_secrets).map(({ workflow }) => workflow);
  const others = runs_in.filter(({ reaches_secrets }) => !reaches_secrets).map(({ workflow }) => workflow);
  const some = (files: string[]): string =>
    `${files.slice(0, 3).map(fileOf).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  const says = [
    ...(secret.length > 0 ? [`runs in ${some(secret)}, which can use secrets of your project`] : []),
    ...(others.length > 0 ? [`runs in ${some(others)}`] : []),
    ...(installed_in.length > 0
      ? [`names packages, and ${some(installed_in)} installs them next to secrets of your project`]
      : []),
    ...(is_off_limits
      ? ['can run something by itself, decide what gets installed, or give orders to AI programs']
      : []),
  ];
  return `  ${safe(path, 240)} ${says.join(', and ')}.`;
}

const lookFirst = (result: Written | Checked): string[] => [
  ...(result.look_first.length > 0 ? ['', 'Look here first:', ...result.look_first.map(whyFirst)] : ['']),
  ...aboutTheList({ complete: result.look_first_is_complete, tests_run_in: result.tests_run_in }),
  'All code of the project can run in its workflows after you merge it.',
];

// ---------------------------------------------------------------- what the readers said

const SAYS: Record<Reading['says'], string> = {
  no_objection: 'no objection',
  objects: 'it objects',
  unsure: 'it could not judge it, and that is no yes',
};

const readingLines = ({ asked, says, summary, findings, checklist, assistant }: Reading): string[] => [
  `  ${safe(assistant, 60)}, asked whether it is ${asked === 'safe' ? 'safe' : 'right and safe'}: ${SAYS[says]}`,
  fullText(summary, '    | '),
  ...findings.map(findingLine),
  ...checklist
    .filter(({ holds, note }) => holds !== 'yes' || note.trim() !== '')
    .map(({ statement, holds, note }) => `    "${safe(statement, 200)}" ${POINT[holds]}: ${safe(note, 300)}`),
];

const readings = (result: Written | Checked): string[] => [
  '',
  aboutTheReadings(result),
  ...result.readings.flatMap(readingLines),
];

const staysHere = ({ readings: all }: Written | Checked): string[] => {
  const found = all.flatMap(({ stays_here }) => stays_here);
  return found.length === 0
    ? []
    : [
        '',
        'Only you see this. It is about code that is in your project already, so please do not write it into a public issue before it is fixed:',
        ...found.map(findingLine),
      ];
};

// ---------------------------------------------------------------- results in full

/** In this order, because the first lines are the ones that somebody reads. */
export const changeLines = (entry: Pick<OwnEntry, 'job' | 'logs'>, result: Written): string[] => [
  '',
  `Your AI wrote a change for ${withProject(entry.job)}. Until you say yes, it is only on this computer.`,
  ...(result.accepted
    ? []
    : ['Careful: the AI that read it still does not agree. You find its reasons below the change.']),
  ...lookFirst(result),
  '',
  'The change:',
  fullText(renderDiff(result.changeset), '    '),
  '',
  'What your AI says about it:',
  fullText(result.summary),
  ...readings(result),
  result.tested
    ? '  The tests of your project ran here, and the change broke none of them.'
    : '  No tests ran on this computer. If your project tests pull requests, it does that after the upload.',
  ...staysHere(result),
  ...logLines(entry),
];

/** Three rows for a form. The rest stands in a file that opens for it. */
export function changeBriefly({ job }: Pick<OwnEntry, 'job'>, result: Written): string[] {
  const { files, lines } = changesetStats(result.changeset);
  const [first, ...others] = result.look_first;
  return [
    `Your AI wrote a change for ${job.request.kind === 'sentence' ? `your sentence in ${job.repository.owner}/${job.repository.name}` : withProject(job)}: ${plural(files, 'file')}, ${plural(lines, 'line')}.${result.accepted ? '' : ' The AI that read it still does not agree.'}`,
    first
      ? `Look first at ${fileOf(first.path)}${others.length > 0 ? ` and ${others.length} more` : ''}.`
      : 'So far it is only on this computer.',
  ];
}

/** What the assistant did, step by step. */
const logLines = ({ logs }: Pick<OwnEntry, 'logs'>): string[] =>
  logs.length === 0
    ? []
    : ['', 'What your AI did is written down on this computer:', ...logs.map((log) => `  ${log}`)];

export const checkedLines = (entry: Pick<OwnEntry, 'job' | 'logs'>, result: Checked): string[] => [
  fullText(entry.job.title),
  ...(result.accepted ? ['  That does not mean that it is free of mistakes.'] : []),
  ...result.readings.flatMap(readingLines),
  `  ${aboutTheReadings(result)}`,
  ...lookFirst(result),
  ...(result.not_looked_at.length > 0
    ? [
        '',
        'Your AI has not seen these files:',
        ...result.not_looked_at.map(({ path, why }) => `  ${safe(path, 240)}: ${safe(why, 300)}`),
      ]
    : []),
  ...staysHere(result),
  '',
  `This is about commit ${result.head_commit}. Whatever is added later was not read. Nothing was written at GitHub.`,
  ...logLines(entry),
];

export const fileLines = (job: OwnJob, file: Asks['files'][number], { progress }: Asks): string[] => {
  const files = progress.written?.changeset.files.filter(({ path }) => path === file.path) ?? [];
  const changeset = progress.written && { ...progress.written.changeset, files };
  return [
    '',
    `For ${withProject(job)}, your AI wants to change a file for which it needs your yes:`,
    whyFirst(file),
    '',
    ...(changeset ? [fullText(renderDiff(changeset), '    ')] : []),
  ];
};

export const fileBriefly = (job: OwnJob, file: Asks['files'][number]): string[] => [
  `For ${withProject(job)}, your AI wants to change a file for which it needs your yes:`,
  inARow(`  ${safe(file.path, 240)}`),
];

export const uploadLines = (upload: OwnUpload): string[] => [
  '',
  'If you say yes:',
  ...whatUploadDoes(upload).map((line) => `  ${line}`),
  `  The commit names you as ${safe(upload.author.name, 200)} <${safe(upload.author.email, 200)}>, and everybody can read that.`,
  '',
  'The text of the pull request:',
  fullText(upload.title),
  '  |',
  fullText(upload.body),
];

// ---------------------------------------------------------------- a project that somebody has rewritten

/** `other_project`: somebody has moved the known one away, and another one has its name now. */
export type Strange =
  | { kind: 'other_project' }
  /** `lost`: the main branch does not hold the commit any more that was its last one. */
  | { kind: 'rewritten'; before: MainBranch; lost: boolean };

const inShort = ({ branch, commit }: MainBranch): string => `${safe(branch, 60)}, ${commit.slice(0, 12)}`;

export const wasItYou = (project: string, strange: Strange, now: MainBranch): string[] => [
  '',
  `${project} was changed in an unusual way since this program last looked.`,
  ...(strange.kind === 'other_project'
    ? ['  Another project has this name now. The one from before was renamed, moved or deleted.']
    : rewritten(project, strange, now)),
  'That is fine when you did it yourself, for example with a force push. If not, somebody else may be using your account.',
];

const rewritten = (
  project: string,
  { before, lost }: Extract<Strange, { kind: 'rewritten' }>,
  now: MainBranch,
): string[] => [
  ...(before.branch === now.branch
    ? []
    : [`  The main branch was ${safe(before.branch, 250)}, and now it is ${safe(now.branch, 250)}.`]),
  ...(lost ? ['  The main branch does not hold the commit any more that was its last one then.'] : []),
  `  Before: ${before.commit}`,
  `  Now:    ${now.commit}`,
  `  What is different: https://github.com/${project}/compare/${before.commit}...${now.commit}`,
];

export const wasItYouBriefly = (project: string, strange: Strange, now: MainBranch): string[] =>
  strange.kind === 'other_project'
    ? [`Another project has the name ${inARow(project)} now.`]
    : [
        `The main branch of ${inARow(project)} was replaced or rewritten.`,
        inARow(`Before: ${inShort(strange.before)}`),
        inARow(`Now: ${inShort(now)}`),
      ];

/** What helps first when somebody else has the account. */
export const IF_NOT_YOU = [
  'Then somebody else may have your account. Take another device, and begin with your email account: whoever has that gets everything else back.',
  `Every step in the right order, with its address: ${PRODUCT.bin} emergency`,
  'What your AI has finished stays here until then.',
];

// ---------------------------------------------------------------- one line for each job

const STATE: Record<OwnState, string> = {
  goes_on: 'waits, and goes on where it stopped',
  asks: 'needs your answer about a file',
  changed: 'its text was changed after your yes',
  ready: 'a change is ready for you to read',
  read: 'your AI has read it',
  ended: 'ended without a result',
  uploaded: 'is at GitHub',
};

export function stateLine(entry: OwnEntry): string {
  const { result, uploaded } = entry;
  const state = stateOf(entry);
  const why = result && 'why' in result ? `: ${safe(result.why, 300)}` : '';
  const files = result?.outcome === 'asks' ? `, ${plural(result.files.length, 'file')}` : '';
  return `${capital(nameOf(entry.job))}: ${STATE[state]}${files}${uploaded ? `: ${uploaded.url}` : why}`;
}
