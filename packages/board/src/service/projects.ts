import { type IssueList, UpstreamError } from '@invitedhands/github';
import {
  ApiError,
  type ClaimRequest,
  conditionStatus,
  excludingLabel,
  forVolunteers,
  needsPerson,
  type Policy,
  plannedCommands,
  type Reason,
  type ReasonCode,
  type RepoEntry,
  type RepoRef,
  RepoRefSchema,
  repoKey,
  repoProblems,
  sentencesOf,
  wantsVolunteers,
} from '@invitedhands/protocol';
import { namedIn, neededProfile } from '../assignment.ts';
import { type Project, refusals, sentencesToConfirm, unclearRules } from '../consent.ts';
import { chosen } from '../finding.ts';
import { LIMITS } from '../limits.ts';
import type { Caller, RepoFacts, RepoSummary, Stranger } from '../rows.ts';
import { type Board, parse } from './board.ts';
import { openLimit, weeklyCap } from './releasing.ts';

/** Projects that take part: adding, finding and reading them again. */

/** `from`: where to go on with the open pull requests, when there were more than one page last time. */
async function repoFacts(
  board: Board,
  ref: RepoRef,
  from: number | null = null,
): Promise<{ facts: RepoFacts; problems: Reason[] }> {
  const none = (problems: Reason[], project_id: number | null = null) => ({
    facts: { ...ref, ...NOTHING_THERE, project_id },
    problems,
  });
  const not = (code: ReasonCode, message: string) => none([{ code, message }]);
  const project = await board.projects.read(ref);
  // The same words for both. Our access to GitHub may show more than the person who asks can see.
  if (!project?.repo.is_public)
    return not('project_not_public', 'the repository does not exist or is not public');
  const { repo, consent, own } = project;
  if (repoKey(repo) !== repoKey(ref)) return not('project_moved', 'the repository was renamed or moved');
  const problems =
    consent.status === 'authorized'
      ? [repoProblems(repo), unclearRules(project, consent.policy) ?? []].flat()
      : refusals(project);
  const allowed = problems.length === 0;
  const checks = checksOf(project);
  const terms = consent.status === 'authorized' ? consent : own.ok && checks ? own : null;
  if (!terms) return none(problems, project.project_id);
  const { policy } = terms;
  const { reader } = board.options;
  const issuesWith = async (labels: string[] | undefined): Promise<IssueList> =>
    allowed && labels ? reader.listIssues(ref, labels) : { free: [], taken: [], more_open: false };
  const [listed, large] = await Promise.all([
    issuesWith(policy.tasks.eligible_labels),
    issuesWith(policy.plans?.eligible_labels),
  ]);
  // Somebody who works on an issue does not stand in the way of a plan for it.
  const plans = [...large.free, ...large.taken].sort((a, b) => a - b).slice(0, LIMITS.issuesKept.free);
  const named = policy.tasks.eligible_issues.filter((number) => !listed.taken.includes(number));
  const { free, taken } = issuesKept(
    { free: [...new Set([...listed.free, ...named])], taken: listed.taken },
    plans,
  );
  return {
    facts: {
      owner: repo.owner,
      name: repo.name,
      project_id: project.project_id,
      owner_account: project.owner_id,
      // A project can use this file for other things than help, and then nobody is asked to lend their AI.
      accepting: allowed && wantsVolunteers(policy),
      summary: {
        ...summaryFor(project, terms.policy, checks),
        ...{ taken, more_open: listed.more_open || large.more_open },
      },
      issues: [...free, ...taken],
      plans,
      pulls: checks ? await reader.listPullRequests(ref, checks.eligible_labels) : [],
      standing:
        own.ok && checks && checks.pull_requests !== 'labelled'
          ? await standingPulls(board, ref, own.policy, from)
          : null,
      named: await peopleIn(board, ref, policy),
    },
    // Such a project can still have its existing pull requests checked.
    problems: checks ? [] : problems,
  };
}

/** The taken ones are read when nothing else is left. So the maintainer learns why nobody gets them. */
function issuesKept(
  listed: Pick<IssueList, 'free' | 'taken'>,
  plans: number[],
): Pick<IssueList, 'free' | 'taken'> {
  const { free: most, least } = LIMITS.issuesKept;
  const without = (numbers: number[]): number[] => numbers.filter((number) => !plans.includes(number));
  const free = without(listed.free).slice(0, most);
  return { free, taken: without(listed.taken).slice(0, Math.max(0, least - free.length)) };
}

const NOTHING_THERE: Omit<RepoFacts, 'owner' | 'name' | 'project_id'> = {
  accepting: false,
  summary: null,
  issues: [],
  plans: [],
  pulls: [],
  standing: null,
  named: null,
};

/** Whether outsiders and agents may open pull requests says nothing about one that is there already. */
function checksOf({ repo, own }: Project): Policy['checks'] | null {
  if (!own.ok || !own.policy.enabled) return null;
  const problems = repoProblems({ ...repo, accepts_outside_pull_requests: true });
  return problems.length === 0 ? (own.policy.checks ?? null) : null;
}

/** What everybody can read about the rules of a project. */
function summaryFor(
  { repo, consent }: Project,
  policy: Policy,
  checks: Policy['checks'] | null,
): RepoSummary {
  const { tasks, plans, submission, invitation } = policy;
  const { condition } = invitation;
  const status = conditionStatus(policy, repo.license_spdx);
  return {
    types: tasks.types,
    test_profile: neededProfile(policy),
    own_commands: neededProfile(policy) !== null && plannedCommands(policy).length > 0,
    submission_mode: submission.mode,
    invitation: invitation.message ?? null,
    suggested_share_percent: invitation.suggested_share_percent ?? null,
    condition: condition && status !== 'none' ? { ...condition, status } : null,
    max_active: tasks.max_active,
    weekly_cap: weeklyCap(policy),
    max_open: openLimit(policy),
    checks: checks ? { max_active: checks.max_active, max_per_week: checks.max_per_week } : null,
    plans: plans ? { max_active: plans.max_active } : null,
    only: namedIn(policy).invited,
    needs_person:
      consent.status === 'authorized' &&
      tasks.types.every((type) => needsPerson(policy, sentencesToConfirm(consent, type))),
  };
}

/** Whom the policy names. Asks GitHub about new names, and about the others once a week. */
async function peopleIn(board: Board, ref: RepoRef, policy: Policy): Promise<RepoFacts['named']> {
  const { invited, trusted, security_by } = namedIn(policy);
  const all = [...new Set([invited, trusted, security_by].flatMap((names) => names ?? []))];
  const asked = all.length === 0 ? [] : await board.store.namesToLookUp(repoKey(ref), all);
  const accounts = [];
  for (let at = 0; at < asked.length; at += 100)
    accounts.push(...(await board.options.reader.readAccounts(asked.slice(at, at + 100))));
  const numbers = new Map(accounts.map(({ login, id }) => [login.toLowerCase(), id]));
  return { all, accounts: asked.map((login) => ({ login, id: numbers.get(login) ?? null })) };
}

/** Pull requests that the policy asks to check without a label, oldest first. One request, one page. */
async function standingPulls(
  board: Board,
  ref: RepoRef,
  policy: Policy,
  after: number | null,
): Promise<RepoFacts['standing']> {
  const now = board.now();
  const from = Math.max(after ?? 0, now - LIMITS.standingAgeMs);
  const page = await board.options.reader.listOpenPullRequests(ref, {
    created_from: from,
    quiet_since: now - LIMITS.standingQuietMs,
  });
  const kinds = policy.checks!.pull_requests === 'all' ? ['outside', 'member'] : ['outside'];
  return {
    from,
    next: page.next_from,
    pulls: page.pulls.flatMap(({ number, created_at, head_commit, author, author_kind, labels }) =>
      author && kinds.includes(author_kind ?? '') && excludingLabel(policy, labels) === null
        ? [{ number, created_at, head_commit, author: board.pulls.personOf(author) }]
        : [],
    ),
  };
}

/** Lists the issues right away: whoever registers a project wants to know whether something waits there. */
export async function registerRepository(
  board: Board,
  who: Caller | Stranger,
  body: unknown,
): Promise<RepoEntry> {
  const ref = parse(RepoRefSchema, body);
  const key = repoKey(ref);
  const known = await board.store.prepareRegistration(who, key);
  if (known) return known;
  const { facts, problems } = await repoFacts(board, ref);
  const stranger = !('device_id' in who);
  if (facts.summary && problems.length === 0)
    return board.store.saveRepository(stranger ? 'stranger' : who, facts);
  const said = forVolunteers(problems);
  const detail = `${sentencesOf(problems).join('; ')}.`;
  if (stranger) await board.store.refuseRegistration(key, said, detail);
  throw new ApiError('unprocessable', said, detail);
}

/** The lists of known projects are read when somebody looks for work, and seldom. */
export async function refreshStale(
  board: Board,
  request: Pick<ClaimRequest, 'repositories' | 'roles'>,
  caller?: Caller,
): Promise<boolean> {
  const due = await board.store.takeStaleRepositories(
    request.repositories.map(repoKey),
    request.roles.includes('implementer'),
    caller,
  );
  for (const ref of due) {
    try {
      await readStates(board, ref, ref.pulls, caller);
      const { facts } = await repoFacts(board, ref, ref.standing_from);
      await board.store.refreshRepository({ ...facts, owner: ref.owner, name: ref.name }, caller);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      await board.store.backOff(repoKey(ref), error.retry_after_s, caller);
    }
  }
  return due.length > 0;
}

/** What became of these pull requests, in one request for all of them. Room for new work depends on it. */
export async function readStates(
  board: Board,
  { owner, name }: RepoRef,
  numbers: number[],
  caller?: Caller,
): Promise<void> {
  if (numbers.length === 0) return;
  const asked_at = board.now();
  const states = await board.options.reader.pullRequestStates({ owner, name }, numbers);
  await board.store.recordStates(repoKey({ owner, name }), { numbers, asked_at }, states, caller);
}

/** See `finding.ts`. */
export async function findProjects(board: Board): Promise<void> {
  const search = await board.store.nextSearch();
  if (!search) return;
  const { projects, next_from } = await board.options.reader.findProjects(search.kind, search.from);
  const walk = search.from === null ? null : { kind: search.kind, next: next_from };
  const waiting = await board.store.notKnownYet(projects, walk);
  const project = chosen(waiting, search.isForOldest);
  if (!project) return;
  await board.store.lookedFor(project);
  const found = await repoFacts(board, project).catch(async (error: unknown) => {
    await board.store.couldNotLook(project);
    throw error;
  });
  if (found.facts.accepting) await board.store.saveRepository('stranger', found.facts);
}
