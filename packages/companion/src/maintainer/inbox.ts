import {
  type PrivateNotes as BoardNotes,
  isByBoard,
  isSaid,
  PRODUCT,
  type RepoRef,
  type ResultList,
  sentenceOf,
  type WentBack,
} from '@invitedhands/protocol';
import { type BoardClient, BoardError, type PrivateNote } from '../client.ts';
import type { Context } from '../context.ts';
import { privateReports } from '../draft/index.ts';
import { plural, safe } from '../terminal.ts';
import { notKnown } from './listing.ts';
import {
  aboutChecks,
  isDue,
  linkOf,
  type OpenChecks,
  openChecksOf,
  STARTED,
  waitsForNamed,
  whenYours,
} from './open-checks.ts';
import { noLook, type OwnLook, ownLook } from './own-look.ts';
import type { PullToCheck } from './pulls-to-check.ts';
import { inBox, isAsked, isOver, wentBackIn, wentBackText } from './went-back.ts';

/**
 * What waits for the maintainer of one project. It is a public list that anybody may read, so it needs no account and
 * changes nothing. The terminal, the page and the tool for an assistant show the same.
 */

type Result = ResultList['results'][number];
type Refused = ResultList['refused'][number];
type Finished = ResultList['previews'][number];

export const SAID_BY = {
  // Somebody of the project can be the reviewer, so this names no volunteer.
  volunteer: 'A reviewer or their AI wrote:',
  board: 'The board gives this reason:',
  here: 'Your own computer looked just now and gives this reason:',
} as const;

interface InboxItem {
  number: number;
  link: string;
  /** From GitHub, so a stranger may have written it. */
  title: string | null;
  /** What it is and how it ended, in our own words. */
  text: string;
  /** Only at the board that was asked. */
  evidence: string | null;
  /** What a volunteer wrote, or our sentence for what the board said. `SAID_BY` tells them apart. */
  reason: string | null;
  said_by: keyof typeof SAID_BY;
  /** What our checks only suspect. The sentences are ours, but names of files by strangers can stand in them. */
  notes: string[];
  /** More that a stranger may have written, with our heading. */
  box?: { heading: string; lines: string[] };
}

export interface Inbox {
  repository: string;
  board: string;
  /** The first thing to read, and often the only one. */
  summary: string;
  /** Said when the limit is reached, because then nothing new arrives. */
  limit: string | null;
  /** What holds for the whole project, such as a policy that is not at GitHub yet, or what nobody could look at. */
  about_project: string[];
  /** The board does not know the project and cannot find it by itself. Our sentence with the command, or null. */
  to_register: string | null;
  /** Large work with a serious objection to all its parts together. Said first, and never what it is. */
  goals: { goal: number; text: string }[];
  /** Finished in a project that wants only previews. Nothing of them was sent. */
  preview: InboxItem[];
  /** Asked for with a label, and nobody can take it before the maintainer does something. */
  needs_you: InboxItem[];
  /** The same, but it is looked at again without anybody doing something. */
  waiting: InboxItem[];
  /** Asked for, and nothing is in the way as far as everybody can see. */
  open: InboxItem[];
  /** Everything else has passed. Only somebody whom the maintainer named can do the rest. */
  final_check: InboxItem[];
  /** The same for this review, while volunteers may still do others. */
  security_review: InboxItem[];
  ready: InboxItem[];
  /** No volunteer checked these in time, so the people of the project may do it with their own AI. */
  yours: InboxItem[];
  /** Volunteers cannot go on with these without a word from the project. */
  asks_you: InboxItem[];
  /** Reviewers found something serious, and volunteers go on with it. */
  went_back: InboxItem[];
  /** Somebody has begun, and nothing is finished yet. */
  begun: InboxItem[];
  /** Somebody works on these, and somebody else has to go on. */
  people: InboxItem[];
  objections: InboxItem[];
  checking: InboxItem[];
  /** Somebody looked at an older commit. That is no objection. */
  outdated: InboxItem[];
  /** There are more than we asked for. */
  more: boolean;
  /** What the board has and does not list, in one sentence. */
  not_listed: string | null;
}

/** The headings of the lists, in the order in which they are useful. What waits for the maintainer comes first. */
export const GROUPS = [
  { name: 'preview', title: 'Finished, and only a preview, as you asked' },
  { name: 'ready', title: 'Ready for you' },
  { name: 'yours', title: 'Volunteers have not finished these. You can do it now' },
  { name: 'asks_you', title: 'Volunteers are stuck here. Please decide how it goes on' },
  { name: 'final_check', title: 'Waiting for the final check by somebody you named for it' },
  { name: 'security_review', title: 'Waiting for the security review by somebody you named for it' },
  {
    name: 'needs_you',
    title: 'Nobody can start on these before you do something',
  },
  { name: 'objections', title: 'Somebody objected. The report says why' },
  { name: 'checking', title: 'Being checked' },
  { name: 'went_back', title: 'Something serious was found, and volunteers go on with it' },
  { name: 'begun', title: 'Somebody is working on these' },
  { name: 'people', title: 'Changes that wait for somebody' },
  { name: 'open', title: 'Volunteers can start on these' },
  {
    name: 'waiting',
    title: 'These wait, and you have to do nothing',
  },
  { name: 'outdated', title: 'Checked before, and changed since' },
] as const;
type Group = (typeof GROUPS)[number]['name'];

const OPEN_NOTE = 'Did you change the text after you put the label on? Then take it off and put it on again.';
/**
 * Below that group. Everybody can see the text of an issue, and not whether somebody changed it. Of a pull request a
 * commit is checked, so its text does not matter.
 */
export const openNote = (open: readonly Pick<InboxItem, 'link'>[]): string | null =>
  open.some(({ link }) => link.includes('/issues/')) ? OPEN_NOTE : null;

/** The lists of what is finished. The whole report has one more command, or one more button. */
export const hasReport = (list: string): boolean => list === 'ready' || list === 'objections';
export const READ_REPORT = 'To read a whole report:';
export const reportCommand = (link: string): string => `${PRODUCT.bin} check ${link}`;

/** Said above the notes. They stopped nothing, so they must not read like an objection. */
export const LOOK = 'Worth a look:';

export const INBOX_NOTE =
  'Each result is about one commit. After another push it says nothing. Only you merge, on GitHub.';

/** One that nobody could check is not in the list. Without this a maintainer would wait for it. */
export const CHECK_ONE =
  'To compare a pull request with what was verified, or to learn why one that you asked about is not here:';

const MOST_PAGES = 10;

/** These tables also stand on the page of the board: `packages/web/words.js` is written from them. */
export const WHAT: Record<Result['kind'], string> = {
  contribution: 'a change by volunteers',
  check: 'a pull request that you asked to have checked',
};
export const ENDED: Record<Result['result'], string> = {
  verified: 'other people checked it, and it is ready',
  no_objection: 'nobody objected',
  objections: 'somebody objected',
  in_progress: 'being checked',
  outdated: 'there are newer commits, so the result says nothing about them',
};

export const ASKED: Record<Refused['kind'], string> = {
  issue: 'an issue that you want help with',
  pull_request: 'a pull request that you asked to have checked',
};

export const DONE: Record<Refused['kind'], string> = {
  issue: 'a finished change by volunteers',
  pull_request: 'a pull request that was checked',
};

/** The one thing in these lists that a person starts with this program and not at GitHub. */
export const NAMED_CHECK = 'If you are one of them, your AI can do it now. Type this in a terminal:';
/** The lists of what only people can do whom the policy names. */
export const NAMED_ROLES = { final_check: 'final', security_review: 'security' } as const;
export const isForNamed = (list: string): list is keyof typeof NAMED_ROLES =>
  Object.hasOwn(NAMED_ROLES, list);
export const namedCheck = (list: keyof typeof NAMED_ROLES, repository: string): string =>
  `${PRODUCT.bin} work --role ${NAMED_ROLES[list]} --project ${repository}`;

const isFinal = ({ reason }: Pick<Refused, 'reason'>): boolean => isSaid(reason, 'waits_for_final_check');
/** A change is there. All other reasons are about something that nobody can start on. */
export const UNDER_WAY = ['waits_for_known_reviewer', 'waits_long_for_tests'] as const;
const isUnderWay = ({ reason }: Pick<Refused, 'reason'>): boolean => isSaid(reason, ...UNDER_WAY);

function lasting(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 90) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  return hours < 36 ? plural(hours, 'hour') : plural(Math.round(hours / 24), 'day');
}
const fromNow = (at: number, now: number): string =>
  at - now <= 60_000 ? 'in a minute' : `in about ${lasting(at - now)}`;

/** Whoever has just repaired something has to see that the reason is older than that. */
function whenLooked({ again_at: again, looked_at: looked }: Refused, now: number): string {
  if (looked === null) return again === null ? '' : ` It is looked at again ${fromNow(again, now)}.`;
  return ` The board looked at it ${lasting(now - looked)} ago${again === null ? '' : `, and looks again ${fromNow(again, now)}`}.`;
}

/** What the board said about something that the maintainer asked for, in our own words. */
function howItStands(one: Refused, now: number): string {
  if (isFinal(one)) return `${DONE[one.kind]}, and everything else has passed`;
  if (isUnderWay(one)) return `${STARTED[one.kind]}, which waits for somebody`;
  return `${ASKED[one.kind]}, and nobody can start on it.${whenLooked(one, now)}`;
}

function refusedItem(repo: RepoRef, one: Refused, now: number): InboxItem {
  const { kind, number, title, reason } = one;
  return {
    number,
    title: title && (safe(title, 200) || null),
    link: linkOf(repo, { kind, number }),
    text: howItStands(one, now),
    // The heading says it already.
    reason: isFinal(one) ? null : sentenceOf(reason),
    ...{ evidence: null, said_by: 'board' as const, notes: [] },
  };
}

const numberOf = ({ number }: { number: number }): number => number;
const issueLink = ({ owner, name }: RepoRef, number: number): string =>
  `https://github.com/${owner}/${name}/issues/${number}`;

/** Whom the maintainer has to assign. The sentence of the board leaves the name out, because everybody can read it. */
function withPerson(item: InboxItem, { people }: OwnLook): InboxItem {
  const login = people.get(item.number);
  return login === undefined
    ? item
    : { ...item, text: `${ASKED.issue}, and ${safe(login, 40)} wants to do it` };
}

/** What this computer found by itself. `passes`: it can end without the maintainer. */
function seenHere(repo: RepoRef, look: OwnLook, passes: boolean): InboxItem[] {
  const items = (kind: Refused['kind'], refused: OwnLook['refused']): InboxItem[] =>
    refused
      .filter(({ refusal }) => refusal.passes === passes)
      .map(({ number, title, refusal }) => ({
        ...{ number, title: safe(title, 200) || null, link: linkOf(repo, { kind, number }) },
        ...{ text: `${ASKED[kind]}, and nobody can start on it`, evidence: null },
        ...{ reason: sentenceOf(refusal.reason), said_by: 'here' as const, notes: [] },
      }));
  return [
    ...items('issue', look.refused).map((item) => withPerson(item, look)),
    ...items('pull_request', look.pulls.refused),
  ];
}

/** The board has not heard of it, so nobody has begun. */
const pullItem = (repo: RepoRef, pull: PullToCheck, now: number): InboxItem => ({
  ...{ number: pull.number, title: safe(pull.title, 200) || null },
  link: linkOf(repo, { kind: 'pull_request', number: pull.number }),
  text: `${ASKED.pull_request}. No volunteer has begun. ${whenYours({ ...pull, missing: [] }, now)}`,
  ...{ evidence: null, reason: null, said_by: 'here' as const, notes: [] },
});

const checksItem = (repo: RepoRef, one: OpenChecks, now: number): InboxItem => ({
  number: one.number,
  title: one.title && (safe(one.title, 200) || null),
  link: linkOf(repo, one),
  text: aboutChecks(one, now),
  ...{ evidence: null, reason: null, said_by: 'board' as const, notes: [] },
});

const wentBackItem = (repo: RepoRef, one: WentBack): InboxItem => {
  const box = inBox(one);
  return {
    number: one.issue,
    title: one.title && (safe(one.title, 200) || null),
    link: issueLink(repo, one.issue),
    text: wentBackText(one),
    ...{ evidence: null, reason: isOver(one) ? sentenceOf({ says: 'put_aside' }) : null },
    ...{ said_by: 'board' as const, notes: [], ...(box ? { box } : {}) },
  };
};

const previewItem = (repo: RepoRef, { issue, title, notes }: Finished): InboxItem => ({
  number: issue,
  title: safe(title, 200) || null,
  link: `https://github.com/${repo.owner}/${repo.name}/issues/${issue}`,
  text: 'a finished change for this issue. Nothing was sent',
  ...{ evidence: null, reason: null, said_by: 'board' as const },
  notes: notes.map((note) => safe(note, 300)).filter(Boolean),
});

function notListed({ refused, previews }: ResultList['left_out']): string | null {
  const some = [
    ...(refused > 0 ? [`${refused} more that you asked for and nobody can start on`] : []),
    ...(previews > 0 ? [plural(previews, 'more finished preview')] : []),
  ];
  return some.length === 0
    ? null
    : `And ${some.join(', and ')}. They come up once some of these are settled.`;
}

/** Some of that code is merged already, so a list that everybody can read must not say more. */
const aboutGoal = ({ goal, part }: ResultList['about_goals'][number]) => ({
  goal,
  text: `There is a serious objection to all parts of #${goal} together, by whoever read #${part} for security. Some of that code may be merged already, so only you can read it.`,
});

/** A list is only data. A link in it that leads anywhere else is not shown. */
function evidenceLink(address: string | null, origin: string): string | null {
  if (address === null || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.origin === origin && !url.username && !url.password ? url.href : null;
}

interface Answers {
  results: Result[];
  /** Says everything that is not a result, and the later pages say the same. */
  first: ResultList | null;
  more: boolean;
  /** Our sentence for a project that is stopped. Then there is no list, but the private notes can still be read. */
  stopped: string | null;
}

async function askBoard(client: BoardClient, repo: RepoRef): Promise<Answers> {
  const said: Answers = { results: [], first: null, more: false, stopped: null };
  let next: string | null = null;
  for (let page = 0; page < MOST_PAGES && (page === 0 || next !== null); page++) {
    const answer: ResultList | null = await client.results(repo, next).catch((error: unknown) => {
      if (!(error instanceof BoardError)) throw error;
      if (error.says === 'project_paused') said.stopped = error.message;
      else if (error.status !== 404) throw error;
      return null;
    });
    if (!answer) break;
    said.first ??= answer;
    said.results.push(...answer.results);
    next = answer.next;
  }
  return { ...said, more: next !== null };
}

/** What the board knows about a project next to the results. */
const besides = (first: ResultList | null) => ({
  refused: first?.refused ?? [],
  previews: first?.previews ?? [],
  checks: first ? openChecksOf(first) : [],
  back: first ? wentBackIn(first) : [],
  under_way: first?.under_way ?? [],
});
type Besides = ReturnType<typeof besides>;

const resultItem = (repo: RepoRef, origin: string, one: Result): InboxItem => ({
  number: one.pull_request,
  title: one.title && (safe(one.title, 200) || null),
  // From the name that the person asked about, never from the answer.
  link: `https://github.com/${repo.owner}/${repo.name}/pull/${one.pull_request}`,
  text: `${WHAT[one.kind]}: ${ENDED[one.result]}`,
  evidence: evidenceLink(one.evidence_url, origin),
  reason: one.result === 'objections' && one.reason ? safe(one.reason, 300) || null : null,
  said_by: one.reason !== null && isByBoard(one.reason) ? 'board' : 'volunteer',
  // About commits that nobody can merge any more, they would only mislead.
  notes:
    one.result === 'outdated'
      ? []
      : [
          ...(one.tests_run === false ? ['No volunteer ran the tests.'] : []),
          ...one.notes.map((note) => safe(note, 300)).filter(Boolean),
        ],
});

/** An issue of which only the number is known, and the title when GitHub was asked. */
const wantedItem = (
  repo: RepoRef,
  { number, title }: { number: number; title: string },
  said_by: 'board' | 'here',
): InboxItem => ({
  ...{ number, title: safe(title, 200) || null, link: issueLink(repo, number) },
  ...{ text: 'an issue that you want help with', evidence: null, reason: null },
  ...{ said_by, notes: [] },
});

/** One line for each change: what the maintainer can do now, then that it went back, then that it waits. */
function changesThatWait(repo: RepoRef, { checks, back }: Besides, now: number) {
  const due = checks.filter((one) => isDue(one, now));
  const wentBack = (asks: boolean): InboxItem[] =>
    back
      .filter(
        (one) => !isOver(one) && isAsked(one) === asks && !due.some(({ number }) => number === one.issue),
      )
      .map((one) => wentBackItem(repo, one));
  const waitsOnly = checks.filter(
    (one) => !due.includes(one) && !back.some(({ issue }) => issue === one.number),
  );
  const items = (some: OpenChecks[]): InboxItem[] => some.map((one) => checksItem(repo, one, now));
  return {
    yours: items(due),
    asks_you: wentBack(true),
    went_back: wentBack(false),
    for_anybody: items(waitsOnly.filter((one) => !waitsForNamed(one))),
    security_review: items(waitsOnly.filter(waitsForNamed)),
    given_up: back.filter(isOver).map((one) => wentBackItem(repo, one)),
  };
}

interface Seen {
  answers: Answers;
  others: Besides;
  /** What the board says something about. Such an issue has a line already. */
  told: ReadonlySet<number>;
  look: OwnLook;
  origin: string;
  now: number;
}

function sorted(
  repo: RepoRef,
  { answers, others, told, look, origin, now }: Seen,
): Record<Group, InboxItem[]> {
  const { refused, previews, checks, back, under_way } = others;
  const waits = (kind: OpenChecks['kind'], number: number): boolean =>
    checks.some((one) => one.kind === kind && one.number === number) ||
    (kind === 'issue' && back.some(({ issue }) => issue === number));
  const results = (...wanted: Result['result'][]): InboxItem[] =>
    answers.results
      .filter(({ result }) => wanted.includes(result))
      // Said below, with what is missing.
      .filter((one) => one.result !== 'in_progress' || !waits('pull_request', one.pull_request))
      .map((one) => resultItem(repo, origin, one));
  const refusedOnes = (which: (item: Refused) => boolean): InboxItem[] =>
    refused.filter(which).map((item) => withPerson(refusedItem(repo, item, now), look));
  const cannotStart = (item: Refused): boolean => !isFinal(item) && !isUnderWay(item);
  const { for_anybody, given_up, yours, ...changes } = changesThatWait(repo, others, now);
  const pulls = (due: boolean): InboxItem[] =>
    look.pulls.open.filter((one) => isDue(one, now) === due).map((one) => pullItem(repo, one, now));
  return {
    ...changes,
    yours: [...yours, ...pulls(true)],
    preview: previews.map((item) => previewItem(repo, item)),
    ready: results('verified', 'no_objection'),
    begun: under_way
      .filter((number) => !told.has(number))
      .map((number) => wantedItem(repo, { number, title: look.titles.get(number) ?? '' }, 'board')),
    people: [...for_anybody, ...refusedOnes((item) => isUnderWay(item) && !waits(item.kind, item.number))],
    final_check: refusedOnes(isFinal),
    needs_you: [
      ...given_up,
      ...refusedOnes((item) => cannotStart(item) && item.again_at === null),
      ...seenHere(repo, look, false),
    ],
    waiting: [
      ...refusedOnes((item) => cannotStart(item) && item.again_at !== null),
      ...seenHere(repo, look, true),
    ],
    open: [...look.open.map((issue) => wantedItem(repo, issue, 'here')), ...pulls(false)],
    objections: results('objections'),
    checking: results('in_progress'),
    outdated: results('outdated'),
  };
}

const limitReached = ({ now, limit }: ResultList['open_pull_requests']): string | null =>
  limit > 0 && now >= limit
    ? `${now} of at most ${limit} pull requests by volunteers ${now === 1 ? 'is' : 'are'} open. Nothing new starts until you merge or close one.`
    : null;

/** `before`: what this computer saw a moment ago, when only the answer of the board can have changed. */
export async function readInbox(
  ctx: Context,
  repo: RepoRef,
  board: string,
  before: OwnLook | null = null,
): Promise<Inbox> {
  const client = ctx.client(board, null);
  const { origin } = client;
  const answers = await askBoard(client, repo);
  const { first, stopped } = answers;
  const others = besides(first);
  const { refused, previews, checks, back, under_way } = others;
  const told = new Set([
    ...[...refused, ...checks].map(numberOf),
    ...[...previews, ...back].map(({ issue }) => issue),
  ]);
  const wanted = refused.filter(({ reason }) => isSaid(reason, 'wanted_by_somebody')).map(numberOf);
  const numbers = new Set([...told, ...under_way]);
  const answered = new Map(answers.results.map((one) => [one.pull_request, one.decided_at]));
  const known = { numbers, wanted, answered };
  const look = stopped ? noLook() : (before ?? (await ownLook(ctx, repo, known)));
  const unknown = first || stopped ? null : await notKnown(ctx, repo, origin, look.findable);
  const lists = sorted(repo, { answers, others, told, look, origin, now: ctx.deps.now() });
  const repository = `${repo.owner}/${repo.name}`;
  return {
    repository,
    board: origin,
    summary: stopped ?? summary(repository, lists, look.whole),
    limit: first && limitReached(first.open_pull_requests),
    about_project: [...look.said, ...(unknown?.says ? [unknown.says] : [])],
    to_register: unknown?.to_register ?? null,
    goals: first?.about_goals.map(aboutGoal) ?? [],
    ...lists,
    more: answers.more,
    not_listed: first && notListed(first.left_out),
  };
}

/** For one and for several, in the order of the first sentence. `ready`: something to look at now. */
export const COUNTED: { name: Group; ready: boolean; one: string; many: string }[] = [
  { name: 'preview', ready: true, one: 'preview is finished', many: 'previews are finished' },
  { name: 'ready', ready: true, one: 'is ready for you', many: 'are ready for you' },
  {
    name: 'objections',
    ready: true,
    one: 'report with objections is there',
    many: 'reports with objections are there',
  },
  { name: 'yours', ready: true, one: 'can be finished by you now', many: 'can be finished by you now' },
  { name: 'asks_you', ready: true, one: 'asks you something', many: 'ask you something' },
  {
    name: 'final_check',
    ready: false,
    one: 'waits for the final check',
    many: 'wait for the final check',
  },
  {
    name: 'security_review',
    ready: false,
    one: 'waits for the security review',
    many: 'wait for the security review',
  },
  {
    name: 'needs_you',
    ready: false,
    one: 'needs something from you first',
    many: 'need something from you first',
  },
  { name: 'checking', ready: false, one: 'is being checked', many: 'are being checked' },
  { name: 'went_back', ready: false, one: 'is being fixed', many: 'are being fixed' },
  { name: 'begun', ready: false, one: 'is being worked on', many: 'are being worked on' },
  { name: 'people', ready: false, one: 'waits for somebody', many: 'wait for somebody' },
  { name: 'waiting', ready: false, one: 'waits for something else', many: 'wait for something else' },
  { name: 'open', ready: false, one: 'is open to volunteers', many: 'are open to volunteers' },
  {
    name: 'outdated',
    ready: false,
    one: 'changed since it was checked',
    many: 'changed since they were checked',
  },
];

const NOT_WHOLE = 'This computer could not see everything at GitHub, so more can wait for you.';
function summary(repository: string, lists: Record<Group, InboxItem[]>, whole: boolean): string {
  const count = (wanted: boolean): string[] =>
    COUNTED.filter(({ name, ready }) => ready === wanted && lists[name].length > 0).map(
      ({ name, one, many }) => `${lists[name].length} ${lists[name].length === 1 ? one : many}`,
    );
  const [ready, rest] = [count(true), count(false)];
  if (ready.length > 0) return `${[...ready, ...rest].join(', ')}.`;
  if (!whole)
    return `${NOT_WHOLE} ${rest.length > 0 ? `So far: ${rest.join(', ')}.` : `The board knows of nothing that waits for you in ${repository}.`}`;
  return rest.length > 0
    ? `Nothing is ready for you yet: ${rest.join(', ')}.`
    : `Nothing waits for you in ${repository}.`;
}

/** The key of this computer, if this board knows it. A key of one board is never shown to another. */
async function ownKey(ctx: Context, board: string) {
  const identity = await ctx.keys.load().catch(() => null);
  return identity?.enrolled && identity.board === board ? { ...identity, enrolled: identity.enrolled } : null;
}

/** Said wherever they are not shown, because nothing public says that there are some. */
export const PRIVATE_NOTES =
  'Whoever reviews for you can also leave you private notes, for example about a hole in code that is merged already.';

/** `none` also stands for an account without a say in the project. The board does not tell the two apart. */
export type PrivateNotes =
  | { state: 'not_connected' }
  | { state: 'none'; login: string }
  | { state: 'unknown'; why: string }
  /** `list`: about the people whom the policy names. */
  | { state: 'some'; fresh: PrivateNote[]; read: PrivateNote[]; more: number; list: string[] };

/** Names from the policy, which the maintainer wrote and everybody can read. */
function aboutPeople(repo: RepoRef, { people, names }: BoardNotes): string[] {
  const { listed = 0, joined = 0 } = people ?? {};
  return [
    ...(listed > 0
      ? [
          `On your list: ${plural(listed, 'person', 'people')}. In the last four weeks, ${joined === 0 ? 'none' : joined >= listed ? 'all' : joined} of them asked for work here.`,
        ]
      : []),
    ...(joined < listed
      ? [
          `Whoever is missing has to add your project on their own computer: ${PRODUCT.bin} projects add ${repo.owner}/${repo.name}`,
        ]
      : []),
    ...names
      .slice(0, 20)
      .map(({ login, account }) =>
        account === 'none'
          ? `Your policy names "${safe(login, 40)}", and nobody at GitHub has that name.`
          : `Your policy names "${safe(login, 40)}". Another account has that name now, so it does not count. If it is the right one, take the name out of the file, and put it back a day later.`,
      ),
  ];
}

/** Asking counts as reading, so only a place that shows them to a person may ask. */
export async function readPrivateNotes(ctx: Context, repo: RepoRef, board: string): Promise<PrivateNotes> {
  const own = await ownKey(ctx, board);
  if (!own) return { state: 'not_connected' };
  try {
    const answer = await ctx.client(board, own).privateNotes(repo);
    const { notes, more } = answer;
    return {
      state: 'some',
      fresh: notes.filter(({ read_at }) => read_at === null),
      read: notes.filter(({ read_at }) => read_at !== null),
      more,
      list: aboutPeople(repo, answer),
    };
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    // The rest of the list is still useful.
    return [401, 403, 404].includes(error.status)
      ? { state: 'none', login: own.enrolled.login }
      : { state: 'unknown', why: error.message };
  }
}

/** What to do with a hole that nobody else knows, in the words of the page at GitHub. */
export const keepPrivate = (repo: RepoRef): string[] => [
  'Only maintainers of this project get these notes. Please do not put them into a public issue or comment before it is fixed.',
  `To fix a hole in private, write a draft advisory at GitHub: ${privateReports(repo)}`,
];
