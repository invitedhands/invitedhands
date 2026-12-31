import {
  DEFAULT_LABEL,
  digestOf,
  hidesProse,
  issueContentDigest,
  looksSensitive,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  parsePolicy,
  type RepoRef,
  readShown,
  repoKey,
  shorten,
  TASK_TYPES,
  type TaskType,
  TYPE_LABELS,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { publicFile, readPublic, repoPath, Unanswered } from '../github-public.ts';
import { whyBroken } from './policy.ts';
import type { OwnJob, OwnRefusal, OwnRequest, Prepared } from './types.ts';

/** Reads at GitHub what a maintainer wants done, and says no before anything of their allowance is used. */

const named = z.object({ name: z.string() });
const RepoSchema = z.object({
  name: z.string(),
  owner: z.object({ login: z.string() }),
  private: z.boolean(),
  archived: z.boolean(),
  fork: z.boolean(),
  parent: z.object({ full_name: z.string() }).nullish(),
});

const words = {
  state: z.enum(['open', 'closed']),
  title: z.string(),
  body: z.string().nullable(),
  body_html: z.string().nullish(),
};
const IssueSchema = z.object({
  ...words,
  labels: z.array(z.union([z.string(), named])),
  assignees: z.array(z.object({ login: z.string() })).nullish(),
  author_association: z.string().nullish(),
  comments: z.int(),
  pull_request: z.unknown().optional(),
});
const PullSchema = z.object({
  ...words,
  draft: z.boolean().nullish(),
  user: z.object({ login: z.string() }).nullable(),
  base: z.object({ ref: z.string(), sha: z.string() }),
  head: z.object({ sha: z.string() }),
  author_association: z.string().nullish(),
});
const CompareSchema = z.object({ merge_base_commit: z.object({ sha: z.string() }) });

export class Refused extends Error {
  readonly refusal: OwnRefusal;
  constructor(code: OwnRefusal['code'], why: string, more: Partial<OwnRefusal> = {}) {
    super(why);
    this.refusal = { code, why, ...more };
  }
}

/** Never throws for what GitHub says or does not say. */
async function refusalOr<T>(work: () => Promise<T>): Promise<T | ({ ok: false } & OwnRefusal)> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refused) return { ok: false, ...error.refusal };
    if (!(error instanceof Unanswered)) throw error;
    const why =
      'GitHub gave no answer that can be used. Without a login it answers 60 questions an hour. Try again later.';
    return { ok: false, code: 'no_answer', why };
  }
}

interface Project {
  repo: RepoRef;
  copy_of: string | null;
  /** Null when there is no file. */
  policy: Policy | null;
}

/** GitHub leads from an old name to the new one. Whoever says yes should read the name that counts. */
export function requireSameName(asked: RepoRef, now: RepoRef): void {
  if (repoKey(asked) === repoKey(now)) return;
  const [before, after] = [asked, now].map(({ owner, name }) => `${owner}/${name}`);
  throw new Refused('renamed', `${before} is called ${after} at GitHub now. Please use that name.`);
}

async function readProject(fetcher: typeof fetch, named_: RepoRef): Promise<Project> {
  const found = await readPublic(fetcher, repoPath(named_), RepoSchema);
  if (!found || found.data.private)
    throw new Refused('not_found', `There is no public project ${named_.owner}/${named_.name} at GitHub.`);
  const { owner, name, archived, fork, parent } = found.data;
  if (archived)
    throw new Refused('archived', `${owner.login}/${name} is archived, so nothing can be added to it.`);
  const repo = { owner: owner.login, name };
  requireSameName(named_, repo);
  const read = await parsePolicy(await publicFile(fetcher, repo, POLICY_PATH));
  if (!read.ok && read.reason !== 'missing')
    throw new Refused('broken_settings', whyBroken(read.problems[0]));
  return {
    repo,
    copy_of: fork ? (parent?.full_name ?? 'another project') : null,
    policy: read.ok ? read.policy : null,
  };
}

/** What people see of it, and nothing that they cannot see. */
function visible(
  { title, body, body_html }: { title: string; body: string | null; body_html?: string | null | undefined },
  what: string,
): { title: string; text: string; criteria: string[] } {
  const source = body ?? '';
  const shown = readShown(body_html ?? '', source);
  if (source.length > PLATFORM_LIMITS.issueBodyChars || shown.text.length > PLATFORM_LIMITS.issueBodyChars)
    throw new Refused(
      'too_long',
      `The text of ${what} is longer than ${PLATFORM_LIMITS.issueBodyChars} characters.`,
    );
  if (shown.text === '' && shown.problem !== null)
    throw new Refused('unreadable', `The text of ${what} cannot be read: ${shown.problem}.`);
  if ([title, source, shown.text].some(hidesProse))
    throw new Refused('unreadable', `${what} has characters that nobody can see. Take them out first.`);
  return { title, text: shown.text, criteria: shown.criteria };
}

const privateWay = ({ owner, name }: RepoRef): string =>
  `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/security/advisories/new`;

/** More than for volunteers, whose issues a person has approved. Here one click says that it is about no hole. */
const LIKE_A_HOLE = new RegExp(
  [
    'security (?:holes?|flaws?|bugs?|issues?|problems?)|hole in (?:the|our|my) ',
    '(?:sql|command|code|shell|template|header|html|script) injection|xss|csrf|ssrf|(?:path|directory) traversal',
    '(?:bypass|get around|skip)(?:es|ed|ing)? (?:the |our )?(?:login|auth\\w*|permissions?|password|sign[- ]in)',
    '(?:empty|wrong|any|no|without (?:a|the)) password',
    'leak(?:s|ed|ing)? (?:\\w+ ){0,2}(?:secrets?|tokens?|passwords?|keys?|cookies?)',
  ]
    .map((words) => `\\b(?:${words})`)
    .join('|'),
  'i',
);

function requireNoHole(repo: RepoRef, texts: readonly string[]): void {
  if (texts.some((text) => looksSensitive(text) || LIKE_A_HOLE.test(text)))
    throw new Refused(
      'sounds_like_a_hole',
      'This sounds like a security hole. A change for it would show everybody where it is, before anybody has the repair. GitHub has a private place for that.',
      { private_way: privateWay(repo) },
    );
}

/** The maintainer's own labels go before the common ones. When nothing or too much fits, it is an improvement. */
export function typeOf(labels: readonly string[], policy: Policy | null): TaskType {
  const lower = labels.map((name) => name.toLowerCase());
  const own = policy?.tasks.type_labels;
  const mine = TASK_TYPES.filter((type) => own?.[type]?.some((name) => lower.includes(name.toLowerCase())));
  const common = [
    ...new Set(lower.flatMap((name) => (Object.hasOwn(TYPE_LABELS, name) ? TYPE_LABELS[name]! : []))),
  ];
  const found = mine.length > 0 ? mine : common;
  return found.length === 1 ? found[0]! : 'improvement';
}

const numberOf = (count: number): string => `#${count}`;

async function readIssue(
  fetcher: typeof fetch,
  { repo, copy_of, policy }: Project,
  request: Extract<OwnRequest, { kind: 'issue' }>,
  is_no_hole: boolean,
): Promise<{ job: OwnJob; from_stranger: boolean }> {
  const what = `Issue ${numberOf(request.number)}`;
  const found = await readPublic(fetcher, `${repoPath(repo)}/issues/${request.number}`, IssueSchema);
  if (!found)
    throw new Refused('not_found', `${repo.owner}/${repo.name} has no issue ${numberOf(request.number)}.`);
  const { data } = found;
  if (data.pull_request !== undefined && data.pull_request !== null)
    throw new Refused(
      'other_kind',
      `${numberOf(request.number)} is a pull request. Your AI can check it, and it changes nothing in it.`,
    );
  if (data.state !== 'open') throw new Refused('closed', `${what} is closed.`);
  const { title, text, criteria } = visible(data, what);
  if (!is_no_hole) requireNoHole(repo, [title, data.body ?? '', text]);
  const labels = data.labels.map((label) => (typeof label === 'string' ? label : label.name));
  const inviting = (policy?.tasks.eligible_labels ?? [DEFAULT_LABEL]).map((name) => name.toLowerCase());
  const job: OwnJob = {
    ...{ repository: repo, copy_of, request, title, text, criteria, is_no_hole },
    text_digest: await issueContentDigest({ title: data.title, body: data.body ?? '' }),
    type: request.type ?? typeOf(labels, policy),
    notes: [
      ...(labels.some((name) => inviting.includes(name.toLowerCase()))
        ? (['volunteers_may_do_it'] as const)
        : []),
      ...((data.assignees ?? []).length > 0 ? (['somebody_is_assigned'] as const) : []),
      ...(data.comments > 0 ? (['comments_are_left_out'] as const) : []),
    ],
  };
  return { job, from_stranger: isStranger(data) };
}

export interface PullFacts {
  author: string | null;
  branch: string;
  head_commit: string;
  /** The last commit that it shares with its target branch. */
  merge_base: string;
}

async function readPull(
  fetcher: typeof fetch,
  { repo, copy_of }: Pick<Project, 'repo' | 'copy_of'>,
  request: Extract<OwnRequest, { kind: 'check' }>,
): Promise<{ job: OwnJob; pull: z.infer<typeof PullSchema> }> {
  const what = `Pull request ${numberOf(request.number)}`;
  const found = await readPublic(fetcher, `${repoPath(repo)}/pulls/${request.number}`, PullSchema);
  if (!found)
    throw new Refused(
      'not_found',
      `${repo.owner}/${repo.name} has no pull request ${numberOf(request.number)}.`,
    );
  const { data } = found;
  if (data.state !== 'open') throw new Refused('closed', `${what} is closed.`);
  // What it is about is public already, and nothing is written, so a hole is no reason to stop here.
  const { title, text } = visible(data, what);
  const job: OwnJob = {
    ...{ repository: repo, copy_of, request, title, text, criteria: [], is_no_hole: true, type: null },
    text_digest: await issueContentDigest({ title: data.title, body: data.body ?? '' }),
    notes: data.draft ? ['is_a_draft'] : [],
  };
  return { job, pull: data };
}

async function readSentence(
  { repo, copy_of }: Project,
  request: Extract<OwnRequest, { kind: 'sentence' }>,
  is_no_hole: boolean,
): Promise<OwnJob> {
  const text = request.text.trim();
  if (text === '' || hidesProse(text))
    throw new Refused('unreadable', 'Your sentence is empty, or it has characters that nobody can see.');
  if (!is_no_hole) requireNoHole(repo, [text]);
  return {
    ...{ repository: repo, copy_of, request, text, criteria: [], is_no_hole, notes: [] },
    title: shorten(text.split('\n', 1)[0]!, 200),
    text_digest: await digestOf({ sentence: text }),
    type: request.type ?? 'improvement',
  };
}

interface PrepareOptions {
  /** Asks GitHub in public. No login goes with it. */
  fetch: typeof fetch;
  /** The person has read that these words sound like a hole, and says that they are about none. */
  is_no_hole?: boolean;
}

/** For the question before the start. One answer for each request, in the same order. Writes nothing anywhere. */
export async function prepareOwn(
  repository: RepoRef,
  requests: readonly OwnRequest[],
  { fetch: fetcher, is_no_hole = false }: PrepareOptions,
): Promise<Prepared[]> {
  const project = await refusalOr(() => readProject(fetcher, repository));
  if ('ok' in project) return requests.map(() => project);
  const answers: Prepared[] = [];
  for (const request of requests)
    answers.push(
      await refusalOr(async (): Promise<Prepared> => {
        if (request.kind === 'check')
          return { ok: true, job: (await readPull(fetcher, project, request)).job };
        if (request.kind === 'sentence')
          return { ok: true, job: await readSentence(project, request, is_no_hole) };
        return { ok: true, job: (await readIssue(fetcher, project, request, is_no_hole)).job };
      }),
    );
  return answers;
}

const MEMBERS: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/** Also a member who hides it, because GitHub does not say so to others. */
const isStranger = ({ author_association }: { author_association?: string | null | undefined }): boolean =>
  !MEMBERS.has(author_association ?? '');

/** `from_stranger`: who wrote the issue or the pull request. A sentence is by the person at this computer. */
type ReadAgain =
  { ok: true; job: OwnJob; pull: PullFacts | null; from_stranger: boolean } | ({ ok: false } & OwnRefusal);

/** Right before the start, because hours can lie between the yes and the job. */
export const readAgain = (fetcher: typeof fetch, job: OwnJob): Promise<ReadAgain> =>
  refusalOr(async (): Promise<ReadAgain> => {
    const { request, repository: repo, copy_of, is_no_hole } = job;
    if (request.kind === 'sentence') return { ok: true, job, pull: null, from_stranger: false };
    if (request.kind === 'issue') {
      const now = await readIssue(fetcher, { repo, copy_of, policy: null }, request, is_no_hole);
      // Labels are no words. What they meant was decided before the yes.
      return { ok: true, ...now, job: { ...now.job, type: job.type, notes: job.notes }, pull: null };
    }
    const { job: now, pull } = await readPull(fetcher, { repo, copy_of }, request);
    const line = `${repoPath(repo)}/compare/${pull.base.sha}...${pull.head.sha}?per_page=1&page=2`;
    const compared = await readPublic(fetcher, line, CompareSchema);
    if (!compared) throw new Unanswered();
    const facts = { author: pull.user?.login ?? null, branch: pull.base.ref, head_commit: pull.head.sha };
    const merge_base = compared.data.merge_base_commit.sha;
    return { ok: true, job: now, pull: { ...facts, merge_base }, from_stranger: isStranger(pull) };
  });
