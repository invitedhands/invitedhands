import type { TaskState, TaskStatus } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { type HistoryEntry, pullRequestLink } from '../state/history.ts';
import type { Notices } from '../state/notices.ts';
import { safe } from '../terminal.ts';
import { jobRuns } from './stop.ts';

/** How a job ended and what became of a change, in words that need no explanation. JSON keeps the short names. */

const OUTCOME_TEXT: Record<HistoryEntry['outcome'], string> = {
  started: 'cut off before it ended',
  declined: 'not started',
  stopped: 'ended without result',
  not_uploaded: 'result kept back',
  uploaded: 'sent',
  upload_failed: 'sending failed',
};

/** How it ended, and that nothing of the person's plan was used, when an assistant should have worked but did not. */
export const outcomeText = ({ outcome, assistant_started }: HistoryEntry): string =>
  assistant_started === false
    ? `${OUTCOME_TEXT[outcome]}, and your AI plan was not used`
    : OUTCOME_TEXT[outcome];

export interface Pull {
  lines: string[];
  /** Of the pull request itself. */
  link: string | null;
  /** Where one click at GitHub opens it. */
  page: string | null;
  /** It is finished, and nothing happens before the person does something. */
  waits: boolean;
}

export interface Job {
  entry: HistoryEntry;
  end: string;
  /** What became of the pull request, as far as this computer knows. */
  pull: Pull | null;
  /** Names of the texts that were sent, for `SentStore.byId`. */
  sent: string[];
}

function pullFor(
  ctx: Context,
  entry: HistoryEntry,
  not_opened: Notices['background']['not_opened'],
): Pull | null {
  if (entry.role !== 'implementer' || entry.outcome !== 'uploaded' || entry.candidate === null) return null;
  const sent = ctx.sent.find('pull_request', entry);
  if (sent?.number)
    return {
      link: pullRequestLink(entry, sent.number),
      lines: [`Pull request #${sent.number} is open.`, ...sent.notes],
      ...{ page: null, waits: false },
    };
  if (sent?.page)
    return {
      lines: ['It is in your copy. One click at GitHub is left: "Create pull request".'],
      ...{ link: null, page: sent.page, waits: true },
    };
  const failed = not_opened[entry.candidate];
  if (!failed) return null;
  const { why, pull_request: number } = failed;
  const link = number === undefined ? null : pullRequestLink(entry, number);
  return { lines: [why], link, page: null, waits: number === undefined };
}

/** What this computer knows of the pull request for one job. */
export const pullOf = (ctx: Context, entry: HistoryEntry): Pull | null =>
  pullFor(ctx, entry, ctx.notices.load().background.not_opened);

/** Newest last, each with how it ended. */
export function jobsWithEnd(ctx: Context, most: number): Job[] {
  const { not_opened } = ctx.notices.load().background;
  const entries = ctx.history.read().entries.slice(-most);
  const running = entries.at(-1)?.outcome === 'started' && jobRuns(ctx) ? entries.at(-1) : null;
  return entries.map((entry) => ({
    entry,
    end: `${entry === running ? 'running now' : `${outcomeText(entry)}: ${safe(entry.detail, 200)}`}${entry.alone ? ' (started by itself)' : ''}`,
    pull: pullFor(ctx, entry, not_opened),
    sent: ctx.sent.idsOf(entry),
  }));
}

/** By the names of the checks that the board reports while others are still at it. */
const WAITS: Record<string, string> = {
  independent_test_run:
    'It waits for somebody who can run the tests of this project. The reviews start after they passed.',
  final_check:
    'Everything else has passed. It waits for the final check by somebody the maintainer named, so it can take until they have time.',
};
/** In our own words. Those of the board are not needed. */
export const waitsFor = ({ checks }: TaskStatus): string[] =>
  checks.flatMap(({ id, status }) => (status === 'missing' && Object.hasOwn(WAITS, id) ? [WAITS[id]!] : []));

export const STATE_TEXT: Record<TaskState, string> = {
  eligible: 'free again, nobody works on it',
  implementing: 'somebody works on it now',
  validation_pending: 'sent, the board looks at it first',
  independent_review: 'other people are checking it',
  changes_requested:
    'somebody found something serious. Whoever helps next can fix it, so nobody waits for you',
  qualified: 'ready, others checked it and agree',
  release_authorized: 'ready, and you may open the pull request',
  submitted: 'the maintainers have it as a pull request',
  merged: 'merged, so it is part of the project now',
  closed: 'the maintainers closed the pull request',
  checked: 'done, everybody has answered',
  rejected: 'turned down when it was checked',
  expired: 'ended, because the time ran out',
  cancelled: 'ended, because the maintainers changed or withdrew the request',
};
