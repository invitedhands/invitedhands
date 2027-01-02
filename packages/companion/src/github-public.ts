import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol/basics';
import { z } from 'zod';
import { boundedFetch, HttpProblem, parseJson } from './http.ts';

/** What GitHub tells everybody. Nothing of a login is sent, so it works for people without the program `gh`. */

const API = 'https://api.github.com';

/** GitHub gave no answer that can be used, which says nothing about what was asked. The message says why, in our words. */
export class Unanswered extends Error {}

const TOO_MANY = 'it answers only so many questions an hour without a login. Try again later';

/** Null when there is no such thing, or when it is private. `more`: GitHub has further pages, and `last` is the last one. */
export async function readPublic<T>(
  fetcher: typeof fetch,
  path: string,
  schema: z.ZodType<T>,
): Promise<{ data: T; more: boolean; last: number | null } | null> {
  try {
    const { status, headers, text } = await boundedFetch(
      fetcher,
      new URL(path, API),
      { method: 'GET', headers: { accept: 'application/vnd.github.full+json', 'user-agent': PRODUCT.slug } },
      { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 },
    );
    if (status === 404) return null;
    if (status !== 200)
      throw new Unanswered(status === 403 || status === 429 ? TOO_MANY : `it answered ${status}`);
    const parsed = schema.safeParse(parseJson(text));
    if (!parsed.success) throw new Unanswered('its answer was not understood');
    const link = headers.get('link') ?? '';
    const last = /[?&]page=(\d{1,7})[^>]*>;\s*rel="last"/.exec(link)?.[1];
    return { data: parsed.data, more: /rel="next"/.test(link), last: last ? Number(last) : null };
  } catch (error) {
    throw error instanceof HttpProblem ? new Unanswered(error.message) : error;
  }
}

export const repoPath = ({ owner, name }: RepoRef): string =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

export const FileSchema = z.object({ encoding: z.literal('base64'), content: z.string() });
export const fileText = ({ content }: z.infer<typeof FileSchema>): string =>
  Buffer.from(content, 'base64').toString('utf8');
/** One file on the main branch, or null. */
export async function publicFile(fetcher: typeof fetch, repo: RepoRef, path: string): Promise<string | null> {
  const found = await readPublic(fetcher, `${repoPath(repo)}/contents/${path}`, FileSchema);
  return found && fileText(found.data);
}

const CopySchema = z.object({
  name: z.string(),
  fork: z.boolean(),
  parent: z.object({ full_name: z.string() }).nullish(),
  owner: z.object({ id: z.int().positive().optional() }).nullish(),
});

/** A name can pass to another account, so the number counts when both sides have one. */
const otherAccount = (found: number | undefined, account: number | undefined): boolean =>
  found !== undefined && account !== undefined && found !== account;

/** The name of the person's own copy, or null. GitHub adds a number when they have something else of that name. */
export async function publicCopy(
  fetcher: typeof fetch,
  repo: RepoRef,
  login: string,
  account?: number,
): Promise<string | null> {
  for (const name of [repo.name, `${repo.name}-1`]) {
    const found = await readPublic(fetcher, repoPath({ owner: login, name }), CopySchema);
    if (
      found?.data.fork &&
      !otherAccount(found.data.owner?.id, account) &&
      found.data.name.toLowerCase() === name.toLowerCase() &&
      found.data.parent?.full_name.toLowerCase() === repoKey(repo)
    )
      return found.data.name;
  }
  return null;
}

/** For the address that GitHub gives everybody for their commits. It leads to the account and to no mailbox. */
export const noreply = ({ id, login }: { id: number; login: string }): string =>
  `${id}+${login}@users.noreply.github.com`;

const AccountSchema = z.object({ login: z.string(), id: z.int().positive() });
export async function publicAccount(
  fetcher: typeof fetch,
  login: string,
): Promise<{ id: number; login: string } | null> {
  const found = await readPublic(fetcher, `/users/${encodeURIComponent(login)}`, AccountSchema);
  return found?.data.login.toLowerCase() === login.toLowerCase() ? found.data : null;
}

const PullsSchema = z.array(
  z.object({
    number: z.int().positive(),
    title: z.string(),
    body: z.string().nullable(),
    head: z.object({
      ref: z.string(),
      sha: z.string(),
      user: z.object({ login: z.string(), id: z.int().positive().optional() }).nullable(),
      /** Null when the copy was deleted. */
      repo: z.object({ full_name: z.string().nullable() }).nullish(),
    }),
    base: z.object({ ref: z.string() }),
  }),
);
/** Of 100 each. */
const MOST_PAGES = 20;
/**
 * The pull request from this branch of this person, open or closed. Anybody can open one from that branch, into any
 * branch. So with `base`, only one that goes there counts. A project may reword a title, so `title` only says which
 * of several is meant.
 */
export async function publicPull(
  fetcher: typeof fetch,
  repo: RepoRef,
  login: string,
  branch: string,
  {
    base,
    title,
    account,
  }: { base?: string | undefined; title?: string | undefined; account?: number | undefined } = {},
): Promise<number | null> {
  const mine = login.toLowerCase();
  let first: number | null = null;
  for (let page = 1; page <= MOST_PAGES; page++) {
    const query = new URLSearchParams({
      head: `${login}:${branch}`,
      ...(base === undefined ? {} : { base }),
      ...{ state: 'all', per_page: '100', page: `${page}` },
    });
    const found = await readPublic(fetcher, `${repoPath(repo)}/pulls?${query}`, PullsSchema);
    const fitting = (found?.data ?? []).filter(
      ({ head, base: into }) =>
        head.ref === branch &&
        head.user?.login.toLowerCase() === mine &&
        !otherAccount(head.user.id, account) &&
        (!head.repo || head.repo.full_name?.split('/')[0]?.toLowerCase() === mine) &&
        (base === undefined || into.ref === base),
    );
    const named = fitting.find((pull) => title === undefined || pull.title === title);
    if (named) return named.number;
    first ??= fitting[0]?.number ?? null;
    if ((found?.data.length ?? 0) < 100) break;
  }
  return first;
}
