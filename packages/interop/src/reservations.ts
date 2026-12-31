import { asWords, type IssueSnapshot, type RepoRef } from '@invitedhands/protocol';
import type { Signal, SourceAdapter, TextFiles } from './contract.ts';
import { CACHE_MS, type PortCache } from './port.ts';
import { ADAPTERS, markerPresent } from './registry.ts';
import { plain } from './text.ts';

/** Asks whether someone else is already on this issue, here or on another platform. */

export interface Target {
  repo: RepoRef;
  issue: IssueSnapshot;
  /** The same files that `resolveConsent` received. */
  files: TextFiles;
}

export interface ReservationContext {
  /** One shared instance per process, so that its cache and rate limit mean something. */
  cache: PortCache;
  now: number;
  /** Use a small value right before a release. The default is ten minutes. */
  max_age_ms?: number;
  adapters?: readonly SourceAdapter[];
}

export type Reservation =
  /** Also when a platform could not be read and nothing says that this repository uses it. */
  { may_lease: true } | { may_lease: false; outcome: 'held' | 'unknown'; reason: string };

/** Compared word by word, like the labels a policy excludes: `status: claimed` and `S-in-progress` count too. */
const BUSY = ['in progress', 'wip', 'claimed', 'taken'].map(asWords);
const isBusy = (label: string): boolean => BUSY.some((term) => asWords(label).includes(term));

function onGitHub(issue: IssueSnapshot): Signal {
  const held = (reason: string): Signal => ({ state: 'held', reason });
  if (issue.state !== 'open') return held('the issue is closed');
  const [pull] = issue.competing_pull_requests;
  if (pull) return held(`pull request #${pull.number} already addresses this issue`);
  if (issue.assignees.length > 0) return held('the issue is assigned to someone');
  const busy = issue.labels.find(isBusy);
  if (busy) return held(`the issue has the label ${plain(busy, 60)}`);
  // More comments, labels or pull requests exist than were read, so one of them may be a claim.
  if (issue.truncated)
    return { state: 'unknown', on_platform: true, reason: 'the issue history is too long to read' };
  return { state: 'free' };
}

/** Call before a lease, and again with a small `max_age_ms` right before a release. */
export async function checkReservations(target: Target, ctx: ReservationContext): Promise<Reservation> {
  const { repo, issue, files } = target;
  const local = onGitHub(issue);
  // GitHub already says no, so asking other platforms would only cost requests.
  if (local.state === 'held') return { may_lease: false, outcome: 'held', reason: local.reason };

  const port = ctx.cache.at(ctx.now, ctx.max_age_ms ?? CACHE_MS);
  const checks = (ctx.adapters ?? ADAPTERS).map(async (adapter): Promise<Signal> => {
    if (!adapter.reservation) return { state: 'free' };
    const marker_present = markerPresent(adapter, files);
    try {
      return await adapter.reservation(
        { port, now: ctx.now },
        { repo, issue: issue.number, labels: issue.labels, marker_present },
      );
    } catch {
      return { state: 'unknown', on_platform: marker_present, reason: `${adapter.id} could not be checked` };
    }
  });
  const signals = [local, ...(await Promise.all(checks))];
  const taken = signals.find((signal) => signal.state === 'held');
  if (taken) return { may_lease: false, outcome: 'held', reason: taken.reason };
  const gap = signals.find((signal) => signal.state === 'unknown' && signal.on_platform);
  if (gap?.state === 'unknown') return { may_lease: false, outcome: 'unknown', reason: gap.reason };
  return { may_lease: true };
}
