import assert from 'node:assert/strict';
import type { Gh } from '../../src/github-login.ts';
import { SETUP } from './plan-example.ts';

/** The issues of one made-up project, as GitHub's own interface shows them. Nothing here reaches the real GitHub. */

export const TOKEN = `github_pat_${'A1b2C3d4'.repeat(6)}`;

export interface FakeIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  /** What GitHub displays. Only handed out to a program that asks for it. */
  body_html?: string;
  state: 'open' | 'closed';
  created_at: number;
  labels: string[];
  by: string;
  parts: number[];
  blocked_by: number[];
  pull_request?: object;
}

/** What happens to one change instead of the usual. `lost`: it is done, and the answer never arrives. */
type Trouble = 'lost' | 'broken' | 'too_fast' | 'refused';

export class FakeIssues {
  readonly repo = 'acme/queue';
  /** Our clock. GitHub's is three seconds ahead, as two clocks never agree. */
  now = Date.UTC(2026, 6, 24, 12);
  login = 'mona';
  /** The setup on the main branch. */
  setup: string | null = SETUP;
  readonly issues: FakeIssue[] = [];
  readonly labels = new Map<string, string>();
  readonly writes: { path: string; at: number; body: Record<string, unknown> }[] = [];
  readonly requests: { url: string; authorization: string | null; redirect: string | undefined }[] = [];
  /** By the number of the change, starting with 1. */
  readonly trouble = new Map<number, Trouble>();
  settings = { private: false, archived: false, has_issues: true, permissions: { push: true, triage: true } };
  /** Called with every change that was done, for somebody else who works on GitHub at the same time. */
  after: (count: number) => void = () => undefined;
  #next = 41;
  #busy = false;

  constructor() {
    this.open('Rewrite the queue', 'It is slow.', { number: 40, by: 'mona' });
  }

  readonly sleep = async (ms: number): Promise<void> => {
    this.now += ms;
  };

  open(title: string, body: string, over: Partial<FakeIssue> = {}): FakeIssue {
    const number = over.number ?? this.#next++;
    const issue: FakeIssue = {
      ...{ id: 9000 + number, number, title, body, state: 'open', labels: [], by: this.login },
      ...{ created_at: Math.floor(this.#clock / 1000) * 1000, parts: [], blocked_by: [] },
      ...over,
    };
    this.issues.push(issue);
    return issue;
  }

  get #clock(): number {
    return this.now + 3_000;
  }

  /** The issues that were created here, in this order. */
  get created(): FakeIssue[] {
    return this.issues.filter(({ number }) => number > 40);
  }

  issue(number: number): FakeIssue {
    return this.issues.find((item) => item.number === number)!;
  }

  /** What was asked through `gh`. */
  readonly through_gh: { method: string; path: string }[] = [];
  /** Whether that program has a login. */
  gh_signed_in = true;

  /** The stand-in for the program `gh`, which holds the login of the same account. The real one is never started. */
  readonly gh: Gh = async (args, input) => {
    const method = args[args.indexOf('--method') + 1]!;
    const path = args.at(-1)!;
    assert.deepEqual(args.slice(0, 4), ['api', '--hostname', 'github.com', '--include']);
    assert.ok(!args.some((arg) => /^(?:-[fFqtH]|--(?:raw-)?field)$|token/.test(arg)), args.join(' '));
    assert.equal(args.includes('--input'), method === 'POST', 'a text goes through the input');
    this.through_gh.push({ method, path });
    if (!this.gh_signed_in) return { code: 4, out: '' };
    const init = { method, headers: { authorization: `Bearer ${TOKEN}` }, ...(input ? { body: input } : {}) };
    const answer = await this.fetch(new URL(path, 'https://api.github.com'), init).catch((error: unknown) => {
      if (error instanceof TypeError) return null;
      throw error;
    });
    if (answer === null) return { code: 1, out: '' };
    const head = [...answer.headers].map(([name, value]) => `${name}: ${value}\r\n`).join('');
    const out = `HTTP/2.0 ${answer.status} X\r\n${head}\r\n${await answer.text()}`;
    return { code: answer.ok ? 0 : 1, out };
  };

  readonly fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.github.com', 'nothing else is asked');
    assert.equal(this.#busy, false, 'one request at a time');
    const headers = new Headers(init.headers);
    const authorization = headers.get('authorization');
    this.requests.push({ url: url.href, authorization, redirect: init.redirect });
    this.#busy = true;
    this.now += 200;
    try {
      return init.method === 'POST'
        ? this.#change(url, JSON.parse(String(init.body)), authorization)
        : this.#read(url, authorization, headers.get('accept') === 'application/vnd.github.full+json');
    } finally {
      this.#busy = false;
    }
  };

  #answer(status: number, data: unknown, headers: Record<string, string> = {}): Response {
    return Response.json(data, {
      status,
      headers: { date: new Date(this.#clock).toUTCString(), ...headers },
    });
  }

  #shown(issue: FakeIssue, full = false): object {
    const { by, parts, blocked_by, labels, created_at, body_html, ...rest } = issue;
    return {
      ...rest,
      ...(full && body_html ? { body_html } : {}),
      user: { login: by },
      created_at: new Date(created_at).toISOString(),
      labels: labels.map((name) => ({ name })),
    };
  }

  #read(url: URL, authorization: string | null, full: boolean): Response {
    const path = url.pathname;
    const known = authorization === null || authorization === `Bearer ${TOKEN}`;
    if (!known) return this.#answer(401, { message: 'Bad credentials' });
    if (path === '/user')
      return authorization ? this.#answer(200, { login: this.login }) : this.#answer(401, {});
    const base = `/repos/${this.repo}`;
    if (path === base) return this.#answer(200, { full_name: this.repo, ...this.settings });
    assert.ok(path.startsWith(`${base}/`), path);
    const [kind, name = '', ...rest] = path
      .slice(base.length + 1)
      .split('/')
      .map(decodeURIComponent);
    if (kind === 'contents')
      return this.setup === null
        ? this.#answer(404, { message: 'Not Found' })
        : this.#answer(200, { encoding: 'base64', content: Buffer.from(this.setup).toString('base64') });
    if (kind === 'labels')
      return this.labels.has(name)
        ? this.#answer(200, { name })
        : this.#answer(404, { message: 'Not Found' });
    if (name === '' && url.searchParams.get('per_page') === '1')
      return this.#answer(200, [this.#shown(this.issues.at(-1)!)]);
    if (name === '') {
      const since = Date.parse(url.searchParams.get('since')!);
      const mine = this.issues.filter(
        (issue) => issue.by === url.searchParams.get('creator') && issue.created_at >= since,
      );
      return this.#answer(200, mine.map((issue) => this.#shown(issue)).reverse());
    }
    const issue = this.issue(Number(name));
    if (!issue) return this.#answer(404, { message: 'Not Found' });
    if (rest.length === 0) return this.#answer(200, this.#shown(issue, full));
    const ids = rest[0] === 'sub_issues' ? issue.parts : issue.blocked_by;
    return this.#answer(
      200,
      ids.map((id) => this.#shown(this.issues.find((item) => item.id === id)!)),
    );
  }

  #change(url: URL, body: Record<string, unknown>, authorization: string | null): Response {
    assert.equal(authorization, `Bearer ${TOKEN}`);
    this.writes.push({ path: url.pathname, at: this.now, body });
    const count = this.writes.length;
    const trouble = this.trouble.get(count);
    if (trouble === 'broken') return this.#answer(502, '<html>');
    if (trouble === 'too_fast')
      return this.#answer(
        403,
        { message: 'You have exceeded a secondary rate limit' },
        { 'retry-after': '30' },
      );
    if (trouble === 'refused') return this.#answer(403, { message: `Resource not accessible by ${TOKEN}` });
    const done = this.#do(url.pathname.slice(`/repos/${this.repo}/`.length), body);
    this.after(count);
    if (trouble === 'lost') throw new TypeError('fetch failed');
    return this.#answer(201, done);
  }

  #do(path: string, body: Record<string, unknown>): object {
    const text = (name: string): string => String(body[name]);
    if (path === 'labels') {
      this.labels.set(text('name'), text('description'));
      return { name: text('name') };
    }
    if (path === 'issues') {
      const labels = (body.labels as string[] | undefined) ?? [];
      return this.#shown(this.open(text('title'), text('body'), { labels }));
    }
    const [, number, what, which] = path.split('/');
    const issue = this.issue(Number(number));
    if (what === 'sub_issues') issue.parts.push(Number(body.sub_issue_id));
    else if (what === 'dependencies' && which === 'blocked_by') issue.blocked_by.push(Number(body.issue_id));
    else assert.fail(`nobody may do this: ${path}`);
    return this.#shown(issue);
  }
}
