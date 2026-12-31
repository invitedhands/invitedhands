import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Step } from '../../src/background/entry.ts';
import type { System } from '../../src/background/timer.ts';
import type { Deps } from '../../src/context.ts';
import type { AgentAdapter } from '../../src/contracts.ts';
import type { Gh } from '../../src/github-login.ts';
import { asGitHubSends } from './graphql-answer.ts';
import {
  type Answer,
  fakeAdapter,
  installAgent,
  Person,
  type PersonOptions,
  REPO,
  type Session,
  type World,
} from './helpers.ts';
import { type Copies, copiesOf, publicGitHub, withGitHub } from './public-github.ts';

/** Stand-ins for the timer of the computer and for GitHub's own program `gh`. The real ones are never started. */

/** Knows the words of all three systems, so that the tests are the same everywhere. */
export class FakeTimer implements System {
  readonly steps: string[] = [];
  readonly node = process.execPath;
  readonly script = '/opt/invitedhands/cli.js';
  readonly uid = 1000;
  /** What the timer started, with what it said. */
  readonly started: Session[] = [];
  known = false;
  busy = false;
  battery = false;
  /** What Linux says about the connection: "u 4" is probably free, "u 3" probably costs money. */
  metered = 'u 4';
  /** On battery the timer of the system does nothing and says nothing. */
  asleep = false;
  /** How a person's terminal differs from what the timer knows. */
  over: Partial<Deps> = {};
  person: Person | null = null;

  isBusy = async (): Promise<boolean> => this.busy;

  run = async ({ file, args }: Step): Promise<{ code: number | null; out: string }> => {
    const words = args.join(' ');
    this.steps.push(words);
    const ok = { code: 0, out: '' };
    if (file === this.node) {
      const { code, text } = await this.start(args.slice(1));
      return { code, out: text };
    }
    if (words.endsWith(' Metered')) return { code: 0, out: `${this.metered}\n` };
    if (/pmset|batt/.test(words))
      return { code: 0, out: this.battery ? "drawing from 'Battery Power'" : 'AC' };
    if (/\benable\b|^bootstrap|^\/Create/.test(words)) this.known = true;
    else if (/\bdisable\b|^bootout|^\/Delete/.test(words)) this.known = false;
    else if (/is-active|^print .*\/invitedhands$|^\/Query/.test(words))
      return { code: this.known ? 0 : 1, out: '' };
    else if (/ start |^kickstart|^\/Run/.test(words) && !this.asleep) this.started.push(await this.start([]));
    return ok;
  };

  /** What the entry starts. Nobody sits in front of it. */
  start(rest: string[] = []): Promise<Session> {
    assert.ok(this.person);
    const args = rest[0] === 'background' ? rest : ['background', ...rest];
    return this.person.run(args, [], false, this.over);
  }
}

/** An assistant that may work without anybody, with the only login for which that is allowed today. */
export const free = (over: Partial<AgentAdapter> = {}): AgentAdapter => {
  const adapter = fakeAdapter({
    authStatus: async () => ({ state: 'signed_in', method: 'api_key' }),
    ...over,
  });
  const support = {
    ...adapter.support,
    unattended: 'untested_live',
    unattended_logins: ['api_key'],
  } as const;
  return { ...adapter, support };
};

export interface Helper {
  person: Person;
  timer: FakeTimer;
}

/** Somebody whose computer could help by itself. Nothing is switched on. */
export function helper(t: TestContext, world: World, login = 'grace', options: PersonOptions = {}): Helper {
  const timer = new FakeTimer();
  const person = new Person(t, login, {
    ...{ fetch: withGitHub(world), now: () => world.now },
    ...options,
    runner: { adapters: async () => [free()], ...options.runner },
    deps: { system: timer, sleep: () => new Promise((resolve) => setImmediate(resolve)), ...options.deps },
  });
  timer.person = person;
  installAgent(person.home);
  return { person, timer };
}

export const YES_BY_ITSELF: Answer = [
  /Should this computer help by itself\?/,
  { pick: /Yes, help by itself/ },
];
export const ANY: Answer = [/Which projects may it help\?/, { pick: /Any project/ }];
export const MY_LOGIN: Answer = [
  /May it open pull requests with your GitHub login\?/,
  { pick: /Yes, open them/ },
];

const FOR_OTHERS = /May your account also open finished changes that somebody else wrote\?/;
export const OTHERS_TOO: Answer = [FOR_OTHERS, { pick: /Yes, those too/ }];
export const ONLY_MINE: Answer = [FOR_OTHERS, { pick: /No, only what my own AI wrote/ }];

// ---------------------------------------------------------------- gh

export interface Request {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

/** One account at GitHub with its copies. Projects and issues come from the fake GitHub of the board. */
export class FakeGh {
  readonly requests: Request[] = [];
  readonly #world: World;
  account = { login: 'author', id: 4711 };
  signedIn = true;
  /** The copies of this account, by their names. */
  readonly copies: Copies;
  readonly pulls: Record<string, unknown>[] = [];
  /** What the project had before, the newest first. Only counted. */
  before: { headRefName: string; createdAt: string; open: boolean }[] = [];
  /** Accounts that had something merged in the project. */
  readonly known = new Set<string>();
  /** What this account may do in the project of somebody else, besides reading it. */
  rights: ('admin' | 'maintain' | 'push' | 'triage')[] = [];
  /** Whether it belongs to the organization `acme`. */
  member = false;
  /** What its login may see. These are the ones of `gh auth login`. */
  scopes = 'gist, read:org, repo';
  /** What a project answers that takes no copy or no pull request of this account. */
  refuses: { part: 'forks' | 'pulls'; status: number; message: string } | null = null;
  /** GitHub does not document which rights this needs. */
  maySilence = true;
  silenced: string[] = [];
  /** Changes what GitHub says after it created a gist. */
  afterGist: (made: Record<string, unknown>) => [number, unknown] = (made) => [201, made];
  /** The commit that the last push brought. */
  pushed = 'd'.repeat(40);
  /** What GitHub says a commit holds on top of another one. Nothing until a test says it. */
  holds: unknown = null;

  constructor(world: World) {
    this.#world = world;
    this.copies = copiesOf(world);
  }

  run: Gh = async (args, input) => {
    assert.equal(args[0], 'api', `only requests are allowed: ${args.join(' ')}`);
    assert.ok(!args.join(' ').includes('token'));
    const method = args[args.indexOf('--method') + 1]!;
    const path = args.at(-1)!;
    const body = args.includes('--input') ? (JSON.parse(input) as Record<string, unknown>) : null;
    this.requests.push({ method, path, body });
    const [status, answer] = this.signedIn
      ? await this.#answer(method, path, body)
      : [401, { message: 'no' }];
    const text = `HTTP/2.0 ${status} X\r\nContent-Type: application/json\r\nX-Oauth-Scopes: ${this.scopes}\r\n\r\n${JSON.stringify(answer)}`;
    return { code: status < 300 ? 0 : 1, out: text };
  };

  sent = (method: string, part: string): Request[] =>
    this.requests.filter((request) => request.method === method && request.path.includes(part));

  async #answer(method: string, path: string, body: Request['body']): Promise<[number, unknown]> {
    const { login } = this.account;
    if (path === 'user') return [200, { ...this.account, email: 'secret@example.invalid' }];
    if (path === 'graphql') return this.#graphql(body!);
    if (path === 'gists') return this.#gist(method, body!);
    if (path === 'user/memberships/orgs/acme')
      return this.member ? [200, { state: 'active', role: 'member' }] : [404, { message: 'Not Found' }];
    if (/^(?:gists|user)\//.test(path)) {
      const answer = await this.#world.fetch(`https://api.github.com/${path}`);
      return [answer.status, answer.ok ? await answer.json() : {}];
    }
    const query = new URLSearchParams(path.split('?')[1]);
    if (path.startsWith('search/')) {
      const [, author] = / author:(\S+)$/.exec(query.get('q')!)!;
      return [200, { total_count: this.known.has(author!) ? 1 : 0 }];
    }
    const [, owner, name, ...rest] = path.split(/[/?]/);
    const { refuses } = this;
    if (method === 'POST' && refuses && refuses.part === rest[0])
      return [refuses.status, { message: refuses.message }];
    if (rest[0] === 'commits') return [200, []];
    if (rest[0] === 'compare') return this.holds ? [200, this.holds] : [404, { message: 'Not Found' }];
    if (method === 'POST' && rest[0] === 'forks') {
      this.copies.set(name!, {
        ...{ actions: true, parent: `${owner}/${name}` },
        created_at: new Date(this.#world.now).toISOString(),
      });
      return [202, this.#copy(name!)];
    }
    if (rest[0] === 'pulls') return this.#pulls(method, `${owner}/${name}`, body);
    const copy = owner === login ? this.copies.get(name!) : undefined;
    if (!copy) return owner === login ? [404, { message: 'Not Found' }] : this.#project(path);
    if (rest[0] === 'actions') {
      if (method === 'PUT') copy.actions = body!.enabled === true;
      return method === 'PUT' ? [204, ''] : [200, { enabled: copy.actions }];
    }
    return [200, this.#copy(name!)];
  }

  /** Somebody else's project, as this account sees it. */
  #project(path: string): [number, unknown] {
    const [status, facts] = publicGitHub(this.#world.github, `/${path}`);
    const whole = path.split('/').length === 3 && status === 200;
    if (!whole) return [status, facts];
    const all = ['admin', 'maintain', 'push', 'triage'] as const;
    const rights = Object.fromEntries(all.map((one) => [one, this.rights.includes(one)]));
    return [status, { ...(facts as object), permissions: { ...rights, pull: true } }];
  }

  #gist(method: string, body: Record<string, unknown>): [number, unknown] {
    assert.equal(method, 'POST');
    const [[, file] = []] = Object.entries(body.files as Record<string, { content: string }>);
    const id = 'e'.repeat(31) + this.#world.github.gists.size.toString(16);
    this.#world.github.gists.set(id, { owner: this.account.login, text: file!.content });
    const html_url = `https://gist.github.com/${this.account.login}/${id}`;
    return this.afterGist({ id, html_url, public: body.public, owner: { ...this.account } });
  }

  #copy(name: string): unknown {
    const { created_at, parent } = this.copies.get(name)!;
    return {
      name,
      created_at,
      fork: true,
      owner: { login: this.account.login },
      parent: { full_name: parent },
    };
  }

  #pulls(method: string, repo: string, body: Request['body']): [number, unknown] {
    if (method === 'GET') return [200, this.pulls];
    const [login, ref] = String(body!.head).split(':');
    const pull = {
      ...{ number: 77, node_id: 'PR_77', state: 'open', title: body!.title, body: body!.body },
      head: { ref, sha: this.pushed, user: { login }, repo: { full_name: `${login}/${body!.head_repo}` } },
      base: { ref: body!.base, repo: { full_name: repo } },
    };
    this.pulls.push(pull);
    // The service looks for it as well.
    this.#world.github.repo(REPO).pulls.set(77, {
      ...{ number: 77, state: 'open', author: login!, head_ref: ref!, head_commit: this.pushed },
      ...{ head_owner: login!, base_ref: 'main' },
    });
    return [201, pull];
  }

  #counted({ states, after }: Record<string, unknown>): unknown {
    const all = this.before.filter(({ open }) => open || (states as string[]).includes('MERGED'));
    const end = Number(after ?? 0) + 100;
    const pageInfo = { hasNextPage: end < all.length, endCursor: String(end) };
    return { pullRequests: { nodes: all.slice(end - 100, end), pageInfo } };
  }

  async #graphql(body: Record<string, unknown>): Promise<[number, unknown]> {
    const query = String(body.query);
    const variables = body.variables as Record<string, string | number>;
    if (query.startsWith('mutation')) {
      assert.match(query, /updateSubscription.*state: IGNORED/);
      if (!this.maySilence) return [200, { data: null, errors: [{ type: 'INSUFFICIENT_SCOPES' }] }];
      this.silenced.push(String(variables.id));
      const viewerSubscription = 'IGNORED';
      return [200, { data: { updateSubscription: { subscribable: { viewerSubscription } } } }];
    }
    if (query.startsWith('query Ours')) return [200, { data: { repository: this.#counted(variables) } }];
    return [200, { data: { repository: await asGitHubSends(this.#world.github, variables) } }];
  }
}
