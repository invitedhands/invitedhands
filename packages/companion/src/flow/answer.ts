import {
  type AnswerRequest,
  acceptanceCriteria,
  changesetStats,
  PRODUCT,
  type RepoRef,
  renderDiff,
  type Unfinished,
  type WentBack,
} from '@invitedhands/protocol';
import type { BoardClient } from '../client.ts';
import type { Context } from '../context.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import { IssueSchema } from '../github-issue.ts';
import { publicFile, readPublic, repoPath } from '../github-public.ts';
import {
  ANSWERS,
  type AnswerKind,
  answerCommand,
  answersFor,
  isAsked,
  isOver,
  putAside,
  testLink,
  wentBackIn,
  whatWentWrong,
} from '../maintainer/went-back.ts';
import { fullText, plural, safe } from '../terminal.ts';
import type { Field, Question, Typist } from './person.ts';

/**
 * Volunteers cannot go on with a change, so somebody of the project says how. The answer approves nothing: every new
 * version still needs all of its reviews. A test may be right, so it is always shown next to what the issue asks for.
 */

const { bin } = PRODUCT;

export interface Answered {
  exit: ExitCode;
  outcome: 'nothing' | 'declined' | 'to_do' | 'sent';
  /** Our own words, so a model may read it. */
  note: string;
}

export const NOT_THERE = 'No change for that issue went back, or it has ended.';
const LONGEST = 300;
const MOST_LINES = 25;

/** What the test says, from its name on. Null when it cannot be found, and then its name has to do. */
async function theTest(ctx: Context, repo: RepoRef, { name, path }: NonNullable<WentBack['test']>) {
  const file = path && (await publicFile(ctx.deps.fetch, repo, path).catch(() => null));
  const lines = file ? file.split('\n') : [];
  const at = lines.findIndex((line) => line.includes(name));
  return at < 0 ? null : lines.slice(at, at + MOST_LINES);
}

async function whatWasAsked(ctx: Context, repo: RepoRef, issue: number): Promise<string[]> {
  const path = `${repoPath(repo)}/issues/${issue}`;
  const found = await readPublic(ctx.deps.fetch, path, IssueSchema).catch(() => null);
  return acceptanceCriteria(found?.data.body ?? '');
}

const quoted = (lines: readonly string[]): string[] => lines.map((line) => fullText(line, '  | '));

const STATE = {
  open: 'Open',
  solved: 'Solved',
  not_solved: 'Still not solved',
  was_none: 'None, say all who looked later',
} as const;
type Point = Unfinished['points'][number];
const pointLines = (points: readonly (Omit<Point, 'safety'> & { safety?: boolean })[]): string[] =>
  points.flatMap(({ text, state, safety }) => [
    `  ${STATE[state]}${safety ? ', about safety. Only this project can read it' : ''}:`,
    ...quoted([text]),
  ]);

/** `whole`: what only the project can read. Null where a model could see it, and then the public list has to do. */
async function inFull(
  ctx: Context,
  repo: RepoRef,
  one: WentBack,
  whole: Unfinished | null,
): Promise<string[]> {
  const { chosen, test } = one;
  const [asked, says] = await Promise.all([
    whatWasAsked(ctx, repo, one.issue),
    test ? theTest(ctx, repo, test) : null,
  ]);
  const points = whole?.points ?? one.points;
  const command = answerCommand(`${repo.owner}/${repo.name}`, one.issue);
  return [
    ...(test
      ? [
          'The test may be right. Compare it with what the issue asks for.',
          `The test${test.path === null ? '' : `, ${testLink(repo, test.path)}`}`,
          ...quoted(says ?? [test.name]),
        ]
      : []),
    `What the issue asks for, https://github.com/${repo.owner}/${repo.name}/issues/${one.issue}`,
    ...(asked.length > 0 ? quoted(asked) : ['  It has no list under "Acceptance criteria".']),
    ...(chosen?.words
      ? ['Why the reviewers think so, in the words of one of them:', ...quoted([chosen.words])]
      : []),
    ...(points.length > 0 ? ['What the reviewers found:', ...pointLines(points)] : []),
    ...(whole || one.safety.open === 0
      ? []
      : [
          `Open objections about safety: ${one.safety.open}. To read them, type in your own terminal: ${command}`,
        ]),
    `To read the last version, type in your own terminal: ${command} --show`,
  ];
}

const versionLines = (change: Unfinished['change'], points: readonly Point[]): string[] => {
  if (change === null) return ['There is no new version yet.'];
  const { files, lines } = changesetStats(change);
  return [
    `${plural(files, 'file')}, ${plural(lines, 'line')}.`,
    fullText(renderDiff(change)),
    ...(points.length > 0 ? ['What the reviewers found:', ...pointLines(points)] : []),
  ];
};

/** The code of a change that is not finished. Only for a person of the project, at their own terminal. */
export async function showChange(ctx: Context, repo: RepoRef, issue: number): Promise<string[]> {
  const { versions, change, points, given_up: before } = await (await clientOf(ctx)).unfinished(repo, issue);
  return [
    `${repo.owner}/${repo.name} #${issue}, version ${versions}. It is not finished, and reviewers found something serious. Lines with | in front are by strangers.`,
    '',
    ...versionLines(change, points),
    ...(before
      ? ['', 'The last version before it started over:', ...versionLines(before.change, before.points)]
      : []),
  ];
}

const GOES_ON = 'Volunteers go on with it by themselves.';
const NOT_NOW = 'Not now, and I need not answer at all';
const REVIEWED = 'Whatever you choose, every new version is reviewed again.';

function whatNow(repo: RepoRef, one: WentBack, text: string[]): Question<AnswerKind | 'no'> {
  const wrong = whatWentWrong(one);
  const { owner, name } = repo;
  return {
    facts: [
      '',
      `${owner}/${name} #${one.issue}, version ${one.versions}`,
      ...(one.title ? [`  | ${safe(one.title, 200)}`] : []),
      ...wrong,
      '',
      ...text,
      '',
      `${isAsked(one) ? putAside(one) : GOES_ON} ${REVIEWED}`,
    ],
    // One paragraph of three rows at most: what was counted first, and the reason of the reviewers.
    brief: [[...new Set([wrong[0], wrong.at(-1)])].filter(Boolean).join(' ') || GOES_ON],
    more: text,
    ask: `What should happen with the change for #${one.issue}?`,
    choices: [
      ...answersFor(one).map((value) => ({ value, label: ANSWERS[value].label, hint: ANSWERS[value].hint })),
      { value: 'no', label: NOT_NOW },
    ],
  };
}

/** Volunteers believe it, so everybody can read later what was said, and by whom. */
export const PUBLIC = 'What you say will be in the pull request for good, with your GitHub name.';

const SAY_IT: Question<'yes' | 'no'> = {
  facts: ['', PUBLIC, 'You say: the tests and the checklist are right as they are.'],
  ask: 'Say that the test is right?',
  choices: [
    { value: 'yes', label: 'Yes, say it' },
    { value: 'no', label: 'No, send nothing' },
  ],
};

const SENTENCE: Field = {
  name: 'words',
  label: 'What is meant',
  hint: 'One sentence. Everybody can read it.',
  length: { min: 10, max: LONGEST },
  wrong: (typed) => {
    const { length } = typed.trim();
    return length < 10 || length > LONGEST ? `Write 10 to ${LONGEST} letters.` : null;
  },
};

/** What the person does somewhere else. Nothing is sent. */
function toDo(repo: RepoRef, { issue, test }: WentBack, answer: 'change_test' | 'split' | 'finish'): string {
  const project = `${repo.owner}/${repo.name}`;
  if (answer === 'change_test')
    return [
      `The test: change it at GitHub${test?.path ? `, ${testLink(repo, test.path)}` : ''}. When it is on your main branch, type "${answerCommand(project, issue)}" again and choose "${ANSWERS.go_on.label}".`,
      `The checklist: https://github.com/${project}/issues/${issue} An edit ends this work. Put the label on again, and volunteers begin from your own code.`,
    ].join(' ');
  if (answer === 'split')
    return `To split it: ${bin} split ${project} ${issue} Afterwards you can drop this change here.`;
  return `Your own AI writes the next version with: ${bin} work --role implementer --project ${project} --issue ${issue}`;
}

const SENT: Record<AnswerRequest['answer'], string> = {
  test_is_right: 'Sent. Whoever helps next reads that the test is right and fixes the change.',
  explain: 'Sent. Whoever helps next gets your sentence with the change.',
  go_on: 'Sent. Volunteers go on with the change.',
  start_over:
    'Sent. Volunteers begin again from the code of your project. You can still read the old version with --show.',
  drop: 'Sent. Nobody works on this any more. The issue stays open. To ask for help again, take your label off and put it on again.',
};

const clientOf = async (ctx: Context): Promise<BoardClient> => {
  const identity = await ctx.requireIdentity(ctx.requireConfig());
  return ctx.client(identity.board, identity);
};

/** `alone`: at the person's own terminal, where no model reads along. */
export async function answerChange(
  ctx: Context,
  { repository, issue, alone }: { repository: RepoRef; issue: number; alone: boolean },
  attend: () => Typist,
): Promise<Answered> {
  const client = await clientOf(ctx);
  const all = wentBackIn(await client.results(repository, null));
  const one = all.find((some) => some.issue === issue && !isOver(some));
  if (!one) return { exit: EXIT.ok, outcome: 'nothing', note: NOT_THERE };
  const person = attend();
  // Whoever may not decide hears it here, and not after they have chosen.
  const whole = alone ? await client.unfinished(repository, issue) : null;
  const text = await inFull(ctx, repository, one, whole);
  const answer = await person.choose(whatNow(repository, one, text));
  if (answer === null || answer === 'no')
    return {
      ...{ exit: EXIT.declined, outcome: 'declined' as const },
      note: `Nothing was sent. ${isAsked(one) ? putAside(one) : GOES_ON}`,
    };
  if (answer === 'change_test' || answer === 'split' || answer === 'finish')
    return { exit: EXIT.ok, outcome: 'to_do', note: toDo(repository, one, answer) };
  const nothing: Answered = { exit: EXIT.declined, outcome: 'declined', note: 'Nothing was sent.' };
  if (answer === 'test_is_right' && (await person.choose(SAY_IT)) !== 'yes') return nothing;
  let words: string | undefined;
  if (answer === 'explain') {
    const typed = await person.fill({ facts: [PUBLIC], fields: [SENTENCE] });
    if (!typed) return nothing;
    words = typed.words!.trim();
  }
  await client.answerChange(repository, {
    ...{ issue, version: one.versions, answer },
    ...(words === undefined ? {} : { words }),
  });
  return { exit: EXIT.ok, outcome: 'sent', note: SENT[answer] };
}
