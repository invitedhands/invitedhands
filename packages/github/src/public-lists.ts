import type { RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { askGitHub, type GitHubAccess, readCapped } from './http.ts';
import { isPossibleRepo, time } from './parts.ts';
import { UpstreamError } from './reader.ts';

/**
 * Two read-only public lists that show whether another platform already has someone on an issue. Matches the
 * `PublicIssuePort` that `packages/interop` defines.
 */

const person = z.object({ login: z.string() }).nullable();
const IssueList = z.array(
  z.object({
    number: z.int(),
    title: z.string(),
    body: z.string().nullable(),
    user: person,
    labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
    updated_at: time,
    pull_request: z.unknown().optional(),
  }),
);
const CommentList = z.array(z.object({ body: z.string().nullable(), user: person, created_at: time }));

const DAY = 24 * 60 * 60_000;

/** `api`: only tests point it elsewhere. The token only raises GitHub's hourly limit. */
interface PublicListOptions extends GitHubAccess {
  api?: string;
}

export class PublicLists {
  private readonly options: PublicListOptions;

  constructor(options: PublicListOptions = {}) {
    this.options = options;
  }

  private async get<T>(list: z.ZodType<T>, path: string): Promise<{ list: T; more: boolean }> {
    const api = (this.options.api ?? 'https://api.github.com').replace(/\/$/, '');
    const headers = { accept: 'application/vnd.github+json' };
    const response = await askGitHub(`${api}${path}`, this.options, { headers });
    if (response.status !== 200) throw new UpstreamError(`GitHub answered ${response.status}`);
    const text = await readCapped(response, 8 * 1024 * 1024).catch(() => {
      throw new UpstreamError('GitHub could not be read completely');
    });
    try {
      const more = response.headers.get('link')?.includes('rel="next"') ?? false;
      return { list: list.parse(JSON.parse(text)), more };
    } catch {
      throw new UpstreamError('GitHub answered in an unexpected shape');
    }
  }

  async openIssues(repo: RepoRef): Promise<{
    items: {
      number: number;
      title: string;
      body: string;
      author: string | null;
      labels: string[];
      updated_at: number;
    }[];
    complete: boolean;
  }> {
    const { list, more } = await this.get(IssueList, `${path(repo)}/issues?state=open&per_page=100`);
    const items = list
      .filter((issue) => issue.pull_request === undefined)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        body: issue.body ?? '',
        author: issue.user?.login ?? null,
        labels: issue.labels.map((label) => (typeof label === 'string' ? label : label.name)),
        updated_at: issue.updated_at,
      }));
    return { items, complete: !more };
  }

  /** Those of the last day. A claim on another platform holds for some hours. */
  async comments(
    repo: RepoRef,
    issue: number,
  ): Promise<{ items: { body: string; author: string | null; created_at: number }[]; complete: boolean }> {
    // GitHub lists the oldest first and offers no order here. Its last page can hold a single comment, so we ask by time.
    const since = new Date(Date.now() - DAY).toISOString();
    const { list, more } = await this.get(
      CommentList,
      `${path(repo)}/issues/${issue}/comments?per_page=100&since=${since}`,
    );
    const items = list.map((comment) => ({
      body: comment.body ?? '',
      author: comment.user?.login ?? null,
      created_at: comment.created_at,
    }));
    return { items, complete: !more };
  }
}

function path(repo: RepoRef): string {
  if (!isPossibleRepo(repo)) throw new UpstreamError('not a repository name');
  return `/repos/${repo.owner}/${repo.name}`;
}
