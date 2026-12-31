import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import {
  type Claim,
  checkEligibility,
  claimsOf,
  type IssueSnapshot,
  isSaid,
  POLICY_PATH,
  type Policy,
  PRODUCT,
  parsePolicy,
  type Refusal,
  type RepoRef,
  type RepoSnapshot,
  refusalOf,
  repoProblems,
  say,
  sentenceOf,
} from '@invitedhands/protocol';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { parseRepoName } from '../discovery/repository-url.ts';
import { type Events, eventsOf, IssueSchema, RepositorySchema, TooLong, toIssue } from '../github-issue.ts';
import { FileSchema, publicFile, readPublic, repoPath, Unanswered } from '../github-public.ts';
import { wrongNameAt } from '../policy/wrong-name.ts';
import { plural } from '../terminal.ts';
import { isFoundByLabel } from './labels.ts';
import {
  type Answered,
  MOST_PULLS,
  type Project,
  type PullsToCheck,
  pullsToCheck,
} from './pulls-to-check.ts';

/**
 * The board only looks at an issue when a volunteer comes. So a project without volunteers would never learn why nobody
 * can start, and that is every project on its first day. Here the maintainer's own computer looks, with the same rules
 * and the same words, at what everybody can see. GitHub answers 60 such questions an hour, so it asks few.
 */

const { bin } = PRODUCT;
/** Each needs one or two questions. */
const MOST = 10;
const PER_PAGE = 50;
/** So many issues with one label the board sees. */
const SEEN_BY_BOARD = 100;
/** Also on the page of the board. */
export const MANY_OPEN = `More than ${SEEN_BY_BOARD} open issues have your label, and the board sees only the oldest ${SEEN_BY_BOARD}. Each newer one waits until an older one is closed or loses the label.`;

export interface Seen {
  number: number;
  title: string;
}
export interface OwnLook {
  /** Volunteers can start on them, as far as GitHub shows. Whether somebody has begun, only the board knows. */
  open: Seen[];
  refused: (Seen & { refusal: Refusal })[];
  /** Those with a label for a check. */
  pulls: PullsToCheck;
  /** Who wrote that they want to do an issue themselves, by its number. */
  people: Map<number, string>;
  /** Of those that were left out as well, because the board does not send every title. */
  titles: ReadonlyMap<number, string>;
  /** What holds for the whole project, or what this look leaves out. Our own words. */
  said: string[];
  findable: Findable;
  /** False when GitHub did not say everything. Then nobody may read that nothing waits. */
  whole: boolean;
}
/** How a board can learn of the project. `not_yet`: nothing can be found before the project and its policy work. */
export type Findable = 'by_label' | 'by_name' | 'not_yet' | 'unknown';
type Issue = z.infer<typeof IssueSchema>;

const CommentsSchema = z.array(
  z.object({
    user: z.object({ login: z.string(), type: z.string() }).nullable(),
    created_at: z.string(),
    body: z.string().nullish(),
    /** Set when somebody has hidden it. That is how a maintainer ends such a claim. */
    minimized: z.unknown().optional(),
  }),
);

const NO_PULLS: PullsToCheck = { open: [], refused: [], more: false };
export const noLook = (...said: string[]): OwnLook => ({
  ...{ open: [], refused: [], pulls: NO_PULLS },
  ...{ people: new Map(), titles: new Map(), said, findable: 'not_yet', whole: true },
});

export interface Known {
  /** What the board says about it is newer or knows more, so it is not looked at twice. */
  numbers: ReadonlySet<number>;
  /** Somebody wants to do these. The board does not say who. */
  wanted: readonly number[];
  /** Pull requests that were checked, or are being checked. */
  answered: Answered;
}
/** Without a board. */
const NOTHING_KNOWN: Known = { numbers: new Set(), wanted: [], answered: new Map() };

const MOST_REMEMBERED = 200;
/** What this program has read since it was started. Each question less is one more for the next look. */
interface Read {
  /** By the time of the last change of an issue, because every new event is one. */
  events: Map<string, Events | 'too_long'>;
  last: { of: string; look: OwnLook } | null;
}
const HAS_READ = new WeakMap<Context, Read>();
function readBy(ctx: Context): Read {
  const read = HAS_READ.get(ctx) ?? { events: new Map(), last: null };
  HAS_READ.set(ctx, read);
  return read;
}

/** For when only the answer of the board can have changed. */
export function lastLook(ctx: Context, repo: RepoRef): OwnLook | null {
  const { last } = readBy(ctx);
  return last?.of === repoPath(repo) ? last.look : null;
}

const FEW_ANSWERS = 'Without a login it answers 60 questions an hour. Try again later.';

export async function ownLook(ctx: Context, repo: RepoRef, known: Known): Promise<OwnLook> {
  const read = readBy(ctx);
  try {
    const seen = await look(ctx, repo, known);
    read.last = seen.whole ? { of: repoPath(repo), look: seen } : null;
    return seen;
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    const said = `GitHub did not answer now, so this computer could not look at your issues. ${FEW_ANSWERS}`;
    return { ...noLook(said), findable: 'unknown', whole: false };
  }
}

export const ASK_LOOK =
  'When your label is on the issue, this computer can look whether volunteers can start on it. It asks GitHub without a login.';

/** For `policy preview`. `problem`: nothing of this project can start at all. */
export async function previewHere(ctx: Context, repo: RepoRef) {
  const { open, refused, pulls, said } = await ownLook(ctx, repo, NOTHING_KNOWN);
  const good = (is_pull_request: boolean) => (one: Seen) => ({
    ...{ number: one.number, title: one.title, is_pull_request, qualifies: true, reasons: [] as string[] },
  });
  const bad = (is_pull_request: boolean) => (one: Seen & { refusal: Refusal }) => ({
    ...{ number: one.number, title: one.title, is_pull_request, qualifies: false },
    reasons: [sentenceOf(one.refusal.reason)],
  });
  const issues = [
    ...[...open.map(good(false)), ...pulls.open.map(good(true))],
    ...[...refused.map(bad(false)), ...pulls.refused.map(bad(true))],
  ];
  return {
    repository: `${repo.owner}/${repo.name}`,
    problem: issues.length === 0 && said.length > 0,
    said,
    issues,
    left_out: `This looks at the ${MOST} newest issues and at ${MOST_PULLS} pull requests with your labels, the newest and the oldest. Which files a pull request changes is only read when a volunteer comes.`,
  };
}

/** Right after an issue was written, while the maintainer still knows what they did. */
export async function lookAtNew(
  ctx: Context,
  repo: RepoRef,
  title: string,
): Promise<{ ready: boolean; lines: string[] }> {
  const found = await ownLook(ctx, repo, NOTHING_KNOWN);
  const same = (one: Seen): boolean => one.title.trim() === title.trim();
  const open = found.open.find(same);
  if (open) return { ready: true, lines: [`Volunteers can start on #${open.number} now.`] };
  const refused = found.refused.find(same);
  if (refused)
    return {
      ready: false,
      lines: [`Nobody can start on #${refused.number} yet.`, sentenceOf(refused.refusal.reason)],
    };
  return {
    ready: false,
    lines:
      found.said.length > 0
        ? found.said
        : [
            'GitHub shows no open issue with this title and your label. Is the label on it? It can take a minute until GitHub shows it.',
          ],
  };
}

/** Whoever works in a copy stands in its folder, and means the project itself. */
function original(parent: z.infer<typeof RepositorySchema>['parent']): string {
  const repo = parent ? parseRepoName(parent.full_name) : null;
  return repo ? ` The project itself: ${bin} inbox ${repo.owner}/${repo.name}` : '';
}

/** The project and its policy, or the sentence that says why nothing can start there. */
async function readProject(fetcher: typeof fetch, repo: RepoRef): Promise<Omit<Project, 'events'> | string> {
  const root = repoPath(repo);
  const project = await readPublic(fetcher, root, RepositorySchema);
  if (!project) return sentenceOf(say('project_not_public'));
  const facts = project.data;
  const snapshot: RepoSnapshot = {
    ...{ owner: facts.owner.login, name: facts.name, default_branch: facts.default_branch },
    ...{ is_public: !facts.private, is_archived: facts.archived, is_disabled: facts.disabled },
    ...{ is_fork: facts.fork, head: '0'.repeat(40), license_spdx: null, policy_text: null },
    accepts_outside_pull_requests:
      facts.has_pull_requests !== false && (facts.pull_request_creation_policy ?? 'all') === 'all',
  };
  const closed = refusalOf(repoProblems(snapshot));
  if (closed) return `${sentenceOf(closed.reason)}${original(facts.parent)}`;
  const text = await publicFile(fetcher, repo, POLICY_PATH);
  if (text === null)
    return `${sentenceOf(say('policy_missing'))} ${(await wrongNameAt(fetcher, repo)) ?? `To write it: ${bin} policy init`}`;
  const parsed = await parsePolicy(text);
  if (!parsed.ok) return `${sentenceOf(say('policy_has_mistakes'))} To see it: ${bin} policy check`;
  return parsed.policy.enabled
    ? { fetcher, root, snapshot, policy: parsed.policy }
    : sentenceOf(say('policy_off'));
}

/** What could not be read. The rest is still worth something. */
interface Gaps {
  /** Their history at GitHub is too long. */
  long: number[];
  /** GitHub has stopped answering, so nothing more is asked. */
  silent: boolean;
}

async function unlessSilent<T>(gaps: Gaps, ask: () => Promise<T>): Promise<T | null> {
  if (gaps.silent) return null;
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    gaps.silent = true;
    return null;
  }
}

function eventsBy(
  { events: read }: Read,
  fetcher: typeof fetch,
  root: string,
  gaps: Gaps,
): Project['events'] {
  return async ({ number, updated_at: changed }) => {
    const at = `${root}/issues/${number}`;
    const key = `${at} ${changed}`;
    const seen =
      read.get(key) ??
      (await unlessSilent(gaps, () =>
        eventsOf(fetcher, at).catch((error: unknown) => {
          if (error instanceof TooLong) return 'too_long' as const;
          throw error;
        }),
      ));
    // An assistant can keep this program running for weeks.
    if (read.size >= MOST_REMEMBERED) read.clear();
    if (seen !== null && changed !== undefined) read.set(key, seen);
    if (seen === 'too_long') gaps.long.push(number);
    return seen === 'too_long' ? null : seen;
  };
}

function aboutGaps({ long, silent }: Gaps): string[] {
  const names = long.map((number) => `#${number}`).join(', ');
  return [
    ...(long.length === 0
      ? []
      : [
          `This computer cannot tell anything about ${names}, because there is too much to read about ${long.length === 1 ? 'it' : 'them'} at GitHub.`,
        ]),
    ...(silent ? [`GitHub stopped answering, so something can be missing here. ${FEW_ANSWERS}`] : []),
  ];
}

async function look(ctx: Context, repo: RepoRef, known: Known): Promise<OwnLook> {
  const { fetch: fetcher } = ctx.deps;
  const facts = await readProject(fetcher, repo);
  if (typeof facts === 'string') return noLook(facts);
  const { root, policy } = facts;
  const gaps: Gaps = { long: [], silent: false };
  const project = { ...facts, events: eventsBy(readBy(ctx), fetcher, root, gaps) };
  const findable: Findable = isFoundByLabel(policy) ? 'by_label' : 'by_name';
  const wantsIssues = policy.tasks.types.length > 0;
  if (!wantsIssues && !policy.checks) return { ...noLook(), findable };
  if (await hasRulesForPeople(fetcher, root, policy))
    return { ...noLook(sentenceOf(say('rules_for_people'))), findable };
  const pulls = (await unlessSilent(gaps, () => pullsToCheck(project, known))) ?? NO_PULLS;
  const issues = wantsIssues ? await lookAtIssues(project, known, ctx.deps.now(), gaps) : noLook();
  return {
    ...{ ...issues, pulls, findable, whole: gaps.long.length === 0 && !gaps.silent },
    said: [...issues.said, ...aboutPulls(pulls, policy), ...aboutGaps(gaps)],
  };
}

function aboutPulls({ more, open }: PullsToCheck, { checks }: Policy): string[] {
  const at_once = checks?.max_active ?? 1;
  return [
    ...(more
      ? [`There are more pull requests with your label. Your computer looked at ${MOST_PULLS} of them.`]
      : []),
    ...(open.length > at_once
      ? [
          `Volunteers check ${plural(at_once, 'pull request')} at a time in your project, and the others wait. "checks.max_active" in your policy changes that.`,
        ]
      : []),
  ];
}

async function lookAtIssues(project: Project, known: Known, now: number, gaps: Gaps): Promise<OwnLook> {
  const { fetcher, root, snapshot, policy } = project;
  const all_of_them = await unlessSilent(gaps, () => labelled(fetcher, root, policy, known.numbers));
  if (!all_of_them) return noLook();
  const { issues, titles, more, many } = all_of_them;
  const all = `There are more issues with your label. Your computer looked at the ${MOST} newest ones.`;
  const found = { ...noLook(...(many ? [MANY_OPEN] : []), ...(more ? [all] : [])), titles };
  const approved: Claimed[] = [];
  for (const issue of issues) {
    const { number, title } = issue;
    const seen = await approvedOrWhyNot(project, issue, now, gaps);
    if (!('refusal' in seen)) approved.push(seen);
    else if (seen.refusal) found.refused.push({ number, title, refusal: seen.refusal });
  }
  for (const { issue, claims: some } of approved) {
    const { number, title } = issue;
    const claims = some.filter((claim) => holds(approved, claim));
    const verdict = checkEligibility(snapshot, { ...issue, claimed: claims }, policy);
    const refusal = verdict.eligible ? null : refusalOf(verdict.reasons);
    if (!refusal) found.open.push({ number, title });
    else {
      found.refused.push({ number, title, refusal });
      if (claims[0] && isSaid(refusal.reason, 'wanted_by_somebody'))
        found.people.set(number, claims[0].login);
    }
  }
  for (const number of known.wanted.slice(0, 5)) {
    const [first] = (await unlessSilent(gaps, () => claimsAt(fetcher, root, number, now))) ?? [];
    if (first) found.people.set(number, first.login);
  }
  return found;
}

/** An issue that nothing else is wrong with, and who wrote that they want to do it. */
interface Claimed {
  issue: IssueSnapshot;
  claims: Claim[];
}

/** `refusal` is null when there is nothing to tell the maintainer. */
async function approvedOrWhyNot(
  { fetcher, root, snapshot, policy, events }: Project,
  issue: Issue,
  now: number,
  gaps: Gaps,
): Promise<Claimed | { refusal: Refusal | null }> {
  const refused = (seen: IssueSnapshot): { refusal: Refusal | null } | null => {
    const verdict = checkEligibility(snapshot, seen, policy);
    return verdict.eligible ? null : { refusal: refusalOf(verdict.reasons) };
  };
  // Most reasons show without the history of the issue, and each question less leaves one for the next issue.
  const early = refused(asIfApproved(issue, policy, now));
  if (early) return early;
  const happened = await events(issue);
  if (!happened) return { refusal: null };
  const seen = toIssue(issue, happened);
  const late = refused(seen);
  if (late) return late;
  const claims =
    (issue.comments ?? 0) > 0
      ? await unlessSilent(gaps, () => claimsAt(fetcher, root, issue.number, now))
      : [];
  return claims === null ? { refusal: null } : { issue: seen, claims };
}

/** One person holds at most two issues of a project with a comment, the oldest ones. The board counts the same way. */
function holds(all: readonly { claims: Claim[] }[], { login, since }: Claim): boolean {
  const same = all.flatMap(({ claims }) =>
    claims.filter((one) => one.login.toLowerCase() === login.toLowerCase()),
  );
  return same.filter((one) => one.since < since).length < 2;
}

/** Software cannot tell a ban in such a file from a welcome, so nobody starts until the policy names it. */
async function hasRulesForPeople(fetcher: typeof fetch, root: string, policy: Policy): Promise<boolean> {
  if (policy.submission.mode === 'preview') return false;
  const named = new Set(policy.guidelines.map((file) => file.toLowerCase()));
  for (const path of PROSE_FILES)
    if (!named.has(path.toLowerCase()) && (await readPublic(fetcher, `${root}/contents/${path}`, FileSchema)))
      return true;
  return false;
}

/** The newest first, because that is what the maintainer has just asked for. */
async function labelled(
  fetcher: typeof fetch,
  root: string,
  { tasks }: Policy,
  known: ReadonlySet<number>,
): Promise<{ issues: Issue[]; titles: ReadonlyMap<number, string>; more: boolean; many: boolean }> {
  const all = new Map<number, Issue>();
  const titles = new Map<number, string>();
  let more = false;
  let many = false;
  const take = (issue: Issue): void => {
    if (issue.pull_request !== undefined) return;
    titles.set(issue.number, issue.title);
    if (!known.has(issue.number)) all.set(issue.number, issue);
  };
  for (const label of tasks.eligible_labels.slice(0, 5)) {
    const query = new URLSearchParams({ labels: label, state: 'open', per_page: String(PER_PAGE) });
    const page = await readPublic(fetcher, `${root}/issues?${query}`, z.array(IssueSchema));
    for (const issue of page?.data ?? []) take(issue);
    more ||= page?.more ?? false;
    // GitHub counts pull requests as well. Where there are some, nobody can tell from this how many issues there are.
    many ||=
      ((page?.last ?? 0) - 1) * PER_PAGE >= SEEN_BY_BOARD &&
      !page?.data.some((issue) => issue.pull_request !== undefined);
  }
  for (const number of tasks.eligible_issues.filter((one) => !all.has(one) && !known.has(one)).slice(0, 5)) {
    const one = await readPublic(fetcher, `${root}/issues/${number}`, IssueSchema);
    if (one?.data.state === 'open') take(one.data);
  }
  const issues = [...all.values()].sort((one, other) => other.number - one.number);
  return { issues: issues.slice(0, MOST), titles, more: more || issues.length > MOST, many };
}

/** The issue with a label that nothing is wrong with. */
function asIfApproved(issue: Issue, { tasks }: Policy, now: number): IssueSnapshot {
  const seen = toIssue(issue, []);
  const actor = tasks.approvers[0] ?? 'maintainer';
  return { ...seen, label_events: seen.labels.map((label) => ({ label, actor, at: now })) };
}

async function claimsAt(fetcher: typeof fetch, root: string, issue: number, now: number): Promise<Claim[]> {
  // Older ones do not count any more in any case.
  const since = new Date(now - 30 * 24 * 60 * 60_000).toISOString();
  const query = new URLSearchParams({ since, per_page: '100' });
  const page = await readPublic(fetcher, `${root}/issues/${issue}/comments?${query}`, CommentsSchema);
  const comments = (page?.data ?? []).filter(({ minimized }) => minimized == null);
  return claimsOf(
    comments.map(({ user, created_at, body }) => ({
      ...{ login: user?.login ?? null, is_bot: user && user.type !== 'User' },
      ...{ at: Date.parse(created_at), text: body ?? '' },
    })),
    now,
  );
}
