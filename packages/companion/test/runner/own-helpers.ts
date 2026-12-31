import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { POLICY_PATH } from '@invitedhands/protocol';
import { createSimulatedAdapter, type SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob } from '../../src/contracts.ts';
import {
  type OwnJob,
  type OwnOptions,
  type OwnRequest,
  type OwnResult,
  OwnResultSchema,
  prepareOwn,
  runOwn,
} from '../../src/own/index.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { NOW, sharedRepo, type TestRepo, tempDir } from './helpers.ts';

/** A maintainer's own jobs, with a made-up GitHub, a project on this computer and an assistant that plays a script. */

export const REPO = { owner: 'octo', name: 'demo' };

export interface Texts {
  title?: string;
  body?: string;
  html?: string;
  state?: string;
  labels?: string[];
  [more: string]: unknown;
}
export interface Hub {
  fetch: typeof fetch;
  asked: string[];
  issues: Record<number, Texts>;
}

/** Answers like GitHub does for somebody without a login, and fails when a login comes along. */
export function hub({
  issues = {},
  pulls = {},
  policy = null,
  repo = {},
  merge_base = '',
}: {
  issues?: Record<number, Texts>;
  pulls?: Record<number, Texts>;
  policy?: string | null;
  repo?: object;
  merge_base?: string;
} = {}): Hub {
  const asked: string[] = [];
  const words = ({
    title = 'sum is wrong',
    body = 'It subtracts.',
    html,
    state = 'open',
    ...more
  }: Texts) => ({
    ...{ title, body, state },
    body_html: html ?? `<p dir="auto">${body}</p>`,
    ...more,
  });
  const answer = (path: string): unknown => {
    const [, kind, id = ''] = /^\/repos\/octo\/demo\/?([a-z]*)\/?(.*)$/.exec(path) ?? [];
    if (kind === undefined) return null;
    if (kind === '')
      return {
        ...{ id: 7, name: 'demo' },
        owner: { login: 'octo' },
        private: false,
        archived: false,
        fork: false,
        ...repo,
      };
    if (kind === 'contents' && id === POLICY_PATH)
      return policy === null ? null : { content: Buffer.from(policy).toString('base64'), encoding: 'base64' };
    if (kind === 'compare') return { merge_base_commit: { sha: merge_base } };
    if (kind === 'issues' && issues[Number(id)]) {
      const { labels = [], ...rest } = issues[Number(id)]!;
      const usual = { assignees: [], comments: 0, author_association: 'OWNER' };
      return { labels: labels.map((name) => ({ name })), ...usual, ...words(rest) };
    }
    return kind === 'pulls' && pulls[Number(id)] ? { draft: false, ...words(pulls[Number(id)]!) } : null;
  };
  const fetcher = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.github.com', 'nobody else is asked');
    assert.equal(init?.method, 'GET');
    assert.ok(!Object.keys(init?.headers ?? {}).some((name) => /auth|cookie/i.test(name)));
    asked.push(url.pathname);
    const found = answer(url.pathname);
    return found === null ? new Response('{}', { status: 404 }) : Response.json(found);
  };
  return { fetch: fetcher as typeof fetch, asked, issues };
}

/** What GitHub says about the branches of a project that is a repository on this computer. Null for other questions. */
export function branchesOf(git: (...args: string[]) => string): (path: string) => object | null {
  const count = (range: string): number => Number(git('rev-list', '--count', range));
  const knows = (id: string): boolean => {
    try {
      return git('cat-file', '-t', id) === 'commit';
    } catch {
      return false;
    }
  };
  return (path) => {
    const [, branch] = /\/branches\/([^/?]+)$/.exec(path) ?? [];
    if (branch) {
      const sha = git('for-each-ref', '--format=%(objectname)', `refs/heads/${decodeURIComponent(branch)}`);
      return sha === '' ? null : { name: branch, commit: { sha } };
    }
    const [, one, other] = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})\b/.exec(path) ?? [];
    if (!one || !other || [one, other].some((id) => !knows(id))) return null;
    const [ahead, behind] = [count(`${one}..${other}`) > 0, count(`${other}..${one}`) > 0];
    return { status: ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'identical' };
  };
}

export async function jobFor(request: OwnRequest, github: Hub, is_no_hole = false): Promise<OwnJob> {
  const [prepared] = await prepareOwn(REPO, [request], { fetch: github.fetch, is_no_hole });
  assert.ok(prepared?.ok, prepared?.ok === false ? prepared.why : '');
  return prepared.job;
}

export interface OwnSetup {
  request?: OwnRequest;
  github?: Hub;
  files?: Record<string, string>;
  repo?: TestRepo;
  script?: SimulatedScript | ((job: AgentJob) => SimulatedScript);
  job?: OwnJob;
  options?: Partial<OwnOptions>;
}

export interface OwnOutcome {
  result: OwnResult;
  /** What each run of the assistant was told. */
  told: AgentJob[];
  progress: string[];
  job: OwnJob;
}

export async function runOwnJob(t: TestContext, setup: OwnSetup): Promise<OwnOutcome> {
  const { request = { kind: 'sentence', text: 'Make sum add its numbers.' }, github = hub() } = setup;
  const repo = setup.repo ?? sharedRepo(setup.files!);
  const told: AgentJob[] = [];
  const progress: string[] = [];
  const job = setup.job ?? (await jobFor(request, github));
  const adapter = createSimulatedAdapter((asked) => {
    told.push(asked);
    return typeof setup.script === 'function' ? setup.script(asked) : (setup.script ?? {});
  });
  const result = await runOwn(job, {
    ...{ adapter, sandbox: createSimulatedSandbox(), run_tests: false, now: () => NOW },
    yes: { repository: REPO, assistants: ['simulated', 'claude-code'], at: NOW },
    refuseEndedVersion: async () => {},
    onProgress: (message) => progress.push(message),
    signal: new AbortController().signal,
    log_dir: join(tempDir(t), 'logs'),
    fetch: github.fetch,
    rehearse_with: repo.url,
    ...setup.options,
  });
  // Whoever stores a result gets back the same one.
  assert.deepEqual(OwnResultSchema.parse(JSON.parse(JSON.stringify(result))), result);
  return { result, told, progress, job };
}

export function outcome<K extends OwnResult['outcome']>(
  { result }: Pick<OwnOutcome, 'result'>,
  wanted: K,
): Extract<OwnResult, { outcome: K }> {
  assert.equal(result.outcome, wanted, 'why' in result ? result.why : '');
  return result as Extract<OwnResult, { outcome: K }>;
}
