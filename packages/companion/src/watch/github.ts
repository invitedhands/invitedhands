import { isPlainPath, type Look, type PolicyFile } from '@invitedhands/interop/watch';
import { type RepoRef, RepoRefSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import { repoPath } from '../github-public.ts';
import { type BoundedResponse, parseJson } from '../http.ts';
import { Service } from './service.ts';

/** What GitHub tells everybody about a project. Null is always "no answer". */

const MEGABYTE = 1024 * 1024;
const COMMIT = /^[0-9a-f]{40,64}$/;
const NO_COMMIT = /^0+$/;
/** A hundred each. More pushes than that in 14 days are not read. */
const MOST_PAGES = 5;

const ProjectSchema = z
  .object({
    id: z.int().positive(),
    name: z.string(),
    owner: z.object({ login: z.string() }),
    default_branch: z.string().min(1).max(255),
    pushed_at: z.string().max(40).nullable(),
  })
  .transform(({ owner, ...facts }) => ({ ...facts, owner: owner.login }))
  .refine((facts) => RepoRefSchema.safeParse({ owner: facts.owner, name: facts.name }).success);
export type Project = z.infer<typeof ProjectSchema>;

const TreeSchema = z.object({
  tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string().max(64) })),
  truncated: z.boolean(),
});
const PushesSchema = z.array(z.object({ before: z.string().max(64), timestamp: z.string().max(40) }));

export class GitHub {
  readonly #api: Service;
  readonly #files: Service;

  constructor(fetcher: typeof fetch) {
    this.#api = new Service('https://api.github.com', fetcher, {
      timeoutMs: 30_000,
      maxBytes: 16 * MEGABYTE,
    });
    // Reading a file here does not count among the 60 questions an hour.
    this.#files = new Service('https://raw.githubusercontent.com', fetcher, {
      timeoutMs: 20_000,
      maxBytes: MEGABYTE,
    });
  }

  get questions(): number {
    return this.#api.questions;
  }

  get letters(): number {
    return this.#api.letters + this.#files.letters;
  }

  again(): void {
    this.#api.again();
    this.#files.again();
  }

  /** `gone`: there is no such project, or nobody may see it any more. */
  async project(repo: RepoRef): Promise<Project | 'gone' | null> {
    const first = await this.#api.ask(repoPath(repo), { redirect: 'manual' });
    // After a new name or a new owner, GitHub names the number of the project.
    const moved =
      first && first !== 'unreadable' && first.status === 301
        ? /^https:\/\/api\.github\.com\/repositories\/(\d{1,15})$/.exec(first.headers.get('location') ?? '')
        : null;
    const answer = moved ? await this.#api.ask(`/repositories/${moved[1]}`) : first;
    if (answer && answer !== 'unreadable' && answer.status === 404) return 'gone';
    return read(answer, ProjectSchema);
  }

  /** The newest commit on the main branch. Everything else is read at this one, so that it fits together. */
  async commit(repo: RepoRef): Promise<string | null> {
    const answer = await this.#api.ask(`${repoPath(repo)}/commits/HEAD`, {
      accept: 'application/vnd.github.sha',
    });
    const commit = answer && answer !== 'unreadable' && answer.status === 200 ? answer.text.trim() : '';
    return COMMIT.test(commit) ? commit : null;
  }

  /** Something that is no text, or far too large, counts as a file that says nothing. */
  async file(repo: RepoRef, commit: string, path: string): Promise<PolicyFile | null> {
    // Git takes any name of a folder, and an address does not.
    if (!path.isWellFormed() || !isPlainPath(path)) return { text: '' };
    const parts = [repo.owner, repo.name, commit, ...path.split('/')].map(encodeURIComponent);
    const answer = await this.#files.ask(`/${parts.join('/')}`, { accept: 'text/plain' });
    if (answer === 'unreadable') return { text: '' };
    if (answer?.status === 404) return { text: null };
    return answer?.status === 200 ? { text: answer.text } : null;
  }

  /** All files. `sha` is the same as long as a file is. */
  async tree(
    repo: RepoRef,
    commit: string,
  ): Promise<{ files: { path: string; sha: string }[]; complete: boolean } | null> {
    const found = read(await this.#api.ask(`${repoPath(repo)}/git/trees/${commit}?recursive=1`), TreeSchema);
    if (!found) return null;
    const files = found.tree.filter(({ type }) => type === 'blob').map(({ path, sha }) => ({ path, sha }));
    return { files, complete: !found.truncated };
  }

  /**
   * Everything since then that changed the main branch: a push, a pull request, also a branch that was taken away, and
   * whatever GitHub adds one day. Only the making of a branch has no commit before it. Newest first.
   */
  async pushes(repo: RepoRef, branch: string, since: number): Promise<NonNullable<Look['pushes']> | null> {
    const list: { before: string; at: number }[] = [];
    let after: string | null = null;
    for (let page = 0; page < MOST_PAGES; page++) {
      const query = new URLSearchParams({
        ref: `refs/heads/${branch}`,
        ...{ time_period: 'month', per_page: '100' },
        ...(after ? { after } : {}),
      });
      const answer = await this.#api.ask(`${repoPath(repo)}/activity?${query}`);
      const found = read(answer, PushesSchema)?.map(({ before, timestamp }) => ({
        before,
        at: Date.parse(timestamp),
      }));
      if (!found || found.some(({ at, before }) => Number.isNaN(at) || !COMMIT.test(before))) return null;
      list.push(...found.filter(({ at, before }) => at > since && !NO_COMMIT.test(before)));
      after = nextPage(answer);
      if (after === null || found.some(({ at }) => at <= since)) return { list, complete: true };
    }
    return { list, complete: false };
  }
}

type Answer = BoundedResponse | 'unreadable' | null;

/** The address itself is not used, only the mark in it. */
function nextPage(answer: Answer): string | null {
  const link = answer && answer !== 'unreadable' ? (answer.headers.get('link') ?? '') : '';
  return (
    /<[^<>]*[?&]after=([\w%=-]{1,300})[^<>]*>;\s*rel="next"/.exec(link)?.[1]?.replace(/%3D/gi, '=') ?? null
  );
}

function read<T>(answer: Answer, schema: z.ZodType<T>): T | null {
  if (!answer || answer === 'unreadable' || answer.status !== 200) return null;
  try {
    return schema.safeParse(parseJson(answer.text)).data ?? null;
  } catch {
    return null;
  }
}
