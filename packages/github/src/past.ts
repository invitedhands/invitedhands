import { type RepoRef, RepoRefSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import { time } from './parts.ts';
import { UpstreamError } from './reader.ts';

/**
 * What an account did long before it came to us, and how old a project is. GitHub sets the dates of merges and stars, so
 * nobody can make them up afterwards. What does not hold: a commit names any author, and an import brings pull requests
 * with it. It brings no stars, so the oldest star shows since when the project itself is at GitHub.
 */

export interface Past {
  /** GitHub's permanent number, and when the account was opened. */
  id: number;
  since: number;
  /** One project of each owner that this account does not own, where somebody else merged a pull request of theirs. */
  merged: RepoRef[];
}

export interface ProjectPast {
  repo: RepoRef;
  first_star: number | null;
  /** For each person among the authors of the oldest hundred merged pull requests, when their first one was merged. */
  authors: number[];
}

export const PAST_PAGE = 100;
/** Somebody with hundreds of merged pull requests in one project has the others on a later page. */
export const PAST_ROUNDS = 3;
export const PAST_OWNERS = 10;

const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** `login` is a name that GitHub gave us, and so are the owners that were found already. */
export function buildPastQuery(login: string, before: number, found: string[]) {
  const without = [login, ...found].map((owner) => `-user:${owner}`).join(' ');
  return {
    query: `query Past($login: String!, $search: String!) {
    user(login: $login) { login databaseId createdAt }
    search(query: $search, type: ISSUE, first: ${PAST_PAGE}) {
      nodes { ... on PullRequest {
        mergedAt author { login } mergedBy { login } repository { name isPrivate owner { login } }
      } }
    }
  }`,
    variables: {
      login,
      search: `is:pr is:merged is:public author:${login} ${without} merged:<${day(before)} sort:created-asc`,
    },
  };
}

const User = z.object({ login: z.string(), databaseId: z.int(), createdAt: time });
const Name = z.object({ login: z.string() });
const Merged = z.object({
  mergedAt: time,
  author: Name,
  mergedBy: Name,
  repository: z.object({ name: z.string(), isPrivate: z.literal(false), owner: Name }),
});
const Found = z.object({ nodes: z.array(z.unknown()) });

export interface PastPage {
  user: { login: string; id: number; since: number };
  merged: RepoRef[];
  /** There can be more, in projects of other owners. */
  full: boolean;
}

export function toPastPage(data: Record<string, unknown>, before: number): PastPage {
  const user = User.safeParse(data.user);
  const found = Found.safeParse(data.search);
  if (!user.success || !found.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const own = user.data.login.toLowerCase();
  // One without an author or without somebody who merged it shows nothing. It takes nothing away from the others.
  const merged = found.data.nodes.flatMap((node) => {
    const { success, data } = Merged.safeParse(node);
    if (!success || data.mergedAt >= before || data.author.login.toLowerCase() !== own) return [];
    const { name, owner } = data.repository;
    if ([owner.login, data.mergedBy.login].some((login) => login.toLowerCase() === own)) return [];
    const repo = RepoRefSchema.safeParse({ owner: owner.login, name });
    return repo.success ? [repo.data] : [];
  });
  return {
    user: { login: user.data.login, id: user.data.databaseId, since: user.data.createdAt },
    merged,
    full: found.data.nodes.length >= PAST_PAGE,
  };
}

export function buildProjectsQuery(repos: RepoRef[]) {
  const keys = repos.map((_, index) => index);
  return {
    query: `query Projects(${keys.map((key) => `$o${key}: String!, $n${key}: String!`).join(', ')}) {
    ${keys
      .map(
        (key) => `r${key}: repository(owner: $o${key}, name: $n${key}, followRenames: false) {
      stargazers(first: 1, orderBy: { field: STARRED_AT, direction: ASC }) { edges { starredAt } }
      pullRequests(states: MERGED, first: ${PAST_PAGE}, orderBy: { field: CREATED_AT, direction: ASC }) {
        nodes { mergedAt author { __typename login } }
      }
    }`,
      )
      .join('\n    ')}
  }`,
    variables: Object.fromEntries(
      repos.flatMap(({ owner, name }, index) => [
        [`o${index}`, owner],
        [`n${index}`, name],
      ]),
    ),
  };
}

const Project = z.object({
  stargazers: z.object({ edges: z.array(z.object({ starredAt: time })) }),
  pullRequests: z.object({
    nodes: z.array(
      z.object({
        mergedAt: time,
        author: z.object({ __typename: z.string(), login: z.string() }).nullable(),
      }),
    ),
  }),
});

/** One that GitHub does not show, or not to us, is left out: it says nothing about the person. */
export function toProjects(data: Record<string, unknown>, repos: RepoRef[]): ProjectPast[] {
  return repos.flatMap((repo, index) => {
    const node = data[`r${index}`];
    if (node === null) return [];
    const read = Project.safeParse(node);
    if (!read.success) throw new UpstreamError('GitHub answered in an unexpected shape');
    const { stargazers, pullRequests } = read.data;
    const first = new Map<string, number>();
    for (const { mergedAt, author } of pullRequests.nodes) {
      // Programs are no people, and neither are the placeholders that an import leaves behind.
      if (author?.__typename !== 'User') continue;
      const who = author.login.toLowerCase();
      first.set(who, Math.min(first.get(who) ?? mergedAt, mergedAt));
    }
    return [{ repo, first_star: stargazers.edges[0]?.starredAt ?? null, authors: [...first.values()] }];
  });
}
