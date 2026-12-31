import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { FakeGitHub } from '@invitedhands/github/fake';
import { prepareOwnBranch } from '@invitedhands/github/own-branch';
import { createSimulatedAdapter, type SimulatedScript } from '../../src/adapters/index.ts';
import type { Deps } from '../../src/context.ts';
import type { AgentAdapter, AgentJob } from '../../src/contracts.ts';
import type { Gh } from '../../src/github-login.ts';
import { OwnStore } from '../../src/maintainer/own-store.ts';
import { findProgram } from '../../src/platform/index.ts';
import { GIT_ENV, PROJECT, sharedRepo, type TestRepo } from '../runner/helpers.ts';
import { EDITS } from '../runner/job-helpers.ts';
import { branchesOf, hub } from '../runner/own-helpers.ts';
import { asGitHubSends } from './graphql-answer.ts';
import { type Answer, NOW, Person, tempDir } from './helpers.ts';

/**
 * A maintainer with their own project `octo/demo`. GitHub and its program `gh` are stand-ins, the project is a repository
 * on this computer, and the assistant plays a script. Everything between them is the real program.
 */

export const REPO = { owner: 'octo', name: 'demo' };
/** What the person answers, in the order in which it is asked. */
export const START: Answer = [/Let Simulated assistant work on octo\/demo now\?/, 'yes'];
export const MANY: Answer = [START[0], { pick: /Yes, start/ }];
export const LOGIN: Answer = [/May this program use "gh" for octo\/demo\?/, 'yes'];
export const UPLOAD: Answer = [
  /Should exactly this go up to octo\/demo\?/,
  { pick: /I have read it\. Upload it/ },
];
export const LATER: Answer = [/Should exactly this go up to octo\/demo\?/, { pick: /Not now/ }];

const PROGRAM = { file: findProgram('git')!, path: process.env.PATH!, gh: '/nonexistent/gh' };

export interface OwnWorld {
  person: Person;
  /** Git in the project at GitHub. */
  git: (...args: string[]) => string;
  github: ReturnType<typeof hub>;
  /** The name of its main branch, and what GitHub says about the project when that has changed. */
  main: { name: string; now?: { id?: number; name?: string } };
  /** The branches of the project. */
  branches: () => string[];
  /** Every request of `gh` that changes something. */
  sent: { path: string; body: Record<string, unknown> }[];
  /** What each run of the assistant was told. */
  told: AgentJob[];
  clock: { now: number };
}

export interface OwnWorldOptions {
  issues?: Parameters<typeof hub>[0] extends infer T | undefined ? NonNullable<T>['issues' & keyof T] : never;
  github?: ReturnType<typeof hub>;
  files?: Record<string, string>;
  /** Instead of `files`, for a project with more than one version. */
  repo?: TestRepo;
  /** Answers `gh` who put a label on an issue. The person has allowed that login already. */
  reader?: FakeGitHub;
  script?: SimulatedScript | ((job: AgentJob) => SimulatedScript);
  /** Instead of `script`. */
  adapter?: AgentAdapter;
  gh?: boolean;
  deps?: Partial<Deps>;
}

export function ownWorld(t: TestContext, options: OwnWorldOptions = {}): OwnWorld {
  const { github = hub({ issues: options.issues ?? { 12: {} } }), files = PROJECT, script } = options;
  const source = options.repo ?? sharedRepo(files);
  const dir = path.join(tempDir(t), 'project.git');
  const git = (args: string[], cwd = dir): string =>
    execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
  git(['clone', '--quiet', '--bare', source.dir!, dir], tempDir(t));
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  /** The same words as `github`, with the branches of the project on this computer. */
  const fetcher = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const reply = await github.fetch(String(input), init);
    if (url.pathname === '/repos/octo/demo')
      return Response.json({ default_branch: main.name, ...((await reply.json()) as object), ...main.now });
    const branches = branchesOf((...args) => git(args))(url.pathname + url.search);
    if (!branches) return reply;
    return Response.json({ ...(reply.ok ? ((await reply.json()) as object) : {}), ...branches });
  }) as typeof fetch;
  const main: OwnWorld['main'] = { name: 'main' };
  const sent: OwnWorld['sent'] = [];
  const told: AgentJob[] = [];
  const answer = async (method: string, at: string, input: string): Promise<[number, unknown]> => {
    if (options.reader && method === 'POST' && at === 'graphql') {
      const { query, variables } = JSON.parse(input) as { query: string; variables: Record<string, string> };
      assert.doesNotMatch(query, /^\s*mutation/, 'a list by label only reads');
      return [200, { data: { repository: await asGitHubSends(options.reader, variables) } }];
    }
    if (method === 'GET' && at === 'user') return [200, { login: 'Octo-Cat', id: 5 }];
    if (method === 'GET' && at === '/repos/octo/demo')
      return [
        200,
        {
          ...{ id: 7, full_name: 'octo/demo', name: 'demo', owner: { login: 'octo' }, fork: false },
          ...{ private: false, archived: false, permissions: { push: true } },
          ...{ default_branch: main.name, ...main.now },
        },
      ];
    if (method === 'GET' && at.startsWith('repos/octo/demo/pulls?')) return [200, []];
    assert.deepEqual([method, at], ['POST', 'repos/octo/demo/pulls'], 'nothing else is changed at GitHub');
    const body = JSON.parse(input) as Record<string, unknown>;
    sent.push({ path: at, body });
    const ref = String(body.head).replace(/^octo:/, '');
    return [
      201,
      {
        ...{ number: 77, node_id: 'x', state: 'open', title: body.title, body: body.body },
        head: { ref, sha: git(['rev-parse', `refs/heads/${ref}`]), user: { login: 'octo' } },
        base: { ref: body.base, repo: { full_name: 'octo/demo' } },
      },
    ];
  };
  const gh: Gh = async (args, input) => {
    const [method, at] = [args[args.indexOf('--method') + 1]!, args.at(-1)!];
    // What is only read, a stand-in for GitHub knows already.
    const known = method === 'GET' && /^\/repos\/octo\/demo\/./.test(at);
    const reply = known
      ? await fetcher(`https://api.github.com${at}`, { method: 'GET' })
      : Response.json(
          ...((([status, data]) => [data, { status }]) as (x: [number, unknown]) => [unknown, object])(
            await answer(method, at, input),
          ),
        );
    return {
      code: 0,
      out: `HTTP/2.0 ${reply.status} X\nContent-Type: application/json\n\n${await reply.text()}`,
    };
  };
  const clock = { now: NOW };
  const played = createSimulatedAdapter((job) => {
    told.push(job);
    return typeof script === 'function' ? script(job) : (script ?? { edits: EDITS });
  });
  const { adapter = played } = options;
  const person = new Person(t, 'maintainer', {
    ...{ fetch: fetcher, now: () => clock.now },
    runner: { adapters: async () => [adapter] },
    deps: {
      own: true,
      rehearsal: { read_from: source.url, upload_to: pathToFileURL(dir).href },
      prepareOwnBranch: async () => (given) => prepareOwnBranch({ ...given, git: PROGRAM }),
      ...(options.gh === false ? {} : { gh }),
      ...options.deps,
    },
  });
  if (options.reader)
    new OwnStore(person.paths, () => clock.now).keepProject({
      ...{ repository: REPO, writer: adapter.id, reader: null, at: clock.now },
      ...{ github_login: true, run_tests: false, how_often_read: 'when_it_matters', main: null, id: null },
    });
  const branches = (): string[] => git(['for-each-ref', '--format=%(refname:short)']).split('\n');
  return { person, github, git: (...args) => git(args), main, branches, sent, told, clock };
}

/** With the project in the command, because no test has a folder of a project. */
export const doing = (...args: string[]): string[] => ['do', '--project', 'octo/demo', ...args];
