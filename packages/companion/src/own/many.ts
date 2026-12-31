import { type GitHubReader, UpstreamError } from '@invitedhands/github';
import {
  checkEligibility,
  DEFAULT_LABEL,
  type IssueSnapshot,
  issueContentDigest,
  type Policy,
  PolicySchema,
  parsePolicy,
  type RepoRef,
  repoKey,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';
import { AFTERWARDS } from '../runner/alone.ts';
import { prepareOwn, Refused, requireSameName, typeOf } from './ask-github.ts';
import { whyBroken } from './policy.ts';
import { runOwn } from './run.ts';
import type { FileAnswers, OwnJob, OwnOptions, OwnProgress, OwnRefusal, OwnResult } from './types.ts';

/** Several jobs of a maintainer, one after the other: the ones that they named, or all issues with a label. */

// ---------------------------------------------------------------- which issues

const ListSchema = z.array(
  z.object({ number: z.int().positive(), title: z.string(), pull_request: z.unknown().optional() }),
);
const PAGES = 10;

export interface Labelled {
  labels: string[];
  /** For one question that shows all of them. An issue that gets the label later needs another yes. */
  jobs: OwnJob[];
  /** They have the label and are left out all the same. The titles are words of strangers. */
  left_out: { number: number; title: string; why: string[] }[];
  /** There are more than this program looks through at once. */
  more: boolean;
}

/**
 * The rules for volunteers, so that a label means the same for both: a person with rights put it there after the last
 * change to the words, nobody works on the issue, and no pull request for it is open. What only limits volunteers is
 * left out: whether they are invited, and for which kinds of work.
 */
function asOwn(policy: Policy | null, labels: string[], issue: IssueSnapshot): Policy | null {
  const type = typeOf(issue.labels, policy);
  const { approvers = [], excluded_labels = [] } = policy?.tasks ?? {};
  const adapted = PolicySchema.safeParse({
    ...{ version: 1, enabled: true },
    tasks: {
      ...{ types: [type], type_labels: { [type]: labels }, eligible_labels: labels },
      ...{ approvers, excluded_labels, require_acceptance_criteria: false },
    },
    quality: { require_independent_test_run: false },
  });
  return adapted.success ? adapted.data : null;
}

/** Why there is no list. `why` is for the person, because words of the project can stand in it. */
export type NoList = {
  ok: false;
  code: OwnRefusal['code'] | 'label_not_usable' | 'stopped';
  why: string;
};

const A_HOLE = 'it sounds like a security hole, and a pull request shows everybody where it is';

/** Every open issue with the label right now. Reads with the login of `gh`: only so GitHub says when words changed. */
export async function prepareLabelled(
  repository: RepoRef,
  {
    label,
    reader,
    fetch: fetcher,
    signal,
  }: {
    /** Left out: the label with which the project invites volunteers. */
    label?: string;
    reader: GitHubReader;
    /** `readWithLogin(gh)`. Without a login, GitHub answers only 60 questions an hour. */
    fetch: typeof fetch;
    signal: AbortSignal;
  },
): Promise<({ ok: true } & Labelled) | NoList> {
  try {
    const project = await reader.read(repository);
    if (!project) {
      const why = `There is no project ${repository.owner}/${repository.name}.`;
      return { ok: false, code: 'not_found', why };
    }
    requireSameName(repository, project.repo);
    const read = await parsePolicy(project.repo.policy_text);
    if (!read.ok && read.reason !== 'missing')
      return { ok: false, code: 'broken_settings', why: whyBroken(read.problems[0]) };
    const policy = read.ok ? read.policy : null;
    const labels = label === undefined ? (policy?.tasks.eligible_labels ?? [DEFAULT_LABEL]) : [label];
    const { found, more } = await withLabels(fetcher, repository, labels);
    const all: Labelled = { labels, jobs: [], left_out: [], more };
    for (const { number, title } of found) {
      signal.throwIfAborted();
      const leave = (...why: string[]): unknown => all.left_out.push({ number, title, why });
      const now = await reader.read({ ...repository, issue: number });
      if (!now?.issue) {
        leave('it is not there any more');
        continue;
      }
      // Members only, or a copy: that matters to volunteers.
      const repo = { ...now.repo, accepts_outside_pull_requests: true, is_fork: false };
      const rules = asOwn(policy, labels, now.issue);
      if (!rules) {
        const why = `The label ${labels.join(', ')} cannot be used for this.`;
        return { ok: false, code: 'label_not_usable', why };
      }
      const allowed = checkEligibility(repo, now.issue, rules);
      if (!allowed.eligible) {
        leave(
          ...allowed.reasons.map(({ code, message }) => (code === 'text_about_security' ? A_HOLE : message)),
        );
        continue;
      }
      const [one] = await prepareOwn(repository, [{ kind: 'issue', number }], { fetch: fetcher });
      if (!one!.ok) leave(one!.why);
      // The label was for the words that were looked at.
      else if (one!.job.text_digest !== (await issueContentDigest(now.issue))) leave('it changed just now');
      else all.jobs.push(one!.job);
    }
    return { ok: true, ...all };
  } catch (error) {
    if (signal.aborted) return { ok: false, code: 'stopped', why: 'You stopped it.' };
    if (error instanceof Refused) return { ok: false, ...error.refusal };
    if (error instanceof Unanswered || error instanceof UpstreamError)
      return {
        ok: false,
        code: 'no_answer',
        why: 'GitHub gave no answer that can be used. Try again later.',
      };
    throw error;
  }
}

/** The oldest first. */
async function withLabels(
  fetcher: typeof fetch,
  repository: RepoRef,
  labels: readonly string[],
): Promise<{ found: { number: number; title: string }[]; more: boolean }> {
  const found = new Map<number, string>();
  let more = false;
  for (const label of labels)
    for (let page = 1; ; page++) {
      if (page > PAGES) {
        more = true;
        break;
      }
      const query = new URLSearchParams({
        ...{ labels: label, state: 'open', per_page: '100' },
        page: String(page),
      });
      const list = await readPublic(fetcher, `${repoPath(repository)}/issues?${query}`, ListSchema);
      if (!list) throw new Unanswered();
      for (const { number, title, pull_request } of list.data)
        if (pull_request === undefined || pull_request === null) found.set(number, title);
      if (!list.more) break;
    }
  const sorted = [...found].sort(([a], [b]) => a - b);
  return { found: sorted.map(([number, title]) => ({ number, title })), more };
}

// ---------------------------------------------------------------- one after the other

export interface ManyHooks {
  onStart?: (job: OwnJob, index: number) => void;
  /** Called after each one, so that the result is on the disk before the next begins. */
  onResult: (job: OwnJob, result: OwnResult) => void | Promise<void>;
  /** What `save` gave for this job before. */
  progressOf?: (job: OwnJob) => OwnProgress | null;
  /** The answers to `asks`, for this job alone. */
  answersOf?: (job: OwnJob) => FileAnswers | null;
  save?: (job: OwnJob, progress: OwnProgress) => void;
  /** A limit that the person set. Null or left out: none. */
  at_most?: number | null;
}

export interface ManyDone {
  why:
    | 'finished'
    /** The person stopped it. */
    | 'stopped'
    /** The allowance of their plan is used up. It goes on later with `left`. */
    | 'allowance'
    | 'at_most'
    /** The next ones would end the same way, for example because the assistant is not signed in. See the last result. */
    | 'same_problem';
  done: number;
  /** In the same order, first the one that was not finished. */
  left: OwnJob[];
}

/** These are about one issue. Every other reason to stop is looked up in the list for the background. */
const ABOUT_ONE: ReadonlySet<string> = new Set([
  ...['not_found', 'closed', 'other_kind', 'too_long', 'unreadable', 'sounds_like_a_hole', 'too_large'],
]);
/** The person reads why first, and this job is not among those that go on later. */
const NOT_AGAIN: ReadonlySet<string> = new Set([
  ...['agent_broke_rules', 'suspicious_project', 'provider_refused'],
]);

const endsAll = (code: string): boolean =>
  !ABOUT_ONE.has(code) && (AFTERWARDS as Readonly<Record<string, string>>)[code] !== 'go_on';

/** Uploads nothing: each change is read by the person and gets a yes of its own. */
export async function runMany(
  jobs: readonly OwnJob[],
  options: Omit<OwnOptions, 'progress' | 'save' | 'files'>,
  { onStart, onResult, progressOf, answersOf, save, at_most = null }: ManyHooks,
): Promise<ManyDone> {
  const key = repoKey(options.yes.repository);
  const wrong = jobs.find(({ repository }) => repoKey(repository) !== key);
  if (wrong) throw new TypeError('one series of jobs is for one project');
  for (const [index, job] of jobs.entries()) {
    const end = (why: ManyDone['why'], done = index): ManyDone => ({ why, done, left: jobs.slice(done) });
    if (options.signal.aborted) return end('stopped');
    if (at_most !== null && index >= at_most) return end('at_most');
    onStart?.(job, index);
    const files = answersOf?.(job);
    const result = await runOwn(job, {
      ...options,
      ...(files ? { files } : {}),
      progress: progressOf?.(job) ?? null,
      ...(save ? { save: (progress: OwnProgress) => save(job, progress) } : {}),
    });
    await onResult(job, result);
    if (options.signal.aborted) return end('stopped');
    if (result.outcome === 'waiting') return end('allowance');
    if (result.outcome === 'stopped' && endsAll(result.code))
      return end('same_problem', NOT_AGAIN.has(result.code) ? index + 1 : index);
  }
  return { why: 'finished', done: jobs.length, left: [] };
}
