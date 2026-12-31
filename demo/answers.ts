import type { SimulatedScript } from '../packages/companion/src/adapters/index.ts';
import type { AgentJob } from '../packages/companion/src/contracts.ts';
import type { Files } from './github.ts';
import { LINE_WITH_MISTAKE } from './waiting-pull.ts';

/** What the pretend agents answer. No model is called. */

export const SOURCE = 'src/slugify.js';
const TEST = 'test/slugify.test.js';

export interface Fix {
  replace: string;
  by: string;
  test: string;
  examples: string[];
}

/** Without containers nothing runs. A comment then tells the pretend test run what the new test depends on. */
export function apply(fix: Fix, files: Files, containers: boolean): Files {
  const test = [
    `test('${fix.test}', () => {`,
    ...(containers ? [] : [`  // simulate: needs ${SOURCE} "${fix.by}"`]),
    ...fix.examples.map((title) => `  assert.equal(slugify('${title}'), 'hello');`),
    '});',
  ];
  return {
    [SOURCE]: files[SOURCE]!.replace(fix.replace, () => fix.by),
    [TEST]: `${files[TEST]}\n${test.join('\n')}\n`,
  };
}

export const TOO_NARROW: Fix = {
  replace: '.toLowerCase()',
  by: ".toLowerCase().replace(/^\\.+/, '')",
  test: 'leading dots are dropped',
  examples: ['...Hello'],
};
export const COMPLETE: Fix = {
  replace: '/-$/',
  by: '/^-|-$/g',
  test: 'leading punctuation is dropped',
  examples: ['...Hello', '(Hello)'],
};

export const noObjection = (summary: string): SimulatedScript => ({ review: { verdict: 'pass', summary } });

// ---------------------------------------------------------------- the practice world

const README = 'README.md';
const EMPTY_TITLE = '\nAn empty title gives an empty text.\n';
/** Wrong, so that a reviewer has something to find. */
const NULL_TITLE = '\nAn empty title gives `null`.\n';
const FORM_OF_A_DAY = '\nWrite a day as `2027-04-01`. Anything else is refused with a `RangeError`.\n';

/** By words of their titles, because a job for an assistant names no number. */
const TASKS: { title: RegExp; edits: (files: Files, again: boolean) => Files; summary: string }[] = [
  {
    title: /leaves a leading dash/,
    edits: (files) => apply(COMPLETE, files, false),
    summary: 'A dash is now removed at the beginning too, not only at the end.',
  },
  {
    title: /what an empty title gives/,
    edits: (files, again) => ({ [README]: files[README] + (again ? EMPTY_TITLE : NULL_TITLE) }),
    summary: 'The README says now what an empty title gives.',
  },
  {
    title: /how to write a day/,
    edits: (files) => ({ [README]: files[README] + FORM_OF_A_DAY }),
    summary: 'The README says now how a day has to be written, and what happens otherwise.',
  },
];
const OBJECTION = 'The README says `null`, but the function gives an empty text.';
const EVERYBODY = ['correctness', 'security'];
/** What is wrong, by the line of the change that shows it, and who finds it. */
const MISTAKES = [
  { seen: NULL_TITLE.trim(), by: EVERYBODY, path: README, line: 5, summary: OBJECTION },
  {
    ...{ seen: LINE_WITH_MISTAKE, by: ['correctness'], path: 'src/harvest.js', line: 5 },
    summary:
      'JavaScript reads `2027-4-1` as a day in the time zone of the computer. East of London, for example in Berlin, the harvest is then one day early. The new test passes only where the clock shows London time, as on the computers of GitHub.',
  },
];

/** What every pretend assistant of the practice world does. The files are the ones of the project in this job. */
export function answer(job: AgentJob, files: (title: RegExp) => Files): SimulatedScript {
  if (job.role === 'implementer') {
    const task = TASKS.find(({ title }) => title.test(job.prompt));
    if (!task)
      return { implementation: { give_up_reason: 'This pretend assistant knows only the examples.' } };
    const edits = task.edits(files(task.title), job.prompt.includes(OBJECTION));
    return { edits, implementation: { summary: task.summary } };
  }
  const mistake = MISTAKES.find(({ seen, by }) => job.prompt.includes(seen) && by.includes(job.role));
  if (!mistake) return noObjection('The change does what it says, and nothing else.');
  const { path, line, summary } = mistake;
  const finding = { severity: 'high', category: 'correctness', path, line, summary } as const;
  return { review: { verdict: 'fail', summary, findings: [finding] } };
}
