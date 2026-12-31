import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type GitHubReader, UpstreamError } from '@invitedhands/github';
import { FakeGitHub } from '@invitedhands/github/fake';
import type { IssueSnapshot } from '@invitedhands/protocol';
import { createSimulatedAdapter, type SimulatedScript } from '../../src/adapters/index.ts';
import type { AgentJob } from '../../src/contracts.ts';
import type { Gh } from '../../src/github-login.ts';
import {
  type Labelled,
  type ManyDone,
  type ManyHooks,
  type OwnJob,
  type OwnResult,
  prepareLabelled,
  readWithLogin,
  runMany,
} from '../../src/own/index.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { NOW, PROJECT, sharedRepo, tempDir } from './helpers.ts';
import { EDITS } from './job-helpers.ts';
import { type Hub, hub, jobFor, REPO } from './own-helpers.ts';

/** All issues with a label, and several jobs one after the other. */

const HOUR = 3_600_000;
const labelledBy = (actor: string | null, at = NOW - HOUR, label = 'ai-contribution-welcome') => ({
  labels: [label],
  label_events: [{ label, actor, at }],
});

interface Setup {
  issues: Record<number, Partial<IssueSnapshot>>;
  policy?: string;
  label?: string;
}
async function labelled({ issues, policy, label }: Setup): Promise<Labelled & { github: Hub }> {
  const fake = new FakeGitHub();
  const files: Record<string, string> =
    policy === undefined ? {} : { '.github/ai-contributions.yml': policy };
  fake.addRepo({ ...REPO, head: 'a'.repeat(40), files, accepts_outside_pull_requests: false });
  const list: Record<number, object> = {};
  const texts: Parameters<typeof hub>[0] = { issues: {}, policy: policy ?? null };
  for (const [number, issue] of Object.entries(issues)) {
    const words = { title: 'sum is wrong', body: 'It subtracts.', created_at: NOW - 48 * HOUR };
    fake.addIssue(REPO, { number: Number(number), ...words, ...issue });
    texts!.issues![Number(number)] = {
      ...{ title: issue.title ?? words.title, body: issue.body ?? words.body },
      labels: issue.labels ?? [],
    };
    list[Number(number)] = { number: Number(number), title: issue.title ?? words.title };
  }
  const github = hub(texts);
  const asked: string[] = [];
  const fetcher = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname !== '/repos/octo/demo/issues') return github.fetch(String(input), init);
    asked.push(url.searchParams.get('labels')!);
    return Response.json([...Object.values(list), { number: 99, title: 'a pull request', pull_request: {} }]);
  }) as typeof fetch;
  const found = await prepareLabelled(REPO, {
    ...{ reader: fake, fetch: fetcher, signal: new AbortController().signal },
    ...(label === undefined ? {} : { label }),
  });
  assert.ok(found.ok, found.ok ? '' : found.why);
  assert.deepEqual(asked, found.labels);
  return { ...found, github };
}

test('a label counts when a person put it there after the last change to the words', async () => {
  const { jobs, left_out, labels } = await labelled({
    issues: {
      7: labelledBy('octo'),
      5: labelledBy('octo'),
      8: { ...labelledBy('octo'), edited_at: NOW, edited_by: 'reporter' },
      9: labelledBy(null),
      10: { ...labelledBy('reporter', NOW - 48 * HOUR), author: 'reporter' },
      11: { ...labelledBy('octo'), title: 'The login accepts an empty password' },
      12: { ...labelledBy('octo'), assignees: ['mona'] },
    },
  });
  assert.deepEqual(labels, ['ai-contribution-welcome']);
  assert.deepEqual(
    jobs.map(({ request }) => request),
    [
      { kind: 'issue', number: 5 },
      { kind: 'issue', number: 7 },
    ],
    'the oldest first',
  );
  const why = Object.fromEntries(left_out.map((one) => [one.number, one.why.join()]));
  assert.match(why[8]!, /edited after approval/);
  assert.match(why[9]!, /by automation, not by a person/);
  assert.match(why[10]!, /as a template does for anybody/);
  assert.match(why[11]!, /sounds like a security hole/);
  assert.match(why[12]!, /assigned to a person/);
});

test('without a list there is a reason for the person and a code for everybody else', async () => {
  const fake = new FakeGitHub();
  const policy = 'version: 1\nenabled: true\nrun_this: 1\n';
  const files = { '.github/ai-contributions.yml': policy };
  fake.addRepo({ ...REPO, head: 'a'.repeat(40), files });
  const project = (await fake.read(REPO))!;
  const why = async (read: GitHubReader['read']): Promise<string> => {
    const reader = { read } as GitHubReader;
    const list = await prepareLabelled(REPO, { reader, fetch, signal: new AbortController().signal });
    return list.ok ? 'a list' : `${list.code}: ${list.why}`;
  };
  assert.match(await why(async () => project), /^broken_settings: .*run_this/);
  assert.match(await why(async () => null), /^not_found: /);
  const other = { ...project, repo: { ...project.repo, name: 'demo-2' } };
  assert.match(await why(async () => other), /^renamed: octo\/demo is called octo\/demo-2/);
  const unreachable = async () => {
    throw new UpstreamError('GitHub could not be reached');
  };
  assert.match(await why(unreachable), /^no_answer: GitHub gave no answer/);
});

test('the maintainer can use a label of their own, and their list of who may approve counts', async () => {
  const policy = 'version: 1\nenabled: false\ntasks: {types: [documentation], approvers: [octo]}\n';
  const mine = (actor: string): Partial<IssueSnapshot> => labelledBy(actor, NOW - HOUR, 'for-my-ai');
  const { jobs, left_out } = await labelled({
    issues: { 5: mine('octo'), 6: mine('helper') },
    ...{ policy, label: 'for-my-ai' },
  });
  assert.deepEqual([jobs.length, jobs[0]!.type], [1, 'improvement'], 'limits for volunteers do not count');
  assert.match(left_out[0]!.why.join(), /not applied by a listed approver/);
});

interface Series {
  done: ManyDone;
  results: [number, OwnResult['outcome']][];
  started: number[];
}
async function series(
  t: TestContext,
  script: (job: AgentJob, stop: () => void) => SimulatedScript,
  hooks: Partial<ManyHooks> = {},
): Promise<Series & { jobs: OwnJob[] }> {
  const numbers = [1, 2, 3];
  const github = hub({
    issues: Object.fromEntries(numbers.map((number) => [number, { title: `t${number}` }])),
  });
  const jobs: OwnJob[] = [];
  for (const number of numbers) jobs.push(await jobFor({ kind: 'issue', number }, github));
  const control = new AbortController();
  const results: Series['results'] = [];
  const started: number[] = [];
  const numberOf = ({ request }: OwnJob): number => (request.kind === 'issue' ? request.number : 0);
  const done = await runMany(
    jobs,
    {
      adapter: createSimulatedAdapter((job) => script(job, () => control.abort())),
      ...{ sandbox: createSimulatedSandbox(), run_tests: false, now: () => NOW },
      yes: { repository: REPO, assistants: ['simulated'], at: NOW },
      refuseEndedVersion: async () => {},
      onProgress: () => {},
      ...{ signal: control.signal, log_dir: join(tempDir(t), 'logs'), fetch: github.fetch },
      rehearse_with: sharedRepo(PROJECT).url,
    },
    {
      onStart: (job) => started.push(numberOf(job)),
      onResult: (job, result) => void results.push([numberOf(job), result.outcome]),
      ...hooks,
    },
  );
  return { done, results, started, jobs };
}
const about = (number: number, { prompt }: AgentJob): boolean => prompt.includes(`Title: t${number}\n`);

test('jobs run one after the other, and one that waits for an answer or gives up holds up nobody', async (t) => {
  const { done, results } = await series(t, (job) => {
    if (about(1, job)) return { edits: { ...EDITS, '.github/workflows/x.yml': 'on: push\n' } };
    return about(2, job) ? { implementation: { give_up_reason: 'It is not clear.' } } : { edits: EDITS };
  });
  assert.deepEqual(results, [
    [1, 'asks'],
    [2, 'stopped'],
    [3, 'written'],
  ]);
  assert.deepEqual(done, { why: 'finished', done: 3, left: [] });
});

test('a series ends when the allowance is used up, the person stops it, or a limit of theirs is reached', async (t) => {
  const empty = await series(t, (job) => (about(2, job) ? { outcome: 'quota_exhausted' } : { edits: EDITS }));
  assert.deepEqual([empty.done.why, empty.done.done, empty.started], ['allowance', 1, [1, 2]]);
  assert.deepEqual(empty.done.left, empty.jobs.slice(1), 'the one that was not finished comes first later');

  const stopped = await series(t, (_job, stop) => {
    stop();
    return { edits: EDITS };
  });
  assert.deepEqual([stopped.done.why, stopped.done.done, stopped.started], ['stopped', 0, [1]]);

  const limited = await series(t, () => ({ edits: EDITS }), { at_most: 2 });
  assert.deepEqual([limited.done.why, limited.done.done, limited.started], ['at_most', 2, [1, 2]]);
});

test('a problem that the next job would have too ends the series', async (t) => {
  const { done, started } = await series(t, () => ({ outcome: 'signed_out' }));
  assert.deepEqual([done.why, done.left.length, started], ['same_problem', 3, [1]]);
});

test('the login of gh only reads, and only at GitHub', async () => {
  const asked: string[][] = [];
  const gh: Gh = async (args) => {
    asked.push([...args]);
    return { code: 1, out: 'HTTP/2.0 404 Not Found\r\nLink: <https://x>; rel="next"\r\n\r\n{}' };
  };
  const get = readWithLogin(gh);
  const answer = await get('https://api.github.com/repos/a/b?x=1', { method: 'GET' });
  assert.deepEqual([answer.status, answer.headers.get('link')], [404, '<https://x>; rel="next"']);
  assert.deepEqual([asked[0]!.includes('GET'), asked[0]!.at(-1)], [true, '/repos/a/b?x=1']);
  await assert.rejects(get('https://api.github.com/repos/a/b', { method: 'DELETE' }));
  await assert.rejects(get('https://x.example/repos', { method: 'GET' }));
  assert.equal(asked.length, 1);
});
