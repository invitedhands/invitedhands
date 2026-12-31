import { DEFAULT_CHECK_LABEL, DEFAULT_LABEL, POLICY_PATH } from '@invitedhands/protocol';
import { z } from 'zod';
import { nextFrom, second } from './open-pulls.ts';
import { time } from './parts.ts';
import { type FoundPage, UpstreamError } from './reader.ts';

/**
 * Projects anywhere at GitHub that put our label on something, one request for a hundred issues or pull requests. The
 * same answer says whether the project has our policy file, because a label without it means nothing.
 */

export const FOUND_PAGE = 100;
const DAY = 24 * 60 * 60_000;
/** Nothing at GitHub is older. */
const BEGAN = Date.UTC(2008, 0, 1);
export const LABEL_OF = { issue: DEFAULT_LABEL, pull_request: DEFAULT_CHECK_LABEL } as const;

export function buildFindQuery(
  kind: keyof typeof LABEL_OF,
  from: number | null,
): { query: string; variables: { search: string } } {
  // By the day of its beginning every one comes once, however many there are. GitHub shows only 1,000 of any other order.
  const order =
    from === null
      ? 'sort:updated-desc'
      : `created:>=${second(Math.ceil(from / 1000) * 1000)} sort:created-asc`;
  const opened = '... on User { createdAt } ... on Organization { createdAt }';
  const project = `createdAt repository {
          name isPrivate isFork isArchived isDisabled owner { __typename login ${opened} }
          policy: object(expression: "HEAD:${POLICY_PATH}") { __typename oid }
        }`;
  return {
    query: `query FindProjects($search: String!) {
    search(query: $search, type: ISSUE, first: ${FOUND_PAGE}) {
      pageInfo { hasNextPage }
      nodes { __typename ... on Issue { ${project} } ... on PullRequest { ${project} } }
    }
  }`,
    variables: {
      search: `label:"${LABEL_OF[kind]}" ${kind === 'issue' ? 'is:issue' : 'is:pr'} is:open archived:false ${order}`,
    },
  };
}

const Hit = z.object({
  createdAt: time,
  repository: z.object({
    name: z.string(),
    isPrivate: z.boolean(),
    isFork: z.boolean(),
    isArchived: z.boolean(),
    isDisabled: z.boolean(),
    owner: z.object({ login: z.string(), createdAt: time }),
    policy: z.object({ __typename: z.string(), oid: z.string() }).nullable(),
  }),
});
/** Also of one whose project we may not see. */
const Opened = z.object({ createdAt: time });
const Search = z.object({
  pageInfo: z.object({ hasNextPage: z.boolean() }),
  nodes: z.array(z.unknown()),
});

export function toFoundPage(search: unknown, from: number | null): FoundPage {
  const page = Search.safeParse(search);
  if (!page.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  // One that GitHub does not show completely says nothing about the others.
  const all = <T>(schema: z.ZodType<T>): T[] =>
    page.data.nodes.flatMap((node) => {
      const read = schema.safeParse(node);
      return read.success ? [read.data] : [];
    });
  const found = new Map(
    all(Hit)
      .map(({ repository }) => repository)
      .filter(
        (repo) =>
          repo.policy?.__typename === 'Blob' &&
          !(repo.isPrivate || repo.isFork || repo.isArchived || repo.isDisabled),
      )
      .map(({ owner, name, policy }) => [
        `${owner.login}/${name}`.toLowerCase(),
        { owner: owner.login, name, owner_since: owner.createdAt, policy: policy!.oid },
      ]),
  );
  const isMore = from !== null && page.data.pageInfo.hasNextPage;
  // Nothing at all to read on a full page: go on behind it, or the walk never gets any further.
  const last = all(Opened).at(-1)?.createdAt ?? Math.max(from ?? 0, BEGAN) + DAY;
  return { projects: [...found.values()], next_from: isMore ? nextFrom(from, last) : null };
}
