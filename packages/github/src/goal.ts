import { type RepoRef, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import { actor, numbered, OF_PROJECT, pullState, type Query } from './parts.ts';
import { type ChangedFiles, type GoalPart, UpstreamError } from './reader.ts';

/**
 * A large issue, its parts, and what the pull requests that finished them changed. The files come from the merged pull
 * requests, because somebody can add one after our checks. Every gap is an error: a list that is too short would say
 * that somebody looked at everything.
 */

/** GitHub allows no more parts for an issue. */
const PARTS = 100;
const FILES = 100;
/** GitHub works out the files of each pull request, so one request asks for a few of them only. */
export const CHANGED_FILES_PULLS = 25;

const PULL = 'number state repository { nameWithOwner }';

export function buildGoalQuery({ owner, name }: RepoRef, goal: number): Query {
  return {
    query: `query Goal($owner: String!, $name: String!, $goal: Int!) {
    repository(owner: $owner, name: $name, followRenames: false) {
      issue(number: $goal) {
        subIssues(first: ${PARTS}) {
          totalCount
          nodes {
            number state repository { nameWithOwner }
            assignedActors(first: 1) { totalCount }
            closing: closedByPullRequestsReferences(first: 10, includeClosedPrs: false) { nodes { ${PULL} } }
            closed: timelineItems(last: 3, itemTypes: [CLOSED_EVENT]) {
              nodes {
                __typename
                ... on ClosedEvent {
                  closer {
                    __typename
                    ... on PullRequest { ${PULL} }
                    ... on Commit { associatedPullRequests(first: 2) { nodes { ${PULL} } } }
                  }
                }
              }
            }
          }
        }
      }
    }
  }`,
    variables: { owner, name, goal },
  };
}

const PullNode = z.object({
  number: z.int(),
  state: pullState,
  repository: z.object({ nameWithOwner: z.string() }),
});
const PartNode = z.object({
  number: z.int(),
  state: z.enum(['OPEN', 'CLOSED']),
  repository: z.object({ nameWithOwner: z.string() }),
  assignedActors: z.object({ totalCount: z.int() }),
  closing: z.object({ nodes: z.array(PullNode) }),
  closed: z.object({
    nodes: z.array(
      z.object({
        __typename: z.literal('ClosedEvent'),
        // Null when a person closed it by hand.
        closer: z
          .discriminatedUnion('__typename', [
            PullNode.extend({ __typename: z.literal('PullRequest') }),
            z.object({
              __typename: z.literal('Commit'),
              associatedPullRequests: z.object({ nodes: z.array(PullNode) }).nullable(),
            }),
            z.object({ __typename: z.literal('ProjectV2') }),
          ])
          .nullable(),
      }),
    ),
  }),
});
const GoalNode = z.object({
  issue: z.object({ subIssues: z.object({ totalCount: z.int(), nodes: z.array(PartNode) }) }),
});

export function toGoalParts(repository: unknown, repo: RepoRef): GoalPart[] {
  const parsed = GoalNode.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const { nodes, totalCount } = parsed.data.issue.subIssues;
  if (nodes.length < totalCount) throw new UpstreamError('GitHub returned an incomplete answer');
  const isHere = (node: { repository: { nameWithOwner: string } }): boolean =>
    node.repository.nameWithOwner.toLowerCase() === repoKey(repo);
  return nodes.map((part) => {
    const closers = part.closed.nodes.flatMap(({ closer }) => {
      if (closer?.__typename === 'PullRequest') return [closer];
      return closer?.__typename === 'Commit' ? (closer.associatedPullRequests?.nodes ?? []) : [];
    });
    const merged = closers.filter((pull) => pull.state === 'merged' && isHere(pull));
    return {
      number: isHere(part) ? part.number : null,
      open: part.state === 'OPEN',
      taken:
        part.assignedActors.totalCount > 0 ||
        part.closing.nodes.some((pull) => pull.state === 'open' && isHere(pull)),
      pulls: [...new Set(merged.map((pull) => pull.number))],
    };
  });
}

export function buildFilesQuery({ owner, name }: RepoRef, numbers: number[]): Query {
  const pulls = numbered('p', 'Int!', numbers, (number) => `pullRequest(number: ${number}) { ...Changed }`);
  return {
    query: `query ChangedFiles(${[...OF_PROJECT, ...pulls.declared].join(', ')}) {
    repository(owner: $owner, name: $name, followRenames: false) { ${pulls.fields.join('\n')} }
  }
  fragment Changed on PullRequest {
    number state changedFiles
    author { __typename login ... on User { databaseId } ... on Bot { databaseId } }
    files(first: ${FILES}) { nodes { path } }
  }`,
    variables: { owner, name, ...pulls.variables },
  };
}

const ChangedNode = z.object({
  number: z.int(),
  state: pullState,
  changedFiles: z.int().min(0),
  author: actor.unwrap().extend({ databaseId: z.int().nullish() }).nullable(),
  files: z.object({ nodes: z.array(z.object({ path: z.string() })) }),
});
const ChangedNodes = z.record(z.string(), ChangedNode);

export function toChangedFiles(repository: unknown, numbers: number[]): ChangedFiles[] {
  const parsed = ChangedNodes.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  return numbers.flatMap((number, index) => {
    const node = parsed.data[`p${index}`];
    if (!node || node.number !== number || node.files.nodes.length < Math.min(node.changedFiles, FILES))
      throw new UpstreamError('GitHub returned an incomplete answer');
    // One that was closed without merging changed nothing.
    if (node.state !== 'merged') return [];
    const files = node.files.nodes.map(({ path }) => path);
    return [
      {
        number,
        author: node.author && { login: node.author.login, id: node.author.databaseId ?? null },
        files,
        more: node.changedFiles - files.length,
      },
    ];
  });
}
