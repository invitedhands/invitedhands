import { POLICY_PATH, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { GitHubTime } from '../github-issue.ts';
import { FileSchema, fileText } from '../github-public.ts';
import { type BoundedResponse, HttpProblem, parseJson } from '../http.ts';
import type { PlanIssue } from './plan-editor.ts';

/**
 * The few things that this program does on GitHub for a maintainer who splits work: create an issue and connect issues.
 * One request at a time, with the pauses that GitHub asks for. It cannot label an existing issue, because a label is the
 * approval, and that is for a person on GitHub.
 */

export const API_VERSION = '2026-03-10';
/** GitHub: "wait at least one second between each request" that changes something. */
const BETWEEN_WRITES_MS = 1_100;
/** GitHub: without a time in the answer, "wait for at least one minute". */
const USUAL_WAIT_MS = 61_000;
/** Longer waits are for the person to decide. */
const LONGEST_WAIT_MS = 10 * 60_000;
const TRIES = 3;
const PER_PAGE = 100;
const MOST_PAGES = 5;

/** GitHub answered no, or did not answer to a question. Nothing was changed by this request. */
export class GitHubRefusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Something was sent and nobody knows whether GitHub did it. It must not be sent again before looking. */
export class Unclear extends Error {}

export class Stopped extends Error {}

export interface Made {
  number: number;
  /** Its other number, by which GitHub connects issues. */
  id: number;
}

/** How a request gets to GitHub with the rights of the maintainer: with a token for this one time, or through `gh`. */
export interface GitHubAccess {
  readonly by_token: boolean;
  /** Throws `HttpProblem` when there is no answer, and `GitHubRefusal` for what is not sent at all. */
  send(method: 'GET' | 'POST', path: string, body: string | null): Promise<BoundedResponse>;
  /** The person said yes to this plan with this account. */
  agreed(login: string): void;
  /** An earlier run made this one. */
  exists(issue: PlanIssue, made: Made): void;
  /** For a person, about an answer that was a no. `said`: what GitHub wrote. */
  why(status: number, said: string): string;
  /** Nothing can be sent afterwards. */
  drop(): void;
}

const IssueSchema = z
  .object({
    id: z.int().positive(),
    number: z.int().positive(),
    title: z.string(),
    body: z.string().nullish(),
    state: z.string(),
    locked: z.boolean().default(false),
    created_at: GitHubTime,
    labels: z.array(z.union([z.string(), z.object({ name: z.string().nullish() })])).default([]),
    pull_request: z.unknown().optional(),
  })
  .transform(({ labels, body, pull_request, ...issue }) => ({
    ...issue,
    body: body ?? '',
    is_pull_request: pull_request != null,
    labels: labels.map((label) => (typeof label === 'string' ? label : (label.name ?? ''))),
  }));
export type TrackedIssue = z.infer<typeof IssueSchema>;

const RepositorySchema = z.object({
  full_name: z.string(),
  private: z.boolean(),
  archived: z.boolean(),
  has_issues: z.boolean(),
  permissions: z.object({ push: z.boolean().default(false), triage: z.boolean().default(false) }).optional(),
});
type TrackedRepository = z.infer<typeof RepositorySchema>;

interface TrackerOptions {
  repo: RepoRef;
  access: GitHubAccess;
  now: () => number;
  /** Rejects when the person stops. */
  sleep: (ms: number) => Promise<void>;
  /** Called before every request that changes something. Throws `Stopped` when the person stopped. */
  before_write: () => void;
  tell: (line: string) => void;
}

interface Answer {
  status: number;
  headers: Headers;
  data: unknown;
}

export class IssueTracker {
  readonly #options: TrackerOptions;
  readonly #path: string;
  /** GitHub's clock minus ours. Its rules count with its own clock. */
  #ahead = 0;
  #lastWrite = Number.NEGATIVE_INFINITY;

  constructor(options: TrackerOptions) {
    this.#options = options;
    this.#path = `/repos/${encodeURIComponent(options.repo.owner)}/${encodeURIComponent(options.repo.name)}`;
  }

  /** The time at GitHub. */
  now(): number {
    return this.#options.now() + this.#ahead;
  }

  async #once(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    const { access, now } = this.#options;
    const answer = await access.send(method, path, body === undefined ? null : JSON.stringify(body));
    const date = Date.parse(answer.headers.get('date') ?? '');
    if (!Number.isNaN(date)) this.#ahead = date - now();
    let data: unknown = null;
    try {
      data = answer.text === '' ? null : parseJson(answer.text);
    } catch {
      if (answer.status < 300) throw new HttpProblem('not_json', 'the answer is not JSON');
    }
    return { status: answer.status, headers: answer.headers, data };
  }

  /** How long GitHub wants us to wait, or null when this is no question of time. */
  #waitFor({ status, headers, data }: Answer): number | null {
    if (status !== 403 && status !== 429) return null;
    const after = Number(headers.get('retry-after') ?? Number.NaN);
    if (Number.isFinite(after) && after >= 0) return after * 1000 + 1000;
    if (headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
      return Number.isFinite(reset) && reset > 0 ? Math.max(1000, reset - this.now() + 1000) : USUAL_WAIT_MS;
    }
    return status === 429 || /rate limit/i.test(messageIn(data)) ? USUAL_WAIT_MS : null;
  }

  async #wait(ms: number): Promise<void> {
    if (ms > LONGEST_WAIT_MS)
      throw new GitHubRefusal(
        429,
        `GitHub wants a pause of ${Math.ceil(ms / 60_000)} minutes. Run the same command again after that. It goes on where it stopped.`,
      );
    if (ms > 5_000) this.#options.tell(`GitHub wants a pause of ${Math.ceil(ms / 1000)} seconds.`);
    await this.#options.sleep(ms);
  }

  /** Reads may be repeated. */
  async #get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let answer: Answer;
      try {
        answer = await this.#once('GET', path);
      } catch (error) {
        if (!(error instanceof HttpProblem)) throw error;
        if (attempt >= TRIES || error.kind === 'too_large')
          throw new GitHubRefusal(0, `GitHub could not be read: ${error.message}.`);
        await this.#wait(attempt * 2_000);
        continue;
      }
      const pause = this.#waitFor(answer) ?? (answer.status >= 500 ? attempt * 2_000 : null);
      if (pause !== null && attempt < TRIES) {
        await this.#wait(pause);
        continue;
      }
      return this.#read(answer, schema);
    }
  }

  #refuse(status: number, data: unknown): GitHubRefusal {
    return new GitHubRefusal(status, this.#options.access.why(status, messageIn(data)));
  }

  #read<T>({ status, data }: Answer, schema: z.ZodType<T>): T {
    if (status < 200 || status > 299) throw this.#refuse(status, data);
    const parsed = schema.safeParse(data);
    if (parsed.success) return parsed.data;
    throw new GitHubRefusal(status, 'GitHub gave an answer that this version does not understand.');
  }

  /**
   * Sends a change once. Only a clear no, such as "too fast", may be followed by a second try, because then nothing
   * happened. Anything unclear ends the posting; the next one looks first.
   */
  async #post<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      this.#options.before_write();
      const early = this.#lastWrite + BETWEEN_WRITES_MS - this.#options.now();
      if (early > 0) await this.#options.sleep(early);
      this.#options.before_write();
      let answer: Answer;
      try {
        answer = await this.#once('POST', path, body);
      } catch (error) {
        if (error instanceof HttpProblem) throw new Unclear(error.message);
        throw error;
      } finally {
        this.#lastWrite = this.#options.now();
      }
      if (answer.status >= 500) throw new Unclear(`GitHub answered ${answer.status}`);
      const pause = this.#waitFor(answer);
      if (pause !== null && attempt < TRIES) {
        await this.#wait(pause);
        continue;
      }
      if (answer.status > 299) throw this.#refuse(answer.status, answer.data);
      const parsed = schema.safeParse(answer.data);
      if (parsed.success) return parsed.data;
      throw new Unclear('GitHub gave an answer that this version does not understand');
    }
  }

  async #all<T>(path: string, schema: z.ZodType<T>, pages = MOST_PAGES): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= pages; page++) {
      const separator = path.includes('?') ? '&' : '?';
      const more = await this.#get(
        `${path}${separator}per_page=${PER_PAGE}&page=${page}`,
        z.array(schema).max(PER_PAGE),
      );
      items.push(...more);
      if (more.length < PER_PAGE) break;
    }
    return items;
  }

  /** The account that all of this happens with. A company can have accounts with a line in the name. */
  async login(): Promise<string> {
    const login = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/);
    return (await this.#get('/user', z.object({ login }))).login;
  }

  repository(): Promise<TrackedRepository> {
    return this.#get(this.#path, RepositorySchema);
  }

  /** The policy as volunteers read it, on the main branch. Null when it is not there. */
  async policy(): Promise<string | null> {
    try {
      return fileText(await this.#get(`${this.#path}/contents/${POLICY_PATH}`, FileSchema));
    } catch (error) {
      if (error instanceof GitHubRefusal && error.status === 404) return null;
      throw error;
    }
  }

  /** The highest number that an issue or a pull request of this project has. */
  async lastNumber(): Promise<number> {
    const [last] = await this.#get(
      `${this.#path}/issues?state=all&sort=created&direction=desc&per_page=1`,
      z.array(IssueSchema),
    );
    return last?.number ?? 0;
  }

  issue(number: number): Promise<TrackedIssue> {
    return this.#get(`${this.#path}/issues/${number}`, IssueSchema);
  }

  /** What this account opened since then, in any state. */
  async openedBy(login: string, since: number): Promise<TrackedIssue[]> {
    const query = new URLSearchParams({
      ...{ creator: login, state: 'all', sort: 'created', direction: 'desc' },
      since: new Date(since).toISOString(),
    });
    const found = await this.#all(`${this.#path}/issues?${query}`, IssueSchema);
    return found.filter((issue) => !issue.is_pull_request && issue.created_at >= since);
  }

  /** `kind` says what sort of work it is. Whoever calls this makes sure that it is no approval. */
  create(title: string, body: string, kind: string | null): Promise<TrackedIssue> {
    const labels = kind === null ? {} : { labels: [kind] };
    return this.#post(`${this.#path}/issues`, { title, body, ...labels }, IssueSchema);
  }

  parts(parent: number): Promise<TrackedIssue[]> {
    return this.#all(`${this.#path}/issues/${parent}/sub_issues`, IssueSchema);
  }

  async addPart(parent: number, id: number): Promise<void> {
    await this.#post(`${this.#path}/issues/${parent}/sub_issues`, { sub_issue_id: id }, z.unknown());
  }

  blockers(number: number): Promise<TrackedIssue[]> {
    return this.#all(`${this.#path}/issues/${number}/dependencies/blocked_by`, IssueSchema);
  }

  async addBlocker(number: number, id: number): Promise<void> {
    await this.#post(`${this.#path}/issues/${number}/dependencies/blocked_by`, { issue_id: id }, z.unknown());
  }

  /** Makes sure that the project has a label with this name, which puts it on nothing. True when it is new. */
  async ensureLabel(name: string, description: string): Promise<boolean> {
    try {
      await this.#get(`${this.#path}/labels/${encodeURIComponent(name)}`, z.object({ name: z.string() }));
      return false;
    } catch (error) {
      if (!(error instanceof GitHubRefusal) || error.status !== 404) throw error;
    }
    await this.#post(`${this.#path}/labels`, { name, description, color: '1a7f37' }, z.unknown());
    return true;
  }
}

const messageIn = (data: unknown): string => {
  const message = (data as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : '';
};
