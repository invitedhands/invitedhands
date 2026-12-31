import { PRODUCT, repoKey, type TaskState, type TaskStatus } from '@invitedhands/protocol';
import { openedForOthers, stateForAssistant } from '../background/state.ts';
import { BoardError } from '../client.ts';
import { commitmentProgress } from '../conditions.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { messageOf } from '../errors.ts';
import { takenNames } from '../names.ts';
import { aboutThisVersion } from '../program/here.ts';
import { aboutRecord } from '../record/lines.ts';
import { followRecord } from '../record/look.ts';
import { type HistoryEntry, linkOf, pullRequestLink, subjectOf } from '../state/history.ts';
import { localTime, plural, safe } from '../terminal.ts';
import { quietLine, warningsForModel } from '../watch/lines.ts';
import { alarmText } from './alarm.ts';
import { findOpened } from './hand-over.ts';
import { outcomeText, STATE_TEXT, waitsFor } from './outcomes.ts';
import { lookAfterObjections, passedOver } from './passed-over.ts';
import { limitedBy, needsAssistant, partsText, roleText, setupGap, whomText, workerName } from './setup.ts';
import { waitingChanges } from './waiting.ts';

/**
 * What came of the help, for `status` and for somebody who asks their assistant. A model reads the second one, so it
 * holds only our own words, numbers, links that we build, and names that passed the check for names.
 */

const DAY = 24 * 60 * 60 * 1000;
const MOST_CHANGES = 5;
const WEEK = 7;
const KEEP_OUTCOMES_DAYS = 90;
const { bin } = PRODUCT;

/** Sent in the last month, oldest first. */
function recentlySent(ctx: Context): HistoryEntry[] {
  const since = ctx.deps.now() - 30 * DAY;
  return ctx.history.read().entries.filter((entry) => entry.outcome === 'uploaded' && entry.at > since);
}

/** Each once, also for somebody who reviewed it and ran its tests. */
export function checkedPullRequests(ctx: Context): HistoryEntry[] {
  const checked = recentlySent(ctx).filter((entry) => entry.checked_commit !== undefined);
  return [...new Map(checked.map((entry) => [subjectOf(entry), entry])).values()].slice(-5);
}

/** The board deletes such work after a week, and this computer remembers it for longer. */
const GONE = 'It ended without a pull request, and the board does not have it any more.';

export interface ChangeNow {
  entry: HistoryEntry;
  /** Text when the board was not asked or did not answer. */
  status: TaskStatus | string;
}

/** What the board says about the newest of them, each change once. */
async function askAbout(ctx: Context, sent: HistoryEntry[], offline: boolean): Promise<ChangeNow[]> {
  const unique = [...new Map(sent.map((entry) => [entry.task_id, entry])).values()].slice(-MOST_CHANGES);
  const identity = await ctx.keys.load();
  const results: ChangeNow[] = [];
  for (const entry of unique) {
    if (offline || !identity?.enrolled) results.push({ entry, status: 'not asked' });
    else {
      try {
        const client = ctx.client(identity.board, identity);
        // Somebody who opened it at GitHub does not have to say so here.
        if (entry.role === 'implementer') await findOpened(ctx, client, identity.enrolled.login, entry);
        results.push({ entry, status: await client.task(entry.task_id) });
      } catch (error) {
        const is_gone = error instanceof BoardError && error.says === 'no_such_task';
        results.push({ entry, status: is_gone ? GONE : messageOf(error) });
      }
    }
  }
  keepOutcomes(ctx, results);
  return results;
}

/** For the line that the plugin shows once a month. It may ask nobody, so it reads what was heard here. */
function keepOutcomes(ctx: Context, results: ChangeNow[]): void {
  const now = ctx.deps.now();
  const { became } = ctx.notices.load();
  const known = new Map(Object.entries(became).filter(([, { at }]) => now - at < KEEP_OUTCOMES_DAYS * DAY));
  const news = results.flatMap(({ entry, status }) =>
    typeof status !== 'string' && isOver(status.state) && known.get(entry.task_id)?.state !== status.state
      ? [[entry.task_id, { state: status.state, at: now }] as const]
      : [],
  );
  if (news.length === 0) return;
  ctx.notices.update((notices) => {
    notices.became = Object.fromEntries([...known, ...news]);
  });
}

/** For the timer, once a week. The board has to live on little. */
export async function followOutcomes(ctx: Context): Promise<void> {
  const now = ctx.deps.now();
  const { became_asked_at: asked } = ctx.notices.load();
  if (asked !== null && now >= asked && now - asked < WEEK * DAY) return;
  ctx.notices.update((notices) => {
    notices.became_asked_at = now;
  });
  await changesNow(ctx, false);
  await checkedChanges(ctx, false);
}

/** The person's own changes. */
export const changesNow = (ctx: Context, offline: boolean): Promise<ChangeNow[]> =>
  askAbout(
    ctx,
    recentlySent(ctx).filter(({ role }) => role === 'implementer'),
    offline,
  );

const OVER = {
  submitted: 'The maintainers now have a change that you checked, as a pull request',
  merged: 'A change that you checked was merged',
  closed: 'A pull request with a change that you checked was closed without being merged',
};
const isOver = (state: TaskState): state is keyof typeof OVER => Object.hasOwn(OVER, state);

/** A change that the person checked, and that is over. */
export interface CheckedChange {
  entry: HistoryEntry;
  status: TaskStatus & { state: keyof typeof OVER; pull_request: number };
}

/** For somebody who reviews, this is all that they hear. Before it is over, it would tell what the others think. */
export async function checkedChanges(ctx: Context, offline: boolean): Promise<CheckedChange[]> {
  if (offline) return [];
  // A pull request that was there before has a public report.
  const checked = recentlySent(ctx).filter(
    ({ role, checked_commit: commit }) => role !== 'implementer' && commit === undefined,
  );
  return (await askAbout(ctx, checked, false)).flatMap(({ entry, status }) => {
    if (typeof status === 'string' || !isOver(status.state) || status.pull_request === null) return [];
    return [{ entry, status: { ...status, state: status.state, pull_request: status.pull_request } }];
  });
}

export function checkedLine({ entry, status }: CheckedChange): string {
  const { state, pull_request: pull, candidate_digest: now } = status;
  const later = entry.candidate !== null && now !== entry.candidate ? ' (a later version of it)' : '';
  return `${OVER[state]}${later}: ${entry.owner}/${entry.name} #${pull}. ${pullRequestLink(entry, pull)}`;
}

/** One quiet line about the month before, the first time that somebody looks in a new one. */
export function monthLine(ctx: Context, changes: readonly ChangeNow[]): string[] {
  const now = new Date(ctx.deps.now());
  const [start, end] = [-1, 0].map((by) => new Date(now.getFullYear(), now.getMonth() + by, 1));
  const month = `${start!.getFullYear()}-${String(start!.getMonth() + 1).padStart(2, '0')}`;
  if (ctx.notices.load().month_told === month) return [];
  const isThen = ({ at }: HistoryEntry): boolean => at >= start!.getTime() && at < end!.getTime();
  const sent = ctx.history.read().entries.filter((entry) => entry.outcome === 'uploaded' && isThen(entry));
  if (sent.length === 0) return [];
  ctx.notices.update((notices) => {
    notices.month_told = month;
  });
  const merged = changes.filter(
    ({ entry, status }) => isThen(entry) && typeof status !== 'string' && status.state === 'merged',
  ).length;
  const name = start!.toLocaleString('en-US', { month: 'long' });
  return [
    `In ${name} your computer helped ${plural(new Set(sent.map(repoKey)).size, 'project')}.${merged > 0 ? ` ${plural(merged, 'change')} from then ${merged === 1 ? 'is' : 'are'} merged.` : ''} Thank you.`,
  ];
}

// ---------------------------------------------------------------- for a model

export interface Going {
  /** Before everything else. Empty when there is nothing to worry about. */
  first: string[];
  /** Of the last days, each a sentence. */
  jobs: string[];
  your_changes: string[];
  /** Changes by others that this computer checked. */
  you_checked: string[];
  waits_for_you: string[];
  left: string;
  promised: string[];
  settings: string[];
  by_itself: string[];
}

function lastJobs(ctx: Context, days: number): string[] {
  const since = ctx.deps.now() - days * DAY;
  const jobs = ctx.history.read().entries.filter(({ at }) => at > since);
  const shown = jobs.slice(days > WEEK ? -50 : -10).map((entry) => {
    const how = entry.outcome === 'started' ? 'running now, or cut off' : outcomeText(entry);
    return `${subjectOf(entry)}: ${roleText(entry.role, entry.plan)}. ${how[0]!.toUpperCase()}${how.slice(1)}. ${linkOf(entry)}`;
  });
  const more = jobs.length - shown.length;
  if (jobs.length === 0)
    return [
      days === WEEK ? 'No jobs in the last seven days.' : `No jobs in the last ${plural(days, 'day')}.`,
    ];
  return [...shown, ...(more > 0 ? [`and ${plural(more, 'earlier job')}`] : [])];
}

const changeLine = ({ entry, status }: ChangeNow): string => {
  const name = `${entry.owner}/${entry.name} #${entry.issue}${entry.plan ? ', a suggested split' : ''}`;
  if (typeof status === 'string') return `${name}: ${safe(status, 200)}`;
  return [
    `${name}: ${STATE_TEXT[status.state]}.`,
    ...(status.state === 'independent_review' ? waitsFor(status) : []),
  ].join(' ');
};

/** Objections that were passed over, until the person has read about them at a terminal. */
const notHeard = (ctx: Context): string[] => {
  const found = passedOver(ctx).filter(({ hidden, seen }) => hidden && !seen);
  return [
    ...found.flatMap(({ lines, link }) => [`${lines.join(' ')} ${link}`]),
    ...(found.length > 0
      ? [`There is a text for the maintainers that the person can send. To read it: ${bin} status`]
      : []),
  ];
};

function leftNow(ctx: Context, config: Config): string {
  const limit = config.budget.max_jobs_per_week;
  const used = ctx.history.startedThisWeek();
  const next = ctx.history.nextStart(limit);
  if (limit === 0) return 'The limit is no job at all.';
  return next === null
    ? `${plural(limit - used, 'more job')} of at most ${limit} can start in these seven days.`
    : `The limit of ${plural(limit, 'job')} in seven days is reached. The next one can start on ${localTime(next)}.`;
}

export async function howItGoes(ctx: Context, days = WEEK): Promise<Going> {
  const { consent, board } = ctx.requireConfig();
  const offline = consent.network === null || !board;
  // First, because it can stop everything.
  if (!offline) await followRecord(ctx);
  const config = ctx.requireConfig();
  if (!offline) await lookAfterObjections(ctx);
  const [alarm, gap, limited] = [alarmText(ctx), await setupGap(ctx, config), limitedBy(config)];
  const { hold } = ctx.notices.load().background;
  const version = offline ? null : await aboutThisVersion(ctx);
  const waiting = offline || gap ? [] : await waitingChanges(ctx, config).catch(() => []);
  const [changes, checked] = [await changesNow(ctx, offline), await checkedChanges(ctx, offline)];
  return {
    first: [
      ...warningsForModel(ctx),
      ...(alarm ? [alarm] : []),
      ...(version ? [version] : []),
      ...(config.paused ? ['Volunteer work is paused. Nothing can start.'] : []),
      ...(hold ? [`It waits for the person. ${hold.text}`] : []),
      ...notHeard(ctx),
      ...aboutRecord(ctx).wrong,
      ...takenNames(config),
      ...(gap ? [gap] : []),
      ...(limited ? [limited] : []),
    ],
    jobs: [...monthLine(ctx, [...changes, ...checked]), ...lastJobs(ctx, days)],
    your_changes: changes.map(changeLine),
    you_checked: checked.map(checkedLine),
    waits_for_you: waiting
      .filter(({ pull }) => pull.waits)
      .map(({ name, pull }) => `${name}: ${pull.lines[0]}`),
    left: leftNow(ctx, config),
    promised: commitmentProgress(ctx, config).map(
      ({ repository, done, needed }) =>
        `${repository}: ${done} of ${plural(needed, 'job')} done and sent this month`,
    ),
    settings: [
      `Its part: ${partsText(config.roles, config.write_plans) || 'not chosen yet'}`,
      `Helps: ${whomText(config)}`,
      ...(needsAssistant(config.roles) ? [`Done by: ${workerName(config.adapter)}`] : []),
    ],
    by_itself: [...stateForAssistant(ctx, config), ...openedForOthers(ctx, 5), ...quietLine(ctx)],
  };
}
