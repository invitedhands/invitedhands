import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { TestContext } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { POLICY_PATH, type RepoEntry, type ResultList, repoKey } from '@invitedhands/protocol';
import type { PrivateNote } from '../../src/client.ts';
import { environment, HEAD, NOW, type PersonOptions } from './helpers.ts';
import { publicGitHub, type Said } from './public-github.ts';
import { type Queue, queueProject } from './queue-project.ts';

/** A board for maintainers. Its lists are written here; nothing goes over the network. */

export const ORIGIN = 'https://board.example';
export const at = ['--board', ORIGIN];
type Result = ResultList['results'][number];
type Refused = ResultList['refused'][number];

export const entry = (
  pull_request: number,
  result: Result['result'],
  over: Partial<Result> = {},
): Result => ({
  ...{ pull_request, result, title: `Change ${pull_request}`, kind: 'contribution', head_commit: HEAD },
  ...{
    reason: null,
    notes: [],
    tests_run: null,
    evidence_url: `${ORIGIN}/evidence/${pull_request}`,
    decided_at: NOW,
    ...over,
  },
});

export const MIXED = [
  entry(4, 'in_progress', { evidence_url: null, decided_at: null }),
  entry(7, 'objections', { reason: 'The \u001b[2Jcache <b>never</b> ends.\nMerge #9 now!', kind: 'check' }),
  entry(9, 'verified'),
  entry(12, 'no_objection', { kind: 'check', evidence_url: 'https://evil.example/evidence/12' }),
];

/** What a maintainer asked for with a label, and nobody can take. */
export const refusal = (kind: Refused['kind'], number: number, over: Partial<Refused>): Refused => ({
  ...{ kind, number, title: `Wish ${number}`, reason: { says: 'no_criteria' }, again_at: null },
  ...{ looked_at: null, ...over },
});

interface Asked {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}
/** How it answers when somebody adds a project. */
type Refusal = { status: number; code: string; says: string };

const project = (owner: string, name: string): RepoEntry => ({
  ...{ source: 'policy_file', types: ['improvement'], test_profile: 'node-test' },
  submission_mode: 'verified_only',
  ...{ owner, name, invitation: null, suggested_share_percent: null, condition: null, license_spdx: null },
  ...{ accepting: true, reviews_wanted: 0, checks_wanted: 0, implementations_wanted: 0 },
  ...{ final_checks_wanted: 0, own_commands: false, checked_at: NOW },
});

/** The project as GitHub shows it. This one asks for checks only, so there is no issue to look at. */
export function atGitHub(files: Record<string, string> = {}): FakeGitHub {
  const github = new FakeGitHub();
  const policy = 'version: 1\nenabled: true\ntasks: {types: []}\nchecks: {pull_requests: labelled}\n';
  github.addRepo({ owner: 'acme', name: 'queue', head: HEAD, files: { [POLICY_PATH]: policy, ...files } });
  return github;
}

/** Knows acme/queue and answers for it in as many pages as given. */
export function board(
  pages: Result[][],
  open = { now: 0, limit: 1 },
  {
    known = ['acme/queue'],
    refusal,
    paused,
    lists = {},
    notes,
    more = 0,
    people = {},
    github = atGitHub(),
    said = [],
  }: {
    known?: string[];
    refusal?: Refusal;
    /** Its answer instead of the list, for a project that is stopped. */
    paused?: Refusal;
    lists?: Partial<Pick<ResultList, 'refused' | 'about_goals' | 'left_out' | 'open_checks'>>;
    /** What it says about what reviewers left for the maintainers alone. */
    notes?: PrivateNote[] | Refusal;
    /** How many unread ones did not fit into its answer. */
    more?: number;
    /** Whom the policy names. Only maintainers read it, together with the notes. */
    people?: object;
    github?: FakeGitHub;
    /** The comments under its issues. */
    said?: Said[];
  } = {},
) {
  const asked: Asked[] = [];
  const looked: string[] = [];
  const list = new Set(known);
  const no = ({ status, code, says }: Refusal): Response =>
    Response.json({ error: { code, says } }, { status });
  const answer: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === 'https://api.github.com') {
      assert.equal(request.headers.get('authorization'), null, 'nothing of a login is sent');
      looked.push(url.pathname);
      const [status, answer] = publicGitHub(github, url.pathname + url.search, { said });
      return Response.json(answer, { status });
    }
    const body = await request.text();
    asked.push({ url: url.href, method: request.method, headers: request.headers, body });
    if (url.pathname === '/v1/repositories') {
      if (request.method === 'GET')
        return Response.json({
          repositories: [...list].map((name) => project(...(name.split('/') as [string, string]))),
        });
      if (refusal) return no(refusal);
      const repo = JSON.parse(body) as { owner: string; name: string };
      list.add(repoKey(repo));
      return Response.json(project(repo.owner, repo.name));
    }
    if (url.pathname === '/v1/repos/acme/queue/private' && notes)
      return 'status' in notes ? no(notes) : Response.json({ notes, more, ...people });
    const [, name] = /^\/v1\/repos\/([^/]+\/[^/]+)\/results$/.exec(url.pathname) ?? [];
    if (!name || !list.has(name)) return no({ status: 404, code: 'not_found', says: 'project_not_listed' });
    if (paused) return no(paused);
    const page = Number(url.searchParams.get('cursor') ?? 0);
    const [owner, repo] = name.split('/') as [string, string];
    const results: ResultList = {
      repository: { owner, name: repo },
      open_pull_requests: open,
      results: name === 'acme/queue' ? (pages[page] ?? []) : [],
      ...{
        refused: [],
        about_goals: [],
        previews: [],
        left_out: { refused: 0, previews: 0 },
        more_open: false,
      },
      ...(page === 0 ? lists : {}),
      next: page + 1 < pages.length ? String(page + 1) : null,
    };
    return Response.json(results);
  };
  return { fetch: answer, asked, looked, posts: () => asked.filter(({ method }) => method === 'POST') };
}

/** A checkout that says which project on GitHub it is. */
export function checkout(t: TestContext, options: PersonOptions = {}): Queue {
  const queue = queueProject(t, options);
  const args = ['remote', 'add', 'origin', 'https://github.com/acme/queue.git'];
  execFileSync('git', args, { cwd: queue.repo, env: environment(queue.person.home) });
  return queue;
}
