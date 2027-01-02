import { randomInt } from 'node:crypto';
import { releaseBranch } from '@invitedhands/protocol';
import { type BoardClient, BoardError } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { findOpened } from '../flow/hand-over.ts';
import { isReady } from '../flow/release.ts';
import { publicPull, Unanswered } from '../github-public.ts';
import { type HistoryEntry, isOwnChange } from '../state/history.ts';
import { allowsOpening, startOpening } from './open.ts';
import { openOneForOthers } from './open-for-others.ts';

/**
 * Finds the next change that others have checked, and starts the program that opens its pull request. The person's own
 * come first, and then one of somebody else, if they allowed that.
 */

const DAY = 24 * 60 * 60 * 1000;
const MOST_ASKED = 10;

/** The person's own changes of the last month, newest first, each once. */
export function ownChanges(ctx: Context): HistoryEntry[] {
  const since = ctx.deps.now() - 30 * DAY;
  const own = ctx.history.read().entries.filter((entry) => isOwnChange(entry) && entry.at > since);
  return [...new Map(own.map((entry) => [entry.task_id, entry])).values()].reverse();
}

/** Shown in the list, with a button or a command next to it. */
const WAITS = 'Others checked it and agree. It waits for you to open the pull request.';

const note = (ctx: Context, digest: string, why: string, pull_request?: number): void =>
  ctx.notices.update(({ background }) => {
    const one = { at: ctx.deps.now(), why: why.slice(0, 400) };
    background.not_opened[digest] = pull_request === undefined ? one : { ...one, pull_request };
  });

type Who = { login: string; account?: number | undefined };

/** Null when GitHub does not answer. Then it is asked again the next time. */
async function isOurs(ctx: Context, { login, account }: Who, entry: HistoryEntry): Promise<boolean | null> {
  const branch = releaseBranch(entry.issue, entry.candidate!);
  try {
    return (await publicPull(ctx.deps.fetch, entry, login, branch, { account })) !== null;
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    return null;
  }
}

/** What came of it in one sentence, or null when nothing was waiting. */
export async function openWaiting(ctx: Context, config: Config): Promise<string | null> {
  const identity = await ctx.requireIdentity(config);
  const client = ctx.client(identity.board, identity);
  for (const entry of someOf(stillToAsk(ctx))) {
    try {
      const said = await openOne(ctx, config, { client, who: identity.enrolled }, entry);
      if (said !== null) return said;
    } catch (error) {
      // After a week, the board deletes work that came to nothing. The others are looked at all the same.
      if (!(error instanceof BoardError && error.status === 404)) throw error;
    }
  }
  return openOneForOthers(ctx, config);
}

/** Without those that are open, and those that were looked up in the last day. */
function stillToAsk(ctx: Context): HistoryEntry[] {
  const { not_opened: tried } = ctx.notices.load().background;
  const now = ctx.deps.now();
  return ownChanges(ctx).filter((entry) => {
    const sent = ctx.sent.find('pull_request', entry);
    if (sent) return !sent.reported;
    // Less than nothing when the clock was set back.
    const since = now - (tried[entry.candidate!]?.at ?? 0);
    return since < 0 || since >= DAY;
  });
}

/** The service is not asked about more at once. Each time it begins somewhere else, so that none waits behind the rest. */
function someOf(entries: HistoryEntry[]): HistoryEntry[] {
  if (entries.length <= MOST_ASKED) return entries;
  const first = randomInt(entries.length);
  return [...entries.slice(first), ...entries.slice(0, first)].slice(0, MOST_ASKED);
}

/** Null when there is nothing to do for this one now. */
async function openOne(
  ctx: Context,
  config: Config,
  { client, who }: { client: BoardClient; who: Who },
  entry: HistoryEntry,
): Promise<string | null> {
  const digest = entry.candidate!;
  const name = `${entry.owner}/${entry.name}`;
  if (ctx.sent.find('pull_request', entry)) {
    // It was opened, or it is in the copy and the person may have opened it meanwhile.
    const found = await findOpened(ctx, client, who, entry);
    return found === null ? null : `Pull request #${found} is open at ${name}.`;
  }
  const status = await client.task(entry.task_id);
  const { pull_request: number } = status;
  if (number === null && !isReady(status)) return null;
  const { why: said = '', pull_request: known } = ctx.notices.load().background.not_opened[digest] ?? {};
  // Whoever opened it can have closed it again, and then it waits once more. So this is looked up once a day.
  if (number !== null && number === known) {
    note(ctx, digest, said, known);
    return null;
  }
  const { system, gh } = ctx.deps;
  const able = allowsOpening(config) && system !== undefined && gh !== undefined;
  if (number !== null) {
    // Nothing here knows of it. So somebody else opened it, or this computer did and was switched off in that moment.
    const ours = await isOurs(ctx, who, entry);
    if (ours === null) return null;
    if (!ours || !able) {
      const whose = ours ? '' : ' Somebody else opened it, and it says that you wrote it.';
      note(ctx, digest, `Pull request #${number} is open.${whose}`, number);
      return null;
    }
  } else if (!able) {
    note(ctx, digest, WAITS);
    return `A finished change for ${name} waits for you.`;
  }
  const { why } = await startOpening(system, digest);
  const opened = ctx.sent.find('pull_request', entry);
  if (opened?.number) return `Pull request #${opened.number} was opened at ${name}.`;
  note(ctx, digest, `It could not be opened for you: ${why}`);
  return `A finished change for ${name} could not be opened: ${why}`;
}
