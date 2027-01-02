import { CommitSchema, type RepoRef, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import {
  actor,
  authorKind,
  isPossibleRepo,
  MEMBER,
  numbered,
  OF_PROJECT,
  pullState,
  type Query,
  time,
} from './parts.ts';
import {
  type BranchPull,
  type OpenPull,
  type OpenPullPage,
  type PullState,
  UpstreamError,
} from './reader.ts';

/**
 * Two questions about many pull requests at once, each answered with one request and without anything the author
 * wrote except the title and the names of labels.
 *
 * Only GitHub's search can filter by date. Its index lags behind by an unknown time, so it only says which pull
 * requests to look at. Whether they meet the conditions is decided with the current values, which come with the same
 * answer. An index that lags behind can therefore hold a pull request back, but never report a wrong one.
 */

export const OPEN_PULLS_PAGE = 100;
const PULL_STATES_LIMIT = 100;

/** Search knows no smaller unit than a second. */
export const second = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;

export function buildOpenPullsQuery(
  repo: RepoRef,
  wanted: { created_from: number; quiet_since: number },
): Query {
  if (!isPossibleRepo(repo)) throw new RangeError('not the name of a repository');
  const search = [
    `repo:${repo.owner}/${repo.name}`,
    'is:pr is:open draft:false',
    `created:>=${second(Math.ceil(wanted.created_from / 1000) * 1000)}`,
    `updated:<=${second(wanted.quiet_since)}`,
    'sort:created-asc',
  ].join(' ');
  return {
    query: `query OpenPulls($owner: String!, $name: String!, $search: String!) {
    repository(owner: $owner, name: $name, followRenames: false) { nameWithOwner }
    search(query: $search, type: ISSUE, first: ${OPEN_PULLS_PAGE}) {
      pageInfo { hasNextPage }
      nodes {
        __typename
        ... on PullRequest {
          number state isDraft createdAt updatedAt headRefOid authorAssociation
          repository { nameWithOwner }
          author { __typename login ... on User { databaseId } ... on Bot { databaseId } }
          labels(first: 100) { totalCount nodes { name } }
        }
      }
    }
  }`,
    variables: { owner: repo.owner, name: repo.name, search },
  };
}

const HitNode = z.object({
  __typename: z.literal('PullRequest'),
  number: z.int().positive(),
  state: pullState,
  isDraft: z.boolean(),
  createdAt: time,
  updatedAt: time,
  headRefOid: CommitSchema,
  authorAssociation: z.string(),
  repository: z.object({ nameWithOwner: z.string() }),
  author: actor.unwrap().extend({ databaseId: z.int().nullish() }).nullable(),
  labels: z.object({ totalCount: z.int(), nodes: z.array(z.object({ name: z.string() })) }),
});
const SearchNode = z.object({
  pageInfo: z.object({ hasNextPage: z.boolean() }),
  // GitHub leaves a gap for something that is still in the index but may no longer be seen.
  nodes: z.array(HitNode.nullable()).max(OPEN_PULLS_PAGE),
});
type Hit = z.infer<typeof HitNode>;

/** Shared with the fake, so that both promise the same progress. */
export const nextFrom = (created_from: number, last: number): number => Math.max(last, created_from + 1);

export function toOpenPulls(
  answer: unknown,
  repo: RepoRef,
  wanted: { created_from: number; quiet_since: number },
): OpenPullPage {
  const parsed = SearchNode.safeParse(answer);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const hits = parsed.data.nodes.filter((node) => node !== null);
  checkAnswered(hits, repo, wanted.created_from);
  const last = hits.at(-1);
  const more = parsed.data.pageInfo.hasNextPage;
  if (more && !last) throw new UpstreamError('GitHub returned an incomplete answer');
  return {
    pulls: hits
      .filter((hit) => hit.state === 'open' && !hit.isDraft && hit.updatedAt <= wanted.quiet_since)
      .map(toOpenPull)
      .sort((a, b) => a.created_at - b.created_at || a.number - b.number),
    next_from: more && last ? nextFrom(wanted.created_from, last.createdAt) : null,
  };
}

/**
 * GitHub takes words that it does not understand as text to look for. None of these can change, so a difference
 * means that it answered another question.
 */
function checkAnswered(hits: Hit[], repo: RepoRef, created_from: number): void {
  let before = created_from;
  for (const hit of hits) {
    if (hit.repository.nameWithOwner.toLowerCase() !== repoKey(repo) || hit.createdAt < before)
      throw new UpstreamError('GitHub answered another question');
    before = hit.createdAt;
    if (hit.labels.totalCount > hit.labels.nodes.length)
      throw new UpstreamError('GitHub returned an incomplete answer');
  }
}

function toOpenPull(hit: Hit): OpenPull {
  const author_kind = authorKind(hit);
  return {
    number: hit.number,
    created_at: hit.createdAt,
    head_commit: hit.headRefOid,
    author: hit.author && { login: hit.author.login, id: hit.author.databaseId ?? null },
    ...(author_kind ? { author_kind } : {}),
    labels: hit.labels.nodes.map(({ name }) => name),
  };
}

const WHO = '__typename login ... on User { databaseId }';
const OPENER = `fragment Opener on PullRequest {
    headRepositoryOwner { ${WHO} }
    author { ${WHO} }
    authorAssociation
    comments(last: 50) { pageInfo { hasPreviousPage } nodes { authorAssociation } }
    reviews(last: 50) { pageInfo { hasPreviousPage } nodes { authorAssociation } }
    closed: timelineItems(last: 5, itemTypes: [CLOSED_EVENT]) {
      pageInfo { hasPreviousPage }
      nodes { ... on ClosedEvent { actor { ${WHO} } } }
    }
  }`;

const Who = z.object({ databaseId: z.int().nullish() }).nullable();
const Words = z.object({
  pageInfo: z.object({ hasPreviousPage: z.boolean() }),
  nodes: z.array(z.object({ authorAssociation: z.string() }).nullable()),
});
const Opener = z.object({
  state: pullState,
  headRepositoryOwner: Who,
  author: Who,
  authorAssociation: z.string(),
  comments: Words,
  reviews: Words,
  closed: z.object({
    pageInfo: z.object({ hasPreviousPage: z.boolean() }),
    nodes: z.array(z.object({ actor: Who }).nullable()),
  }),
});

function openerOf({
  state,
  headRepositoryOwner,
  author,
  closed,
  ...pull
}: z.infer<typeof Opener>): Pick<PullState, 'account' | 'closed_by_opener'> {
  const own = [headRepositoryOwner, author].flatMap((who) => who?.databaseId ?? []);
  // Somebody of the project can have closed it before. When there is more than we see, that could be the case.
  const all = closed.nodes.map((event) => event?.actor?.databaseId ?? null);
  const wrote = [pull, ...pull.comments.nodes, ...pull.reviews.nodes];
  return {
    account: own[0] ?? null,
    closed_by_opener:
      state === 'closed' &&
      !wrote.some((one) => one && MEMBER.has(one.authorAssociation)) &&
      // Whoever opened it can push what the project wrote out of sight with many words of their own.
      !pull.comments.pageInfo.hasPreviousPage &&
      !pull.reviews.pageInfo.hasPreviousPage &&
      !closed.pageInfo.hasPreviousPage &&
      all.length > 0 &&
      all.every((id) => id !== null && own.includes(id)),
  };
}

/** Each number once. One that GitHub cannot have given to anything is left out, like any other that does not exist. */
export function possibleNumbers(numbers: number[]): number[] {
  const possible = numbers.filter((n) => Number.isInteger(n) && n >= 1 && n <= 2 ** 31 - 1);
  const unique = [...new Set(possible)];
  // Cutting the list would look as if the rest did not exist.
  if (unique.length > PULL_STATES_LIMIT) throw new RangeError(`at most ${PULL_STATES_LIMIT} at once`);
  return unique;
}

export function buildStatesQuery(repo: RepoRef, numbers: number[]): Query {
  const pulls = numbered(
    'p',
    'Int!',
    numbers,
    (number) => `pullRequest(number: ${number}) { number state headRefOid baseRefName title ...Opener }`,
  );
  return {
    query: `query States(${[...OF_PROJECT, ...pulls.declared].join(', ')}) {
    repository(owner: $owner, name: $name, followRenames: false) { ${pulls.fields.join('\n')} }
  }
  ${OPENER}`,
    variables: { owner: repo.owner, name: repo.name, ...pulls.variables },
  };
}

const SAME_BRANCH = 100;

export const buildBranchQuery = (repo: RepoRef, branch: string): Query => ({
  query: `query From($owner: String!, $name: String!, $branch: String!) {
    repository(owner: $owner, name: $name, followRenames: false) {
      pullRequests(headRefName: $branch, first: ${SAME_BRANCH}, orderBy: { field: CREATED_AT, direction: DESC }) {
        totalCount
        nodes { number state createdAt headRefName headRefOid baseRefName ...Opener }
      }
    }
  }
  ${OPENER}`,
  variables: { owner: repo.owner, name: repo.name, branch },
});

const BranchNode = z.object({
  pullRequests: z.object({
    totalCount: z.int(),
    nodes: z.array(
      Opener.extend({
        number: z.int(),
        createdAt: time,
        headRefName: z.string(),
        headRefOid: CommitSchema,
        baseRefName: z.string(),
      }),
    ),
  }),
});

export function toBranchPulls(repository: unknown, branch: string): BranchPull[] {
  const parsed = BranchNode.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const { totalCount, nodes } = parsed.data.pullRequests;
  // Otherwise a second one could be opened next to one that we did not see.
  if (totalCount > nodes.length) throw new UpstreamError('GitHub returned an incomplete answer');
  if (nodes.some(({ headRefName }) => headRefName !== branch))
    throw new UpstreamError('GitHub answered another question');
  return nodes.map((node) => ({
    ...{ number: node.number, state: node.state, head_commit: node.headRefOid, base_ref: node.baseRefName },
    created_at: node.createdAt,
    ...openerOf(node),
  }));
}

const StateNode = Opener.extend({
  number: z.int(),
  headRefOid: CommitSchema,
  baseRefName: z.string(),
  title: z.string(),
});
const StatesNode = z.record(z.string(), StateNode.nullable());

export function toPullStates(
  repository: unknown,
  numbers: number[],
  missing: ReadonlySet<string>,
): PullState[] {
  const parsed = StatesNode.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  return numbers.flatMap((number, index) => {
    const node = parsed.data[`p${index}`];
    const gone = missing.has(`NOT_FOUND repository.p${index}`);
    if (gone && node === null) return [];
    if (gone || !node || node.number !== number)
      throw new UpstreamError('GitHub returned an incomplete answer');
    const { state, headRefOid: head_commit, baseRefName: base_ref, title } = node;
    return [{ number, state, head_commit, base_ref, title, ...openerOf(node) }];
  });
}
