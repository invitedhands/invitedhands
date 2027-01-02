import { UpstreamError } from '@invitedhands/github';
import {
  ApiError,
  type Changeset,
  type ClaimRequest,
  ClaimRequestSchema,
  type CountedAttestation,
  canonicalJson,
  forVolunteers,
  type GateResult,
  issueContentDigest,
  needsPerson,
  PLATFORM_LIMITS,
  type Policy,
  type Reason,
  type ReasonCode,
  randomToken,
  repoKey,
  type Said,
  say,
  sha256,
  type TaskEnvelope,
  taskDigest,
  type Work,
} from '@invitedhands/protocol';
import { namedIn, neededProfile, whoAsked } from '../assignment.ts';
import { changesetText, outlineText } from '../changeset.ts';
import {
  type Attempt,
  type Obstacles,
  type OpenIssue,
  refusals,
  sentencesToConfirm,
  type Wanted,
  wantedAs,
} from '../consent.ts';
import { ODD_TITLE, ownChecksOf, ownFromForVersion, taskOf } from '../envelope.ts';
import { partOffer } from '../goals.ts';
import { GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import { listText } from '../results.ts';
import {
  approvalOf,
  type Caller,
  type ClaimPlan,
  type Grant,
  type ImplementationOption,
  type LeaseContext,
  type Material,
  type NewerCode,
  type NewTask,
  type PullOption,
  type WorkParts,
} from '../rows.ts';
import { unreadable } from '../slow-policies.ts';
import { type Board, parse, RawJson } from './board.ts';
import { stillWanted } from './deciding.ts';
import { spokenFor } from './people-first.ts';
import { refreshStale } from './projects.ts';
import { hasSay } from './reading.ts';
import { confirmations, openLimit, weeklyCap } from './releasing.ts';

/** Handing out work. */

export async function claim(board: Board, signed: Caller, body: unknown): Promise<RawJson> {
  const caller: Caller = { ...signed, request: randomToken() };
  const request = parse(ClaimRequestSchema, body);
  if (request.issue !== undefined) {
    if (request.roles.some((role) => role !== 'implementer'))
      throw new ApiError(
        'bad_request',
        say('request_not_accepted'),
        'Only an implementer may name an issue. Reviews are assigned.',
      );
    if (request.repositories.length !== 1)
      throw new ApiError(
        'bad_request',
        say('request_not_accepted'),
        'Name exactly one repository together with the issue.',
      );
  }
  if (request.finish && (request.repositories.length === 0 || request.issue !== undefined))
    throw new ApiError(
      'bad_request',
      say('request_not_accepted'),
      'Name the projects whose checks you want to finish, and the number inside of `finish`.',
    );
  if (request.finish?.issue !== undefined && request.repositories.length !== 1)
    throw new ApiError(
      'bad_request',
      say('request_not_accepted'),
      'Name exactly one repository together with the number.',
    );
  let refreshed = false;
  let looked = false;
  let refused = false;
  const except: string[] = [];
  for (let round = 0; round < LIMITS.claimRounds; round++) {
    const plan = await board.store.planClaim(caller, request, looked, except);
    if ('stale' in plan && plan.stale && !refreshed) {
      refreshed = true;
      if (await refreshStale(board, request, caller)) continue;
    }
    // Whoever names a project wants to know what is wrong with it. Everybody else only wants work.
    if (plan.kind === 'none')
      return idle(
        request.repositories.length > 0
          ? [...(refused ? [say('pull_request_cannot_be_checked')] : []), ...plan.reasons]
          : plan.reasons,
        plan.retry_after_s,
      );
    if (plan.kind === 'check') {
      looked = true;
      refused = await lookAtPullRequests(board, caller, plan.options);
      // The seats of a pull request that was accepted are handed out like all others.
      continue;
    }
    if (plan.kind === 'work') return assigned(plan.work);
    if (plan.kind === 'implement') return startImplementation(board, caller, plan, request);
    let grant: Grant | null;
    try {
      grant =
        plan.kind === 'version'
          ? await startVersion(board, caller, plan, request)
          : await startReview(board, caller, plan, request);
    } catch (error) {
      if (error instanceof UpstreamError) return idle([unreadable(error)], error.retry_after_s);
      throw error;
    }
    if (grant && 'work' in grant) return assigned(grant.work);
    // Another change may be something for them. Whoever named this one wants to know why not.
    const others =
      plan.kind === 'version' ? request.issue === undefined : plan.assigned !== 'own' && plan.asks !== null;
    if (others) {
      except.push(plan.task_id);
      continue;
    }
    if (grant) return idle([grant.refused]);
    // The offer disappeared while GitHub was being read. Look again.
  }
  return idle([say('nothing_waiting')]);
}

/** Stops at the first one that can be checked: whoever asked can only take one seat. Returns whether others cannot. */
async function lookAtPullRequests(board: Board, caller: Caller, options: PullOption[]): Promise<boolean> {
  const device = caller.device_id;
  let refused = false;
  for (const option of options) {
    if (!(await board.store.takePullRequest(caller, option.repo, option.number))) continue;
    const count = (requests: number) =>
      correctCount(board, device, requests, GITHUB_REQUESTS.new_pull_request);
    try {
      const { result, requests } = await board.pulls.assess(option);
      await count(requests);
      if (result && 'reasons' in result) {
        await board.store.refusePullRequest(caller, result);
        refused = true;
      } else if (result && (await board.store.acceptPullRequest(caller, result))) break;
      else await board.store.leavePullRequest(caller, option.repo, option.number, result !== null);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      // The project could not be read, and that was one.
      await count(1);
      await board.store.leavePullRequest(caller, option.repo, option.number, true);
      await board.store.backOff(option.repo, error.retry_after_s, caller);
    }
  }
  return refused;
}

/** `counted` before, because many claims at the same moment could cause any number of requests. */
async function correctCount(board: Board, device: string, requests: number, counted: number): Promise<void> {
  if (requests !== counted) await board.store.countRequests(device, requests - counted);
}

/** What the project's rules about people and other platforms say about this attempt. */
export function attemptOf(
  board: Board,
  stage: Attempt['stage'],
  device: string,
  work: Pick<Attempt, 'type' | 'provider' | 'paths'> & { repo: string; task?: string },
): Attempt {
  const { repo, task, ...rest } = work;
  return {
    ...rest,
    stage,
    now: board.now(),
    contributor: () => board.store.contributor(device, repo, task),
  };
}

/** The next version of a change that went back, for whoever is there. */
async function startVersion(
  board: Board,
  caller: Caller,
  { task_id, by_project, asks }: Extract<ClaimPlan, { kind: 'version' }>,
  { provider, alone, plans, repositories, issue }: ClaimRequest,
): Promise<Grant | null> {
  const now = board.now();
  // A project can ask for something that only this person cannot do. Then its files are not read again so soon.
  const mine = `${caller.device_id}${alone ? ' alone' : ''} ${task_id}`;
  const before = board.unavailable.get(mine);
  if (issue === undefined && (before ?? 0) > now) return { refused: say('nothing_waiting') };
  if (asks && !(await hasSay(board, asks, asks.repository))) return { refused: say('issue_asks_project') };
  const material = await board.store.material(task_id);
  const project = material && (await stillWanted(board, material));
  if (!project) return null;
  const { task } = material;
  const no = (refused: Said): Grant => {
    board.unavailable.set(mine, now + LIMITS.listRefreshMs);
    return { refused };
  };
  if (alone && needsPerson(project.consent.policy, confirmations(project, task.type)))
    return no(say('person_has_to_sign'));
  const attempt = attemptOf(board, 'lease', caller.device_id, {
    repo: task.repo,
    task: task.id,
    type: task.type as Attempt['type'],
    provider,
  });
  const { reasons } = await board.projects.obstacles(project, attempt);
  if (reasons.length > 0) return no(forVolunteers(reasons));
  return board.store.grantVersion(
    caller,
    { task_id, version: task.version, by_project, keys: repositories.map(repoKey), plans: plans === true },
    await onNewerCode(board, material, project),
  );
}

/**
 * The same change on the code that the project has now, or null when nothing has to be done. Its files are the same there,
 * because `stillWanted` has compared them. So a test that somebody of the project has corrected at GitHub counts from the
 * next version on, and nobody writes for code that is weeks old. The last part of a goal is about one range of commits,
 * and a plan about the commit that it was written for.
 */
async function onNewerCode(
  board: Board,
  { task, envelope }: Material,
  { repo, consent }: OpenIssue,
): Promise<NewerCode | null> {
  const known = JSON.parse(envelope) as TaskEnvelope;
  const moved_code = repo.head !== known.baseline.commit && known.type !== 'plan' && !known.part?.last;
  const own_from =
    known.own_checks !== undefined
      ? ownFromForVersion(task.own_from, consent.policy, board.now())
      : task.own_from;
  const moved_own = known.own_checks !== undefined && own_from !== known.own_checks.from;
  if (!moved_code && !moved_own) return null;
  const now: TaskEnvelope = {
    ...known,
    ...(moved_code && { baseline: { ...known.baseline, commit: repo.head } }),
    ...(moved_own && { own_checks: { ...known.own_checks!, from: own_from } }),
  };
  const text = {
    envelope: canonicalJson(now),
    task_digest: await taskDigest(now),
    ...(moved_own && { own_from }),
  };
  if (!moved_code || task.candidate_digest === null) return { ...text, candidate: null };
  const changeset = (await board.store.material(task.id, true))?.changeset;
  if (!changeset) return moved_own ? { ...text, candidate: null } : null;
  const moved: Changeset = { ...(JSON.parse(changeset) as Changeset), baseline_commit: repo.head };
  const written = changesetText(moved);
  return {
    ...text,
    candidate: { digest: await sha256(written), changeset: written, outline: outlineText(moved) },
  };
}

async function startReview(
  board: Board,
  caller: Caller,
  choice: Extract<ClaimPlan, { kind: 'review' }>,
  request: ClaimRequest,
): Promise<Grant | null> {
  const { asks } = choice;
  if (asks && !(await hasSay(board, asks, asks.repository))) return { refused: say('own_checks_not_yours') };
  // A review of something the maintainer no longer wants would waste somebody's donation.
  if (choice.facts_stale) {
    const material = await board.store.material(choice.task_id);
    if (!material || !(await stillWanted(board, material))) return null;
  }
  return board.store.grantReview(
    caller,
    {
      task_id: choice.task_id,
      seat: choice.seat,
      checked: choice.facts_stale,
      assigned: choice.assigned,
    },
    request,
  );
}

async function startImplementation(
  board: Board,
  caller: Caller,
  plan: Extract<ClaimPlan, { kind: 'implement' }>,
  request: ClaimRequest,
): Promise<RawJson> {
  const now = board.now();
  const named = request.issue !== undefined;
  const id = (option: ImplementationOption): string => `${option.repo}#${option.issue}`;
  // The person may come back a minute later.
  const who = `${caller.device_id}${request.alone ? ' alone' : ''}`;
  const mine = (option: ImplementationOption): string => `${who} ${id(option)}`;
  const waits = (key: string): boolean => (board.unavailable.get(key) ?? 0) > now;
  const worthTrying = named
    ? plan.options
    : plan.options.filter((option) => !waits(id(option)) && !waits(mine(option)));
  let reasons = [say('nothing_waiting')];
  const later: NewTask[] = [];
  for (const option of worthTrying.slice(0, LIMITS.issueReadsPerClaim)) {
    const aside = await board.store.takeIssue(caller, option.repo, option.issue);
    if (aside !== null) {
      if (named) reasons = [aside];
      continue;
    }
    let offer: NewTask | (Obstacles & { title: string | null });
    try {
      offer = await offerFor(board, option, caller, request);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      await board.store.leaveIssue(caller, option.repo, option.issue);
      await board.store.backOff(option.repo, error.retry_after_s, caller);
      reasons = [unreadable(error)];
      continue;
    }
    if ('reasons' in offer) {
      // What is in the way of one person is nothing that the maintainer has to know.
      await board.store.leaveIssue(caller, option.repo, option.issue, offer.personal ? null : offer);
      board.unavailable.set(offer.personal ? mine(option) : id(option), now + LIMITS.listRefreshMs);
      if (named) reasons = [forVolunteers(offer.reasons)];
      continue;
    }
    // Now we know who asks. Whoever adds one organization after the other had their turn with another project.
    const { asked_by, asked_by_account } = offer;
    const lacksAccount =
      option.asked_by === asked_by && option.asked_by_account === null && asked_by_account !== null;
    if (asked_by !== null && (option.asked_by === null || lacksAccount)) {
      const first = await board.store.noteAsker(option.repo, asked_by, asked_by_account);
      if (!first && request.repositories.length === 0) {
        later.push(offer);
        // It has been read, so somebody else may have it meanwhile.
        await board.store.leaveIssue(caller, option.repo, option.issue);
        continue;
      }
    }
    const grant = await board.store.grantImplementation(caller, offer);
    if ('work' in grant) return assigned(grant.work);
    await board.store.leaveIssue(caller, option.repo, option.issue);
    if (named) reasons = [grant.refused];
  }
  // Nobody else waits.
  for (const offer of later) {
    const grant = await board.store.grantImplementation(caller, offer);
    if ('work' in grant) return assigned(grant.work);
  }
  return idle(reasons, plan.retry_after_s);
}

type Unavailable = Obstacles & { title: string | null };

/** Reads the issue as it is right now and turns it into a task, or says why it is not available. */
async function offerFor(
  board: Board,
  option: ImplementationOption,
  caller: Caller,
  request: ClaimRequest,
): Promise<NewTask | Unavailable> {
  const wanted = await wantedNow(board, option, caller, request);
  if ('reasons' in wanted) return wanted;
  const { project, type, acceptance, title, contentDigest, approval, epoch } = wanted;
  const { repo, issue, consent } = project;
  const { policy } = consent;
  const refuse = (reason: Reason): Unavailable => ({ reasons: [reason], personal: false, title });
  const place = type === 'plan' ? null : await placeOf(board, option.repo, project);
  if (place && 'waits' in place) return refuse(place.waits);
  const isPlan = type === 'plan';
  const asker = whoAsked(issue, (isPlan ? policy.plans! : policy.tasks).eligible_labels);
  const asked_by = asker?.login ?? null;
  const { own_checks, own_from } = isPlan
    ? { own_checks: null, own_from: null }
    : ownChecksOf(policy, repo.owner, asked_by, board.now());
  const task = await taskOf(project, consent, issue, contentDigest, {
    epoch,
    type,
    baseline: { branch: repo.default_branch, commit: repo.head },
    ...(place && { part: place.part }),
    acceptance_criteria: acceptance,
    ...(own_checks && { own_checks }),
  });
  if (!task) return refuse(ODD_TITLE);
  return {
    repo: option.repo,
    issue: option.issue,
    epoch,
    approval,
    type,
    title,
    part_of: issue.part_of ?? null,
    free_parts: place?.free_parts ?? null,
    built_by: place?.built_by ?? null,
    ...task,
    ...namedIn(policy, isPlan),
    by_licence: policy.invitation.condition !== undefined,
    asked_by,
    asked_by_account: asker?.account ?? null,
    own_from,
    profile: isPlan ? null : neededProfile(policy),
    ...limitsOf(policy, isPlan),
  };
}

/** A plan changes nothing and never becomes a pull request, so the limits for those do not hold for it. */
function limitsOf(policy: Policy, isPlan: boolean) {
  const { plans, quality, tasks } = policy;
  if (isPlan)
    return {
      reviews: PLATFORM_LIMITS.minIndependentReviews,
      overlap: false,
      max_active: plans!.max_active,
      weekly_cap: null,
      max_open: null,
    };
  return {
    reviews: quality.independent_reviews,
    overlap: quality.allow_reviewer_test_overlap,
    max_active: tasks.max_active,
    weekly_cap: weeklyCap(policy),
    max_open: openLimit(policy),
  };
}

/** Whether the maintainer wants this now, and this person can do it. */
async function wantedNow(
  board: Board,
  option: ImplementationOption,
  caller: Caller,
  request: ClaimRequest,
): Promise<
  | (Wanted & { project: OpenIssue; title: string; contentDigest: string; approval: string; epoch: number })
  | Unavailable
> {
  let title: string | null = null;
  const refuse = (reasons: Reason[], personal = false): Unavailable => ({ reasons, personal, title });
  const no = (code: ReasonCode, message: string, personal = false) => refuse([{ code, message }], personal);
  const project = await board.projects.read({
    owner: option.owner,
    name: option.name,
    issue: option.issue,
  });
  if (!project) return no('project_not_public', 'The repository does not exist or is not public.');
  if (!project.issue) return no('gone', 'The issue does not exist or is not public.');
  await correctCount(board, caller.device_id, project.requests ?? 1, GITHUB_REQUESTS.issue);
  const { repo, issue, consent } = project;
  title = listText(issue.title);
  if (repoKey(repo) !== option.repo) return no('project_moved', 'The repository was renamed or moved.');
  if (consent.status !== 'authorized') return refuse(refusals(project));
  const { policy } = consent;
  const claimed = await spokenFor(board, option.repo, project, issue, policy, caller.device_id);
  const wanted = wantedAs(project, { ...issue, claimed }, policy);
  if ('reasons' in wanted) return refuse(wanted.reasons);
  const { type } = wanted;
  if (type === 'plan' && !request.plans) return no('wants_a_plan', 'only for people who write plans', true);
  if (request.alone && type !== 'plan' && needsPerson(policy, sentencesToConfirm(consent, type)))
    return no('person_has_to_sign', 'only while a person is there', true);

  const contentDigest = await issueContentDigest(issue);
  const approval = `${type === 'plan' ? 'plan ' : ''}${wanted.approved_at ?? 'listed'} ${contentDigest}`;
  const { epoch, isUsedUp } = approvalOf(option.known, approval);
  if (isUsedUp) return no('tried', 'This issue was already worked on');
  const open = { ...project, issue, consent };
  const { repo: key } = option;
  const attempt = attemptOf(board, 'lease', caller.device_id, {
    repo: key,
    type,
    provider: request.provider,
  });
  const obstacles = await board.projects.obstacles(open, attempt);
  if (obstacles.reasons.length > 0) return { ...obstacles, title };
  return { ...wanted, project: open, title, contentDigest, approval, epoch };
}

/** Where a part of a plan by volunteers stands in it. Null for all other work. */
async function placeOf(board: Board, key: string, { repo, issue }: OpenIssue) {
  const goal = issue.part_of ?? null;
  const known = goal === null ? null : await board.store.goal(key, goal);
  if (goal === null || !known) return null;
  return partOffer(board.options.reader, repo, { goal, issue: issue.number, known }, (author) =>
    board.pulls.personOf(author),
  );
}

const idle = (reasons: Said[], retry: number = LIMITS.retryAfterS): RawJson =>
  new RawJson(JSON.stringify({ work: null, retry_after_s: retry, reasons }));

export function assigned(work: WorkParts): RawJson {
  const candidate = work.candidate
    ? `{"digest":${JSON.stringify(work.candidate.digest)},"changeset":${work.candidate.changeset}}`
    : 'null';
  return new RawJson(
    `{"work":{"lease":${JSON.stringify(work.lease)},"task_id":${JSON.stringify(work.task_id)},` +
      `"task":${work.task},"task_digest":${JSON.stringify(work.task_digest)},"candidate":${candidate},` +
      `"feedback":${work.feedback},${only(work, OPTIONAL)}` +
      `"revision":${work.revision}},"retry_after_s":0,"reasons":[]}`,
  );
}

const OPTIONAL = ['to_check', 'earlier', 'start_over', 'explained', 'tests_are_right'] as const;
/** Those of these fields that there are. */
const only = (work: WorkParts, names: typeof OPTIONAL): string =>
  names.map((name) => (work[name] === null ? '' : `"${name}":${work[name]},`)).join('');

export function requireSame(context: LeaseContext, envelope: string): void {
  if (context.delivered?.envelope !== envelope) throw new ApiError('conflict', say('other_result_before'));
}

/**
 * What whoever has the last look reads besides the change: what the author says about it, and the test run that the gate
 * counted. Never the author's own run, and no name.
 */
export function toCheck(
  { reviewers }: GateResult,
  opened: CountedAttestation[],
): NonNullable<Work['to_check']> {
  const own = opened.find(({ assigned_role }) => assigned_role === 'implementer');
  const [tester] = reviewers.filter(({ role }) => role === 'test_run');
  const counted = opened.find(
    ({ by, assigned_role, predicate }) =>
      assigned_role === 'test_run' &&
      by.owner.toLowerCase() === tester?.owner &&
      predicate.verdict === 'pass' &&
      predicate.test_run !== null,
  );
  return { summary: own?.predicate.summary ?? null, test_run: counted?.predicate.test_run ?? null };
}
