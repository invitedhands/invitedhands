import { createHash } from 'node:crypto';
import type { FakeGitHub } from '@invitedhands/github/fake';
import { publicGitHub } from '@invitedhands/github/fake-public';
import { gitBlobId } from '@invitedhands/protocol';

/** What GitHub shows of the example projects to anyone who asks, without a login. */

export type Files = Record<string, string>;

export interface PullRequest {
  /** Name of the project that it is offered to. */
  project: string;
  author: string;
  title: string;
  body: string;
  /** Of its one commit. */
  message: string;
  files: Files;
}

/** What the main branch held after one push. */
interface State {
  files: Files;
  commit: string;
  at: number;
}

/** A local Git repository, and what GitHub shows of it. */
export interface Project extends State {
  readonly folder: string;
  /** Stays when the name changes. */
  readonly id: number;
  /** All of them, the newest at the end. */
  readonly states: State[];
}

/** One account and everything in it. The board reads the same `facts` in its own way. */
export interface Account {
  readonly login: string;
  readonly facts: FakeGitHub;
  readonly projects: ReadonlyMap<string, Project>;
  readonly pulls: ReadonlyMap<number, PullRequest>;
}

const nothing = (): Response => Response.json({ message: 'Not Found' }, { status: 404 });

export async function askGitHub(account: Account, url: URL): Promise<Response> {
  const parts = url.pathname.slice(1).split('/').map(decodeURIComponent);
  const isFile = url.hostname === 'raw.githubusercontent.com';
  if (!isFile && parts.shift() !== 'repos') return nothing();
  const [login, name = '', ...rest] = parts;
  const project = login === account.login ? account.projects.get(name) : undefined;
  if (!project) return nothing();
  if (isFile) {
    const text = filesAt(account, project, rest[0])?.[rest.slice(1).join('/')];
    return text === undefined ? nothing() : new Response(text);
  }
  if (rest.join('/') === 'commits/HEAD') return new Response(project.commit);
  const answer = await told(account, project, rest, url.pathname + url.search);
  return answer === null ? nothing() : Response.json(answer);
}

/** Null for everything that is not there. */
async function told(
  account: Account,
  project: Project,
  [kind, ...rest]: string[],
  asked: string,
): Promise<unknown> {
  if (kind === undefined || kind === 'contents' || kind === 'issues') {
    const [status, facts] = publicGitHub(account.facts, asked);
    if (status !== 200) return null;
    return kind ? facts : { ...(facts as object), id: project.id, pushed_at: said(project.at) };
  }
  const [what = '', id = ''] = rest;
  if (kind === 'activity') return pushes(project);
  if (kind === 'pulls') return pullFacts(account, project, Number(what));
  if (kind === 'compare') {
    const [before, after] = what.split('...');
    // Whether a job starts from a commit of the project. Every other question here is about a pull request.
    if (after === 'main')
      return project.states.some(({ commit }) => commit === before) ? { status: 'ahead' } : null;
    return compared(account, project, after);
  }
  if (kind !== 'git') return null;
  if (what === 'blobs') return blob(project.files, id);
  const files = filesAt(account, project, id);
  if (what !== 'trees' || !files) return null;
  const tree = [...(await blobIds(files))].map(([path, sha]) => ({
    path,
    mode: '100644',
    type: 'blob',
    sha,
  }));
  return { truncated: false, tree };
}

const pushes = ({ states }: Project) =>
  states
    .map(({ at }, index) => ({ before: states[index - 1]?.commit ?? '0'.repeat(40), timestamp: said(at) }))
    .reverse();

function pullFacts({ pulls, projects }: Account, project: Project, number: number) {
  const pull = pulls.get(number);
  if (!pull || projects.get(pull.project) !== project) return null;
  return {
    ...{ title: pull.title, body: pull.body, user: { login: pull.author } },
    base: { ref: 'main', sha: project.commit, repo: { default_branch: 'main' } },
    head: { sha: commitOf(pull) },
  };
}

/** A pull request with the main branch as it is now. */
async function compared({ pulls }: Account, project: Project, commit = '') {
  const pull = [...pulls.values()].find((one) => commitOf(one) === commit);
  if (!pull) return null;
  const [before, after] = await Promise.all([blobIds(project.files), blobIds(pull.files)]);
  return {
    total_commits: 1,
    commits: [{ commit: { message: pull.message } }],
    merge_base_commit: { sha: project.commit },
    files: [...new Set([...before.keys(), ...after.keys()])]
      .filter((name) => before.get(name) !== after.get(name))
      .map((name) => ({
        filename: name,
        status: !before.has(name) ? 'added' : after.has(name) ? 'modified' : 'removed',
        sha: after.get(name) ?? null,
      })),
  };
}

async function blob(files: Files, id: string) {
  const [path] = [...(await blobIds(files))].find(([, one]) => one === id) ?? [];
  return path === undefined ? null : { content: Buffer.from(files[path]!).toString('base64') };
}

/** After a push, or in a pull request. */
const filesAt = ({ pulls }: Account, { states }: Project, commit = ''): Files | undefined =>
  states.find((state) => state.commit === commit)?.files ??
  [...pulls.values()].find((pull) => commitOf(pull) === commit)?.files;

const blobIds = async (files: Files): Promise<Map<string, string>> =>
  new Map(
    await Promise.all(
      Object.entries(files).map(async ([path, text]) => [path, await gitBlobId(text)] as const),
    ),
  );

export const commitOf = (pull: PullRequest): string =>
  createHash('sha1').update(JSON.stringify(pull)).digest('hex');
const said = (ms: number): string => new Date(ms).toISOString();
