import type { GitHubReader } from '@invitedhands/github';
import { CommitSchema, OwnerSchema, type RepoRef, RepoRefSchema, repoKey } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Context } from './context.ts';
import { CliError, EXIT } from './errors.ts';

/**
 * GitHub with the login that is on this computer already. The program `gh` by GitHub holds that login. We only give it
 * requests, and never ask it for the key, which it would print. Nothing here is reached by an assistant.
 */

/** Runs `gh` with these arguments. Never through a shell, and it cannot ask anything. */
export type Gh = (args: readonly string[], input: string) => Promise<{ code: number | null; out: string }>;

/**
 * GitHub took a request for a project and said no: the person is blocked there, or the project takes nothing from
 * outside. That is an answer of the project, and not about this login or about how often somebody asks.
 */
export class RefusedThere extends CliError {}
const NOT_THE_PROJECT = /rate limit|not accessible by|scope|OAuth App|\bSAML\b|\bSSO\b/i;

interface Answer {
  status: number;
  headers: Headers;
  text: string;
}

const refuse = (why: string): never => {
  throw new CliError(EXIT.network, why);
};

/** What we need to know about the time at GitHub, about pauses, and about what this login may see. */
const HEADERS = ['date', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-oauth-scopes'];
/** The code with which `gh` ends when it has no login. Then it has sent nothing. */
const NO_LOGIN = 4;

/** What `gh` prints with `--include`: the first line, the headers, and what came. Null when it is no answer by GitHub. */
export function answerIn(out: string): { status: number; head: string; text: string } | null {
  const [, status, head = '', text = ''] =
    /^HTTP\/[\d.]+ (\d{3})[^\n]*\n((?:[^\r\n]+\r?\n)*)\r?\n([\s\S]*)$/.exec(out) ?? [];
  return status === undefined ? null : { status: Number(status), head, text };
}

/** One request. The text goes through the input, because an argument can be seen by others. Null: no answer. */
export async function throughGh(
  gh: Gh,
  method: string,
  path: string,
  body: string | null,
  version = '2022-11-28',
): Promise<Answer | 'not_signed_in' | null> {
  const { code, out } = await gh(
    [
      ...['api', '--hostname', 'github.com', '--include', '--method', method],
      ...['--header', 'Accept: application/vnd.github+json'],
      ...['--header', `X-GitHub-Api-Version: ${version}`],
      ...(body === null ? [] : ['--input', '-']),
      path,
    ],
    body ?? '',
  );
  // It ends with a problem for every answer that is not a success, and the first line says which one it was.
  const answer = answerIn(out);
  if (!answer) return code === NO_LOGIN ? 'not_signed_in' : null;
  const headers = new Headers();
  for (const name of HEADERS) {
    const value = new RegExp(`^${name}:[ \\t]*([ -~]*)`, 'im').exec(answer.head)?.[1];
    if (value) headers.set(name, value);
  }
  return { status: answer.status, headers, text: answer.text };
}

async function call(gh: Gh, method: string, path: string, body: string | null): Promise<Answer> {
  const answer = await throughGh(gh, method, path, body);
  return answer === null || answer === 'not_signed_in'
    ? refuse(
        'The program "gh" gave no answer from GitHub. It may not be signed in, or GitHub cannot be reached.',
      )
    : answer;
}

const AccountSchema = z.object({ login: OwnerSchema, id: z.int().positive() });
const CopySchema = z.object({
  name: z.string(),
  owner: z.object({ login: OwnerSchema }),
  fork: z.boolean(),
  parent: z.object({ full_name: z.string() }).nullish(),
  created_at: z.string(),
});
const ActionsSchema = z.object({ enabled: z.boolean() });
/** What this login may do there. Everybody may read (`pull`) a public project. */
const RightsSchema = z.object({ permissions: z.record(z.string(), z.boolean()).optional() });
/** The right to see to which organizations somebody belongs. `gh auth login` asks for it. */
const SEES_ORGANIZATIONS = /(?:^|[\s,])(?:read|write|admin):org(?:$|[\s,])/;
const PullSchema = z.object({
  number: z.int().positive(),
  node_id: z.string().min(1).max(200),
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  head: z.object({
    ref: z.string(),
    sha: CommitSchema,
    user: z.object({ login: z.string() }).nullable(),
    /** Null when the copy was deleted. */
    repo: z.object({ full_name: z.string() }).nullish(),
  }),
  base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) }),
});
export type OpenedPull = z.infer<typeof PullSchema>;

/** As `releaseBranch` names them. */
const OUR_BRANCH = /^ai-contribution\/issue-\d+-/;
const OURS = `query Ours($owner: String!, $name: String!, $states: [PullRequestState!], $after: String) {
  repository(owner: $owner, name: $name, followRenames: false) {
    pullRequests(first: 100, after: $after, states: $states, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { headRefName createdAt }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
const PullPageSchema = z.object({
  nodes: z.array(z.object({ headRefName: z.string(), createdAt: z.iso.datetime() })),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
});
const OursSchema = z.object({
  data: z.object({ repository: z.object({ pullRequests: PullPageSchema }) }),
});
/** Of 100 each. */
const MOST_PAGES = 20;

const MadeGistSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{20,40}$/),
  html_url: z.string().max(200),
  public: z.literal(false),
  owner: z.object({ login: OwnerSchema }),
});

/** What the pull request of this change would say and where it would go. */
export interface Expected {
  base: string;
  title: string;
  /** The board can word it in more than one way. */
  bodies: readonly string[];
}

/** GitHub stores line ends in its own way. */
const lines = (text: string | null): string => (text ?? '').replaceAll('\r\n', '\n').trimEnd();

export const saysTheSame = ({ title, body }: OpenedPull, expected: Expected): boolean =>
  lines(title) === lines(expected.title) && expected.bodies.some((one) => lines(one) === lines(body));

interface PullText {
  title: string;
  body: string;
  /** The branch in the copy. */
  branch: string;
  base: string;
}

export class SignedIn {
  readonly #gh: Gh;
  constructor(gh: Gh) {
    this.#gh = gh;
  }

  async #send(method: string, path: string, body: unknown): Promise<void> {
    const { status } = await call(this.#gh, method, path, JSON.stringify(body));
    if (status < 200 || status > 299) refuse(`GitHub refused a request (${status}).`);
  }

  async #ask<T>(schema: z.ZodType<T>, method: string, path: string, body: unknown = null): Promise<T | null> {
    const answer = await call(this.#gh, method, path, body === null ? null : JSON.stringify(body));
    const { status, headers, text } = answer;
    if (status === 404) return null;
    if (status === 401) return refuse('The program "gh" is not signed in at GitHub any more.');
    if (status < 200 || status > 299) {
      const why = `GitHub refused a request (${status}).`;
      const by_project =
        method === 'POST' &&
        path.startsWith('repos/') &&
        [403, 410, 422].includes(status) &&
        !(headers.has('retry-after') || NOT_THE_PROJECT.test(text));
      throw by_project ? new RefusedThere(EXIT.network, why) : new CliError(EXIT.network, why);
    }
    try {
      return schema.parse(JSON.parse(text));
    } catch {
      return refuse('GitHub gave an answer that this program does not understand.');
    }
  }

  async account(): Promise<z.infer<typeof AccountSchema>> {
    return (
      (await this.#ask(AccountSchema, 'GET', 'user')) ?? refuse('GitHub did not say whose login this is.')
    );
  }

  /** What GitHub says at this address. Null when there is no such thing. */
  ask(path: string): Promise<unknown> {
    return this.#ask(z.unknown(), 'GET', path.replace(/^\//, ''));
  }

  /** Whether something by this account is in the project already, as far as everybody can see. */
  async isKnownIn({ owner, name }: RepoRef, login: string): Promise<boolean> {
    const query = new URLSearchParams({ author: login, per_page: '1' });
    const commits = await this.#ask(z.array(z.unknown()), 'GET', `repos/${owner}/${name}/commits?${query}`);
    if (commits === null) return refuse('GitHub did not say who has worked on this project.');
    if (commits.length > 0) return true;
    const q = `repo:${owner}/${name} is:pr is:merged author:${login}`;
    const search = `search/issues?${new URLSearchParams({ q, per_page: '1' })}`;
    const found = await this.#ask(z.object({ total_count: z.int().min(0) }), 'GET', search);
    return found === null
      ? refuse('GitHub did not say who has worked on this project.')
      : found.total_count > 0;
  }

  /**
   * Whether the person has rights in the project or belongs to its organization. Null when GitHub does not say it. Without
   * the right to see that, "not found" can also mean yes.
   */
  async belongsTo({ owner, name }: RepoRef): Promise<boolean | null> {
    const project = await this.#ask(RightsSchema, 'GET', `repos/${owner}/${name}`);
    if (project === null) return refuse('The project is not there any more.');
    const { permissions } = project;
    if (!permissions) return null;
    if (Object.entries(permissions).some(([right, has]) => has && right !== 'pull')) return true;
    const { status, headers } = await call(this.#gh, 'GET', `user/memberships/orgs/${owner}`, null);
    if (status === 200) return true;
    return status === 404 && SEES_ORGANIZATIONS.test(headers.get('x-oauth-scopes') ?? '') ? false : null;
  }

  /** Creates one secret gist with this text. Returns its address, which has to be exactly of the form that GitHub uses. */
  async makeGist(login: string, file: string, text: string): Promise<string> {
    const made = await this.#ask(MadeGistSchema, 'POST', 'gists', {
      public: false,
      files: { [file]: { content: text } },
    });
    const address = made && `https://gist.github.com/${made.owner.login}/${made.id}`;
    if (made && address === made.html_url && made.owner.login.toLowerCase() === login.toLowerCase())
      return address;
    return refuse('GitHub did not say that the gist is there.');
  }

  /** Reads a project exactly like the service does, but asks GitHub from here. */
  async reader(): Promise<GitHubReader> {
    const { GraphqlGitHub } = await import('@invitedhands/github');
    return new GraphqlGitHub({
      // `gh` adds the login itself, and nothing of these requests but their text is used.
      token: () => 'none',
      fetch: async (address, init) => {
        const { host, pathname } = new URL(String(address));
        if (host !== 'api.github.com' || pathname !== '/graphql' || typeof init?.body !== 'string')
          return refuse('This request is not made with your login.');
        const { status, text } = await call(this.#gh, 'POST', 'graphql', init.body);
        return new Response(text, { status });
      },
    });
  }

  async #copyNamed(repo: RepoRef, login: string, name: string): Promise<z.infer<typeof CopySchema> | null> {
    if (!RepoRefSchema.safeParse({ owner: login, name }).success) return null;
    const found = await this.#ask(CopySchema, 'GET', `repos/${login}/${name}`);
    // Something else of this person can have the same name.
    const right =
      found?.fork === true &&
      found.name.toLowerCase() === name.toLowerCase() &&
      found.owner.login.toLowerCase() === login.toLowerCase() &&
      found.parent?.full_name.toLowerCase() === repoKey(repo);
    return right ? found : null;
  }

  /** The person's own copy of a project. An account can have only one, so one that is there already has to be used. */
  async copyOf(repo: RepoRef, login: string, now: number, sleep: Sleep): Promise<Copy> {
    const there = await this.#copyNamed(repo, login, repo.name);
    if (there) return { login, name: there.name, ours: false };
    const made = await this.#ask(CopySchema, 'POST', `repos/${repo.owner}/${repo.name}/forks`, {
      default_branch_only: true,
    });
    if (made === null) throw new RefusedThere(EXIT.network, NO_COPY);
    // GitHub needs a moment until it is there.
    for (let tries = 0; tries < COPY_TRIES; tries++) {
      const copy = await this.#copyNamed(repo, login, made.name);
      // It can also be an older one with another name.
      if (copy)
        return { login, name: copy.name, ours: Math.abs(now - Date.parse(copy.created_at)) < JUST_NOW };
      await sleep(3000);
    }
    return refuse(NO_COPY);
  }

  /**
   * A push could start automatic programs in the copy, with the rights of the person's account, and what they do is up
   * to the files of the project. So they have to be off. We switch them off in a copy that we just made. In another one
   * the person may need them, so there it is up to them. Returns why nothing can be pushed there, or null.
   */
  async whyNoPush({ login, name, ours }: Copy): Promise<string | null> {
    const path = `repos/${login}/${name}/actions/permissions`;
    const off = async (): Promise<boolean> =>
      (await this.#ask(ActionsSchema, 'GET', path))?.enabled === false;
    if (await off()) return null;
    if (ours) {
      await this.#send('PUT', path, { enabled: false });
      if (await off()) return null;
    }
    return `automatic programs (GitHub Actions) are switched on in your copy ${login}/${name}, and the project could start something there. To switch them off, choose "Disable actions" here: https://github.com/${login}/${name}/settings/actions`;
  }

  /**
   * One of the same branch, open or closed. Then a second one is never made. Anybody can open one from that branch, so
   * all of them are looked through, and the one that fits `expected` best is taken. With it, one that goes into another
   * branch does not count.
   */
  async pullOf(
    repo: RepoRef,
    login: string,
    branch: string,
    expected?: Expected,
  ): Promise<OpenedPull | null> {
    const found: OpenedPull[] = [];
    for (let page = 1; page <= MOST_PAGES; page++) {
      const query = new URLSearchParams({
        head: `${login}:${branch}`,
        ...(expected ? { base: expected.base } : {}),
        ...{ state: 'all', per_page: '100', page: `${page}` },
      });
      const path = `repos/${repo.owner}/${repo.name}/pulls?${query}`;
      const some = (await this.#ask(z.array(PullSchema), 'GET', path)) ?? [];
      found.push(...some);
      if (some.length < 100) break;
    }
    const mine = login.toLowerCase();
    const fits = (pull: OpenedPull): number => {
      if (pull.head.repo?.full_name.split('/')[0]?.toLowerCase() !== mine) return 0;
      return expected && saysTheSame(pull, expected) ? 2 : 1;
    };
    const [best] = found
      .filter(
        ({ head, base }) =>
          head.ref === branch &&
          head.user?.login.toLowerCase() === mine &&
          (!expected || base.ref === expected.base),
      )
      .sort((one, other) => fits(other) - fits(one));
    return best ?? null;
  }

  /**
   * How many pull requests of a project come from this program, whoever opened them. It stops at `enough`. The search
   * of GitHub would be shorter, but it lags behind.
   */
  async countOurs(
    { owner, name }: RepoRef,
    { open, since }: { open: boolean; since: number },
    enough: number,
  ): Promise<number> {
    const states = open ? ['OPEN'] : ['OPEN', 'CLOSED', 'MERGED'];
    let found = 0;
    let after: string | null = null;
    for (let page = 0; page < MOST_PAGES; page++) {
      const variables: Record<string, unknown> = { owner, name, states, after };
      const answer = await this.#ask(OursSchema, 'POST', 'graphql', { query: OURS, variables });
      if (!answer) break;
      const { nodes, pageInfo } = answer.data.repository.pullRequests;
      const recent = nodes.filter(({ createdAt }) => Date.parse(createdAt) > since);
      found += recent.filter(({ headRefName }) => OUR_BRANCH.test(headRefName)).length;
      if (found >= enough || recent.length < nodes.length || !pageInfo.hasNextPage) return found;
      after = pageInfo.endCursor;
    }
    return refuse('The pull requests of this project could not be counted, so you have to open it yourself.');
  }

  /** Nobody from the project may change the branch afterwards, because it is in the account of the person. */
  async openPull(repo: RepoRef, login: string, copy: string, text: PullText): Promise<OpenedPull> {
    const { title, body, base, branch } = text;
    const opened = await this.#ask(PullSchema, 'POST', `repos/${repo.owner}/${repo.name}/pulls`, {
      ...{ title, body, base, head: `${login}:${branch}`, head_repo: copy },
      ...{ maintainer_can_modify: false, draft: false },
    });
    if (opened === null) throw new RefusedThere(EXIT.network, 'GitHub did not open the pull request.');
    return opened;
  }

  /** Then comments send no mail. Whether the login may do that is not documented, so a no is no problem. */
  async silence({ node_id }: OpenedPull): Promise<boolean> {
    const query =
      'mutation($id: ID!) { updateSubscription(input: {subscribableId: $id, state: IGNORED}) { subscribable { viewerSubscription } } }';
    const schema = z.object({
      data: z.object({
        updateSubscription: z.object({ subscribable: z.object({ viewerSubscription: z.string() }) }),
      }),
    });
    try {
      const answer = await this.#ask(schema, 'POST', 'graphql', { query, variables: { id: node_id } });
      return answer?.data.updateSubscription.subscribable.viewerSubscription === 'IGNORED';
    } catch {
      return false;
    }
  }
}

const NO_COPY = 'GitHub made no copy of the project in your account.';
type Sleep = (ms: number) => Promise<unknown>;
const COPY_TRIES = 20;
/** Clocks can differ. When they differ more, the copy counts as an older one, and that only costs a question. */
const JUST_NOW = 10 * 60 * 1000;

export interface Copy {
  login: string;
  name: string;
  /** Made by this program a moment ago. */
  ours: boolean;
}

export function signedIn(ctx: Context): SignedIn {
  const { gh } = ctx.deps;
  if (gh) return new SignedIn(gh);
  throw new CliError(EXIT.setup, 'The program "gh" by GitHub is not on this computer.');
}

/** Null when `gh` is signed in as the person who is connected here. */
export const wrongAccount = (account: { login: string }, login: string): string | null =>
  account.login.toLowerCase() === login.toLowerCase()
    ? null
    : `The program "gh" is signed in as ${account.login}, but this computer is connected as ${login}.`;

/** Whether pull requests could be opened with the login of `gh`, asked before there is one. Changes nothing. */
export const whyNoLogin = async (ctx: Context, login: string): Promise<string | null> =>
  wrongAccount(await signedIn(ctx).account(), login);
