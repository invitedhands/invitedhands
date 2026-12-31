import { type GitHubReader, GraphqlGitHub, proofText } from '@invitedhands/github';
import { FakeGitHub } from '@invitedhands/github/fake';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import { Projects } from '../../src/consent.ts';
import type { DurableStorage, ObjectState, Row, SqlValue } from '../../src/driver.ts';
import type { StoreAnswer } from '../../src/port.ts';
import { PullRequests } from '../../src/pulls.ts';
import { createWorker, type Env, BoardObject as Real } from '../../src/worker.ts';
import { fixtureAccount, fixtureLogin } from '../login.ts';
import { type Answers, answersFor, madeUpFetch, SHAPES } from '../made-up-pull.ts';
import { BUSY_POLICY, LARGE_POLICY, LARGEST_POLICY } from '../policies.ts';

/**
 * The real Worker and the real Durable Object with two differences: GitHub is made up, and written rows are
 * counted. Repositories r0, r1, ... exist, each with the approved issues 1 to 3, and any from 5000 on. The repositories p0, p1, ... have the
 * pull request 7 instead, which waits for a check. s0, s1, ... are like r0, with the largest policy file.
 */

const HEAD = 'a'.repeat(40);

const HEAD_OF_PULL = 'e'.repeat(40);
const hasPull = (name: string): boolean => name.startsWith('p');
const policyOf = (name: string): string =>
  hasPull(name) ? `${LARGE_POLICY}checks: {}\n` : name.startsWith('s') ? LARGEST_POLICY : LARGE_POLICY;
const labelled = 1_790_000_000_000;

const reader = (env: Env): GitHubReader => ({
  async read(request) {
    if (!/^(?:acme|own\d+)$/.test(request.owner) || !/^[rsp]\d+$/.test(request.name)) return null;
    return {
      project_id: 1,
      repo: {
        owner: request.owner,
        name: request.name,
        is_public: true,
        is_archived: false,
        is_disabled: false,
        is_fork: false,
        accepts_outside_pull_requests: true,
        default_branch: 'main',
        head: HEAD,
        license_spdx: 'MIT',
        policy_text: request.owner === 'acme' ? policyOf(request.name) : BUSY_POLICY,
      },
      issue:
        request.issue === undefined || (request.issue > 3 && request.issue < 5000)
          ? null
          : {
              number: request.issue,
              state: 'open',
              locked: false,
              title: 'Write the guide',
              body: '## Acceptance criteria\n\n- There is a guide\n',
              author: 'reporter',
              author_trusted: false,
              assignees: [],
              labels: ['ai-contribution-welcome', 'documentation'],
              label_events: [
                { label: 'ai-contribution-welcome', actor: `maintainer-of-${request.owner}`, at: labelled },
              ],
              edited_at: null,
              edited_by: null,
              competing_pull_requests: [],
              truncated: false,
            },
      blobs: Object.fromEntries((request.blob_paths ?? []).map((path) => [path, null])),
      text_files: Object.fromEntries((request.text_files ?? []).map((path) => [path, null])),
      pull_request:
        request.pull_request === undefined || !hasPull(request.name)
          ? null
          : {
              number: request.pull_request,
              state: 'open',
              author: 'dana',
              head_ref: 'change',
              head_commit: HEAD_OF_PULL,
              head_owner: 'dana',
              base_ref: 'main',
            },
    };
  },
  async listIssues({ name }) {
    return { free: hasPull(name) ? [] : [1, 2, 3], taken: [], more_open: false };
  },
  async listPullRequests({ name }) {
    return hasPull(name) ? [7] : [];
  },
  async listOpenPullRequests() {
    return { pulls: [], next_from: null };
  },
  async pullRequestStates(_repo, numbers) {
    return numbers.map((number) => ({
      number,
      state: 'open',
      head_commit: HEAD_OF_PULL,
      title: 'Improve it',
      base_ref: 'main',
      account: null,
      closed_by_opener: false,
    }));
  },
  async readPullRequest(ref, wanted) {
    const github = new FakeGitHub();
    github.addRepo({ owner: ref.owner, name: ref.name, head: HEAD });
    await github.addPullRequest(ref, {
      number: 7,
      head_commit: HEAD_OF_PULL,
      merge_base: HEAD,
      author: { login: 'dana', is_bot: false },
      before: { 'docs/guide.md': 'one\n' },
      after: { 'docs/guide.md': `${ref.name}\n` },
      snapshot: {
        title: 'Improve the guide',
        labels: ['ai-check-welcome'],
        label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: labelled }],
      },
    });
    return github.readPullRequest(ref, wanted);
  },
  goalParts: async () => null,
  pullRequestsFrom: async () => [],
  approvalFacts: async () => null,
  findProjects: async () => ({ projects: [], next_from: null }),
  changedFiles: async () => [],
  readAccounts: async (logins) =>
    logins.map((login) => ({ login, id: fixtureAccount(login), since: '2020-01-01T00:00:00Z' })),
  readPast: async (login) => ({
    id: fixtureAccount(login),
    since: Date.UTC(2020, 0, 1),
    merged: ['old-tools', 'old-books'].map((owner) => ({ owner, name: 'atlas' })),
  }),
  readProjects: async (repos) =>
    repos.map((repo) => ({
      repo,
      first_star: Date.UTC(2020, 0, 1),
      authors: Array.from({ length: 10 }, () => Date.UTC(2020, 0, 1)),
    })),
  // The gist id is the device id, so every device can prove one account that is made from it.
  async readGist(id) {
    const owner = fixtureLogin(`dev_${id}`);
    return {
      owner,
      owner_id: fixtureAccount(owner),
      version: 'a'.repeat(40),
      text: proofText(`dev_${id}`, env.BOARD_ORIGIN),
    };
  },
});

const DIFFERENT = 8;
const prepared = new Map<string, Map<string, Answers>>();

/** Everything a claim does to read a pull request and turn it into a task, with the real reader, and nothing else. */
async function readPulls(env: Env, shape: string, times: number): Promise<void> {
  let answers = prepared.get(shape);
  if (!answers) {
    answers = new Map();
    const [, sides, text] = SHAPES[shape]!;
    for (let i = 0; i < DIFFERENT; i++)
      answers.set(`p${i}`, await answersFor(`p${i}`, sides(i), labelled, text));
    prepared.set(shape, answers);
  }
  const real = new GraphqlGitHub({ token: () => 'unused', fetch: madeUpFetch(answers) });
  const github: GitHubReader = {
    ...reader(env),
    readPullRequest: (ref, wanted) => real.readPullRequest(ref, wanted),
  };
  const pulls = new PullRequests(github, new Projects(github, new FakePublicIssues()), { simulated: false });
  for (let i = 0; i < times; i++) {
    const name = `p${i % DIFFERENT}`;
    const result = await pulls.assess({
      repo: `acme/${name}`,
      owner: 'acme',
      name,
      number: 7,
      labelled: true,
      known: null,
      standing: null,
      asked_by: null,
    });
    if (!result || 'reasons' in result) throw new Error(`cannot be checked: ${result?.reasons}`);
  }
}

const rows = { read: 0, written: 0 };

type Storage = DurableStorage & { kv: { get(key: string): unknown; put(key: string, value: unknown): void } };
type State = [table: string, rows: Row[]][];

/**
 * Older states, which the runtime does not have on one's own computer. A state is a copy of all rows, and it comes back
 * when the object starts the next time, as at Cloudflare. Which of them belongs to a time is made up: the first one.
 */
class MadeUpStates {
  readonly #storage: Storage;
  constructor(storage: Storage) {
    this.#storage = storage;
    const next = storage.kv.get('next');
    storage.kv.put('next', '');
    if (next) this.#bringBack(storage.kv.get(String(next)) as State);
  }

  #all(sql: string, ...params: SqlValue[]): Row[] {
    return this.#storage.sql.exec(sql, ...params).toArray();
  }

  remember(name: string): string {
    const tables = this.#all(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
    );
    const state: State = tables.map(({ name }) => [String(name), this.#all(`SELECT * FROM ${name}`)]);
    this.#storage.kv.put(name, state);
    return name;
  }

  #bringBack(state: State): void {
    for (const [table, all] of state) {
      this.#all(`DELETE FROM ${table}`);
      for (const row of all)
        this.#all(
          `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?')})`,
          ...(Object.values(row) as SqlValue[]),
        );
    }
  }

  getBookmarkForTime = async (): Promise<string> => {
    if (!this.#storage.kv.get('first')) throw new Error('no such state');
    return 'first';
  };

  onNextSessionRestoreBookmark = async (bookmark: string): Promise<string> => {
    this.#storage.kv.put('next', bookmark);
    return this.remember(`undo-${Date.now()}`);
  };
}

export class BoardObject extends Real {
  readonly #states: MadeUpStates;

  constructor(ctx: ObjectState, env: Env) {
    const storage = ctx.storage as Storage;
    const states = new MadeUpStates(storage);
    const sql = {
      exec(text: string, ...params: SqlValue[]) {
        const cursor = storage.sql.exec(text, ...params) as ReturnType<DurableStorage['sql']['exec']> & {
          rowsRead: number;
          rowsWritten: number;
        };
        return {
          toArray() {
            const found = cursor.toArray();
            rows.read += cursor.rowsRead;
            rows.written += cursor.rowsWritten;
            return found;
          },
        };
      },
    };
    const { getBookmarkForTime, onNextSessionRestoreBookmark } = states;
    super(ctx, env, {
      ...{ sql, getBookmarkForTime, onNextSessionRestoreBookmark },
      transactionSync: (body) => storage.transactionSync(body),
    });
    this.#states = states;
  }

  override call(method: string, args: unknown[]): StoreAnswer {
    if (method === 'remember') return { ok: true, value: this.#states.remember('first') };
    return method === 'rows' ? { ok: true, value: { ...rows } } : super.call(method, args);
  }
}

const worker = createWorker((env) => ({ reader: reader(env), lists: new FakePublicIssues() }));
export default {
  ...worker,
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/v1/test-read-pulls') {
      await readPulls(env, String(searchParams.get('shape')), Number(searchParams.get('times')));
      return new Response('done');
    }
    // `.invalid` exists nowhere, so also with an open way out this reaches nobody.
    if (pathname === '/v1/test-way-out')
      return fetch('https://nobody.invalid/').catch(() => new Response('open'));
    const tests = ['/v1/test-rows', '/v1/test-remember'];
    if (!tests.includes(pathname)) return worker.fetch(request, env);
    const stub = env.BOARD.get(env.BOARD.idFromName('board'));
    return Response.json(await stub.call(pathname.slice('/v1/test-'.length), []));
  },
};
