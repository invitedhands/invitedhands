import { type RepoRef, RepoRefSchema } from '@invitedhands/protocol';
import type { Lead, ReservationTarget, Signal, SourceAdapter } from '../contract.ts';
import type { PublicIssue } from '../port.ts';
import { plain } from '../text.ts';

/**
 * Antipode (github.com/eliorpom-cmd/antipode) keeps every request as an issue in one central repository. This
 * adapter only reads that public list. It never comments, claims or sends the signature of their plugin.
 */

const QUEUE = { owner: 'eliorpom-cmd', name: 'antipode' };
const MAX_LINES = 1000;

/** `delivered`: finished, so it waits for the project and not for a volunteer. */
type State = Lead['state'] | 'delivered';
const FINISHED = ['merged', 'rejected', 'expired', 'flagged'];
const STATES: [string, State][] = [
  ['delivered', 'delivered'],
  ['claimed', 'taken'],
  ['relay', 'taken'],
  ['question', 'taken'],
  ['open', 'open'],
  ['review', 'reviewing'],
];

/** Labels are set by Antipode's bot. A request without a known state label has not been accepted there. */
function stateOf(issue: PublicIssue): State | null {
  if (issue.labels.some((label) => FINISHED.includes(label))) return null;
  return STATES.find(([label]) => issue.labels.includes(label))?.[1] ?? null;
}

/** The request form writes `### Heading` lines. Text inside an answer can add headings, so the first one wins. */
function answers(body: string): Map<string, string> {
  const result = new Map<string, string>();
  let heading: string | null = null;
  let lines: string[] = [];
  const close = (): void => {
    const text = lines.join('\n').trim();
    if (heading !== null && !result.has(heading) && text !== '' && text !== '_No response_')
      result.set(heading, text);
  };
  for (const line of body.split(/\r?\n/, MAX_LINES)) {
    if (!line.startsWith('### ')) {
      lines.push(line);
      continue;
    }
    close();
    heading = line.slice(4).trim().toLowerCase();
    lines = [];
  }
  close();
  return result;
}

function targetOf(form: Map<string, string>): RepoRef | null {
  const [owner, name, ...rest] = (form.get('repository') ?? '').split('/');
  if (!owner || !name || rest.length > 0) return null;
  return RepoRefSchema.safeParse({ owner, name }).data ?? null;
}

/** Issue numbers of the target repository that the request names in full. */
function namedIssues(body: string, repo: RepoRef): Set<number> {
  const found = new Set<number>();
  for (const part of body.toLowerCase().split(`${repo.owner}/${repo.name}`.toLowerCase()).slice(1, 50)) {
    const match = /^(?:#|\/issues\/)([1-9]\d{0,8})(?!\d)/.exec(part);
    if (match) found.add(Number(match[1]));
  }
  return found;
}

/** A line that begins with `Closes owner/name#8`, as GitHub reads it: the request says which issue it is for. */
function closedIssues(body: string, repo: RepoRef): Set<number> {
  const found = new Set<number>();
  for (const line of body.split(/\r?\n/, MAX_LINES)) {
    const reference = /^\s*(?:[-*]\s+)?(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(\S+)/i.exec(line)?.[1];
    for (const number of namedIssues(reference ?? '', repo)) found.add(number);
  }
  return found;
}

function toLead(issue: PublicIssue): Lead | null {
  const state = stateOf(issue);
  const form = answers(issue.body);
  const repository = targetOf(form);
  if (!state || state === 'delivered' || !repository) return null;
  const answer = (heading: string): string | null => plain(form.get(heading) ?? '', 40) || null;
  return {
    project: `${repository.owner}/${repository.name}`,
    title: plain(issue.title.replace(/^\[request\]\s*/i, ''), 120) || 'Untitled',
    // Rebuilt from checked parts, and never copied from their text.
    url: `https://github.com/${QUEUE.owner}/${QUEUE.name}/issues/${issue.number}`,
    type: answer('type'),
    size: answer('size'),
    state,
    updated_at: issue.updated_at,
  };
}

const sameRepo = (a: RepoRef, b: RepoRef): boolean =>
  `${a.owner}/${a.name}`.toLowerCase() === `${b.owner}/${b.name}`.toLowerCase();

/** Requests for the target repository that could be the same work. */
function relevant(
  items: PublicIssue[],
  target: ReservationTarget,
): { sure: PublicIssue[]; other: PublicIssue[] } {
  const here = items.filter((item) => {
    const repository = stateOf(item) && targetOf(answers(item.body));
    return repository && sameRepo(repository, target.repo);
  });
  // Only mentioning another issue says nothing, or anybody could hide a request by writing "see also".
  const isOther = (item: PublicIssue): boolean =>
    closedIssues(item.body, target.repo).size > 0 && !namedIssues(item.body, target.repo).has(target.issue);
  return { sure: here.filter((item) => !isOther(item)), other: here.filter(isOther) };
}

export const antipode: SourceAdapter = {
  id: 'antipode',
  repo_files: [],
  interpretRepository: () => ({ kind: 'absent' }),
  async listLeads(port) {
    const queue = await port.openIssues(QUEUE);
    if (!queue.ok) return [];
    return queue.value.items.flatMap((issue) => toLead(issue) ?? []);
  },
  async reservation(ctx, target): Promise<Signal> {
    const queue = await ctx.port.openIssues(QUEUE);
    const page = queue.ok ? queue.value : queue.last;
    const { sure, other } = relevant(page?.items ?? [], target);
    if (!queue.ok) {
      const reason = "Antipode's public queue could not be read";
      return { state: 'unknown', on_platform: sure.length + other.length > 0, reason };
    }
    if (sure.length > 0) {
      return {
        state: 'held',
        reason:
          'the maintainer has an open request for this repository on Antipode that may be the same work',
      };
    }
    if (!queue.value.complete)
      return {
        state: 'unknown',
        on_platform: other.length > 0,
        reason: "Antipode's queue is longer than one page",
      };
    return { state: 'free' };
  },
};
