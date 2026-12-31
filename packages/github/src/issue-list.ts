import type { IssueSnapshot, RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { numbered, OF_PROJECT, pullState, type Query } from './parts.ts';
import { type IssueList, UpstreamError } from './reader.ts';

/**
 * The open issues with our labels, and which of them somebody could start now. That is only good enough to choose where
 * to look first: whoever takes an issue reads all of it, and that decides. GitHub counts three points for each label.
 */

/** GitHub shows no more of one list at once. */
export const LISTED_ISSUES = 100;
const LABELS = 5;

/** What no volunteer can start, whatever its text says. Only the last mentions: 300 issues have to be read in a few ms. */
const TAKEN = `subIssuesSummary { total completed }
        issueDependenciesSummary { blockedBy }
        assignedActors(first: 1) { totalCount }
        closing: closedByPullRequestsReferences(first: 3, includeClosedPrs: false) {
          nodes { state repository { nameWithOwner } }
        }
        mentions: timelineItems(last: 3, itemTypes: [CROSS_REFERENCED_EVENT]) {
          nodes { ... on CrossReferencedEvent { isCrossRepository source { ... on PullRequest { state } } } }
        }`;

export function buildIssueListQuery(repo: RepoRef, labels: string[]): Query {
  // One list per label: the documentation does not say whether several labels in one filter mean "any" or "all".
  const lists = numbered(
    'l',
    'String!',
    labels.slice(0, LABELS),
    (label) => `issues(first: ${LISTED_ISSUES}, states: OPEN, labels: [${label}],
      orderBy: { field: CREATED_AT, direction: ASC }) { pageInfo { hasNextPage } nodes { ...Listed } }`,
  );
  return {
    query: `query Issues(${[...OF_PROJECT, ...lists.declared].join(', ')}) {
    repository(owner: $owner, name: $name, followRenames: false) { ${lists.fields.join('\n')} }
  }
  fragment Listed on Issue { number ${TAKEN} }`,
    variables: { owner: repo.owner, name: repo.name, ...lists.variables },
  };
}

const ListedIssue = z.object({
  number: z.int().positive(),
  subIssuesSummary: z.object({ total: z.int(), completed: z.int() }),
  issueDependenciesSummary: z.object({ blockedBy: z.int() }),
  assignedActors: z.object({ totalCount: z.int() }),
  closing: z
    .object({
      nodes: z.array(z.object({ state: pullState, repository: z.object({ nameWithOwner: z.string() }) })),
    })
    .nullable(),
  mentions: z.object({
    // Another issue can mention it as well, and has no state here.
    nodes: z.array(
      z.object({ isCrossRepository: z.boolean(), source: z.object({ state: pullState.optional() }) }),
    ),
  }),
});
const Lists = z.record(
  z.string(),
  z.object({ pageInfo: z.object({ hasNextPage: z.boolean() }), nodes: z.array(ListedIssue) }),
);

export function toIssueList(repository: unknown, repo: RepoRef): IssueList {
  const parsed = Lists.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const lists = Object.values(parsed.data);
  const here = `${repo.owner}/${repo.name}`.toLowerCase();
  const isFree = (issue: z.infer<typeof ListedIssue>): boolean =>
    canStart({
      assigned: issue.assignedActors.totalCount,
      blocked_by: issue.issueDependenciesSummary.blockedBy,
      parts: issue.subIssuesSummary,
      pulls:
        (issue.closing?.nodes ?? []).filter(
          ({ state, repository }) => state === 'open' && repository.nameWithOwner.toLowerCase() === here,
        ).length +
        issue.mentions.nodes.filter(
          ({ isCrossRepository, source }) => !isCrossRepository && source.state === 'open',
        ).length,
    });
  const issues = new Map(lists.flatMap(({ nodes }) => nodes.map((issue) => [issue.number, isFree(issue)])));
  return listOf(
    issues,
    lists.some(({ pageInfo }) => pageInfo.hasNextPage),
  );
}

/** Shared with the fake. */
export const canStart = (issue: {
  assigned: number;
  blocked_by: number;
  parts: IssueSnapshot['parts'];
  pulls: number;
}): boolean =>
  issue.assigned + issue.blocked_by + issue.pulls === 0 &&
  (issue.parts === undefined || issue.parts.completed >= issue.parts.total);

export function listOf(issues: ReadonlyMap<number, boolean>, more_open: boolean): IssueList {
  const numbers = [...issues.keys()].sort((a, b) => a - b);
  return {
    free: numbers.filter((number) => issues.get(number)),
    taken: numbers.filter((number) => !issues.get(number)),
    more_open,
  };
}
