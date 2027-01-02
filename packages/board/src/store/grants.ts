import { type GateCheck, nextState, PLATFORM_LIMITS, type Said, say } from '@invitedhands/protocol';
import { projectOwner, type Seat } from '../assignment.ts';
import { stillFree } from '../goals.ts';
import { DAY, LEASE_MS, LIMITS } from '../limits.ts';
import { asFinding, explainedIn, rightTests } from '../rounds.ts';
import {
  type Assigned,
  approvalOf,
  type Caller,
  type ClaimPlan,
  type DeviceRow,
  type Grant,
  type IssueRow,
  knownIssue,
  type LeaseRow,
  type NewCandidate,
  type NewerCode,
  type NewPullCheck,
  type NewTask,
  type NewWork,
  OWN_CHECK,
  type ParticipationRow,
  type TaskRow,
  type WorkParts,
} from '../rows.ts';
import { givenBackBy, rememberAsker } from './askers.ts';
import { endIssueReading, pullId } from './being-read.ts';
import { audit, callerOf, requireWork, spend, spendForClaim } from './caller.ts';
import { type Db, insert, repoRow, update } from './db.ts';
import { assignedTo, drawnFor, isDrawn, isTaken } from './draw.ts';
import { whyNotWrite } from './going-back.ts';
import { whyKeptOut, whyNotWriting } from './kept-out.ts';
import { familiar, isKnown, writesAlready } from './known.ts';
import { fullness, mayHaveStanding, standingThisWeek } from './offers.ts';
import { ownSeat } from './own-checks.ts';
import { goal } from './plans.ts';
import { lastRound, roundsOf, versionOf } from './rounds.ts';
import {
  active,
  authorOf,
  idsOf,
  isAbandoned,
  isForOthers,
  providerOf,
  type ReviewRequest,
  TAKEN,
  token,
  triedBefore,
} from './rules.ts';
import { reviewOptions, seatsOf } from './seats.ts';
import {
  expireLeases,
  isApart,
  issueRow,
  keepParticipation,
  leasesOf,
  moveTask,
  taskById,
  tasksOf,
  updateTask,
} from './tasks.ts';

/** Handing out: from here on one person holds one job. */

/** A place at a change, and how somebody got it. */
interface Taking extends Pick<LeaseRow, 'seat' | 'role'> {
  assigned: Assigned | null;
  provider: string | null;
}

/** Whoever writes is not drawn. */
const WRITER: Taking = { seat: 0, role: 'implementer', assigned: null, provider: null };

export function claimLimit(
  device: DeviceRow,
  leases: LeaseRow[],
  history: ParticipationRow[],
  /** `given`: so many jobs without a result since the last one with a result. `own`: they finish something of their own. */
  { given, known, own }: { given: number; known: boolean; own: boolean },
  now: number,
): ClaimPlan | null {
  const nothing = (reason: Said, retry: number): ClaimPlan => ({
    kind: 'none',
    reasons: [reason],
    retry_after_s: retry,
    stale: false,
  });
  if (leases.some((lease) => lease.device_id === device.device_id)) return nothing(say('computer_busy'), 900);
  const most = known ? LIMITS.leasesPerOwner : LIMITS.newPeople.leases;
  if (leases.length >= most) return nothing(say('account_busy'), 900);
  const recent = history
    .filter(({ apart }) => (apart === OWN_CHECK) === own)
    .map((row) => row.granted_at)
    .filter((at) => at > now - DAY);
  const secondsUntilNextDay = (at: number): number => Math.ceil((at + DAY - now) / 1000);
  if (recent.length >= (own ? LIMITS.ownChecksPerDay : LIMITS.claimsPerDay))
    return nothing(say('enough_today'), secondsUntilNextDay(Math.min(...recent)));
  if (!own && recent.length > 0 && given >= LIMITS.givenBackInARow)
    return nothing(say('one_job_a_day'), secondsUntilNextDay(Math.max(...recent)));
  return null;
}

/** What the correctness and the security review of a later version get besides the change. */
function earlierOf(db: Db, task: TaskRow, role: LeaseRow['role']): string | null {
  const last = lastRound(db, task.id, role);
  if (!last) return null;
  const { rounds, points, changeset } = last;
  const parts = {
    review: rounds.review,
    points: JSON.stringify(points.map(asFinding)),
    changeset,
    ask_next_step: rounds.may_suggest,
    proposed: JSON.stringify(rounds.proposed.map(({ next }) => next).slice(0, PLATFORM_LIMITS.maxFindings)),
  };
  return `{${Object.entries(parts)
    .map(([name, text]) => `"${name}":${text}`)
    .join(',')}}`;
}

export function workOf(db: Db, task: TaskRow, lease: LeaseRow): WorkParts {
  const document = db.one<{ envelope: string; feedback: string; to_check: string | null }>(
    'SELECT envelope, feedback, to_check FROM documents WHERE task_id = ?',
    task.id,
  )!;
  const review = lease.role !== 'implementer';
  // Also for whoever writes the next version, unless it starts over.
  const candidate = versionOf(db, task.id, task.candidate_digest);
  const rounds = roundsOf(db, task.id);
  const [explained, right] = [explainedIn(rounds), rightTests(rounds)];
  const reads = lease.role !== 'test_run';
  return {
    lease: { id: lease.id, role: lease.role, fence: lease.fence, expires_at: lease.expires_at },
    task_id: task.id,
    task: document.envelope,
    task_digest: task.task_digest,
    candidate: candidate && { digest: candidate.digest, changeset: candidate.changeset },
    feedback: review ? '[]' : document.feedback,
    to_check: lease.role === 'final' ? document.to_check : null,
    earlier: earlierOf(db, task, lease.role),
    start_over: !review && !candidate && task.revision > 0 ? JSON.stringify(rounds.why) : null,
    explained: explained.length > 0 && reads ? JSON.stringify(explained) : null,
    tests_are_right: right !== null && reads ? JSON.stringify(right) : null,
    revision: task.revision,
  };
}

function takeSeat(
  db: Db,
  task: TaskRow,
  { seat, role, assigned, provider }: Taking,
  device: DeviceRow,
  now: number,
): LeaseRow {
  const lease: LeaseRow = {
    task_id: task.id,
    seat,
    id: leaseIdFor(task.id),
    role,
    device_id: device.device_id,
    owner: device.owner,
    fence: task.fence,
    granted_at: now,
    expires_at: now + LEASE_MS[role],
    assigned,
    provider,
    familiar: familiar(db, task, device),
  };
  insert(db, 'leases', lease);
  keepParticipation(db, { owner: device.owner, task_id: task.id, revision: task.revision, role });
  insert(
    db,
    'participation',
    {
      owner: device.owner,
      task_id: task.id,
      revision: task.revision,
      role,
      repo: task.repo,
      issue: task.issue,
      epoch: task.epoch,
      granted_at: now,
      type: task.type,
      author: role === 'implementer' ? null : authorOf(task),
      apart: assigned === 'own' ? OWN_CHECK : isApart(db, task.repo, device) ? 1 : 0,
    },
    `${update('owner, task_id, revision, role', 'granted_at', 'apart')}, outcome = NULL, ended_at = NULL`,
  );
  return lease;
}

/** The checks every grant repeats inside its own transaction. `own`: they finish something of their own project. */
function admit(db: Db, caller: Caller, now: number, repo: string | undefined, own = false) {
  const device = callerOf(db, caller, now);
  requireWork(db);
  const { leases, history } = leasesOf(db, device.owner, now);
  const known = isKnown(db, device.owner);
  const given = givenBackBy(db, history).size;
  const limited = claimLimit(device, leases, history, { given, known, own }, now);
  const away = own ? null : whyKeptOut(db, device, repo === undefined ? [] : [repo], now);
  return { device, history, known, refused: limited?.kind === 'none' ? limited.reasons[0]! : away };
}

function admitWriter(db: Db, caller: Caller, now: number, repo: string | undefined) {
  const admitted = admit(db, caller, now, repo);
  const left = whyNotWriting(db, admitted.device, repo === undefined ? [] : [repo], now);
  return { ...admitted, refused: admitted.refused ?? left };
}

/** With a new approval everything begins anew. */
const approvedIssue = ({
  repo,
  issue,
  epoch,
  approval,
}: Pick<NewTask, 'repo' | 'issue' | 'epoch' | 'approval'>) => ({
  repo,
  number: issue,
  epoch,
  approval,
  abandoned: 0,
  spent: 0,
  refusal: null,
  look_at: 0,
  dropped_at: 0,
  put_aside: null,
});
/** GitHub was read before, and the project, the issue and its approval may have changed since then. */
function stillApproved(
  db: Db,
  { repo, issue, epoch, approval }: Pick<NewTask, 'repo' | 'issue' | 'epoch' | 'approval'>,
): { refused: Said } | { refused: null; row: IssueRow | null; isNew: boolean } {
  const project = repoRow(db, repo);
  if (!project || project.blocked === 1) return { refused: say('project_not_listed') };
  const row = issueRow(db, repo, issue);
  const now = approvalOf(knownIssue(row), approval);
  if (epoch !== now.epoch) return { refused: say('changed_meanwhile') };
  if (now.isUsedUp) return { refused: say('issue_used_up') };
  return { refused: null, row, isNew: now.isNew };
}
const APPROVED = ['epoch', 'approval', 'spent', 'refusal', 'look_at', 'dropped_at', 'put_aside'];

export function grantImplementation(db: Db, caller: Caller, offer: NewTask): Grant {
  return db.tx((now) => {
    const { device, history, refused } = admitWriter(db, caller, now, offer.repo);
    if (refused) return { refused };
    const approved = stillApproved(db, offer);
    if (approved.refused) return approved;
    const { row, isNew } = approved;
    if (triedBefore(history, offer.repo, offer.issue, offer.epoch))
      return { refused: say('issue_tried_before') };
    const isPlan = offer.type === 'plan';
    const open = tasksOf(db, offer.repo, now);
    const previous = open.find((task) => task.issue === offer.issue);
    if (previous && !isAbandoned(previous)) return { refused: TAKEN };
    const full = isPlan
      ? active(open, 'plan') >= offer.max_active
      : fullness(db, offer.repo, offer, open, now);
    if (full) return { refused: say('project_full') };
    // Somebody may have started the only other part while GitHub was being read. Then none would be the last.
    if (offer.free_parts && !stillFree(offer.free_parts, goal(db, offer.repo, offer.part_of!)?.begun ?? []))
      return { refused: say('issue_waits') };
    const author_is = familiar(db, placeOf(offer), device);
    if (author_is === 'new') {
      const tasks = idsOf(history.map((past) => past.task_id));
      if (writesAlready(db, device.owner, tasks)) return { refused: say('waits_for_its_reviews') };
      if (!isNew && row && isForOthers(row, now)) return { refused: TAKEN };
    }

    spend(db, caller);
    // The abandoned attempt was bound to an older commit, so every attempt gets a task of its own.
    if (previous) moveTask(db, previous, 'superseded', now);
    if (!isNew) endIssueReading(db, offer.repo, offer.issue);
    else
      insert(
        db,
        'issues',
        { ...approvedIssue(offer), title: offer.title },
        // Whoever asks again does not want the older plan.
        `${update('repo, number', ...APPROVED, 'title', 'abandoned')} ${isPlan ? ', plan_task = NULL' : ''}`,
      );
    const task = insertTask(db, offer, now, {
      type: offer.type,
      part_of: offer.part_of,
      built_by: offer.built_by && JSON.stringify(offer.built_by),
      state: nextState('eligible', 'implementation_claimed'),
      implementer_device: device.device_id,
      implementer_owner: device.owner,
      author_is,
      reviews: reviewsFor(offer, device.login),
      simulated: device.standing === 'verified' ? 0 : 1,
    });
    const lease = takeSeat(db, task, WRITER, device, now);
    audit(db, now, device.device_id, 'implementation_claimed', task.id);
    return { work: workOf(db, task, lease) };
  });
}

/** How a task remembers whose project it is. */
const placeOf = ({ repo, trusted, security_by, invited, asked_by, asked_by_account }: NewWork) => ({
  repo,
  trusted: trusted && JSON.stringify(trusted),
  security_by: security_by && JSON.stringify(security_by),
  invited: invited && JSON.stringify(invited),
  asked_by,
  asked_by_account,
});

function insertTask(
  db: Db,
  offer: NewTask | NewPullCheck,
  now: number,
  own: Partial<TaskRow> & Pick<TaskRow, 'type' | 'state'>,
): TaskRow {
  const task: TaskRow = {
    id: token('task'),
    issue: offer.issue,
    epoch: offer.epoch,
    open: 1,
    version: 1,
    fence: 1,
    revision: 0,
    implementer_device: null,
    implementer_owner: null,
    task_digest: offer.task_digest,
    candidate_digest: null,
    reviews: offer.reviews,
    extra_reviews: '[]',
    set_aside: 0,
    left_objections: '[]',
    unanswered: 0,
    overlap: offer.overlap ? 1 : 0,
    profile: offer.profile,
    tests_first: 0,
    evaluate: 0,
    checked_at: now,
    simulated: 0,
    evidence_digest: null,
    pull_request: null,
    created_at: now,
    submitted_at: null,
    closed_at: null,
    author: null,
    author_owner: null,
    head_commit: null,
    seats_since: now,
    open_since: null,
    draw_at: 0,
    title: null,
    pushed: 0,
    by_licence: offer.by_licence ? 1 : 0,
    part_of: null,
    built_by: null,
    author_is: 'known',
    newcomer_left: 0,
    own_from: offer.own_from,
    stepped_at: now,
    decide_at: null,
    asked_at: null,
    writers: '[]',
    left_out: '[]',
    only_writer: 0,
    ...placeOf(offer),
    ...own,
  };
  insert(db, 'tasks', task);
  insert(db, 'documents', { task_id: task.id, checks: '[]', feedback: '[]', envelope: offer.envelope });
  db.started.add(projectOwner(task.repo), now, 1);
  return task;
}

export function insertCandidate(
  db: Db,
  task: TaskRow,
  candidate: Record<keyof NewCandidate, string | null> & Pick<NewCandidate, 'digest'>,
  fixed: GateCheck[],
  now: number,
): void {
  const { digest, changeset, outline } = candidate;
  insert(db, 'candidates', {
    task_id: task.id,
    revision: task.revision,
    digest,
    registered_at: now,
    changeset,
    outline,
    static_checks: JSON.stringify(fixed),
    moved: 0,
  });
}

/**
 * Opens the seats for a pull request that somebody else made. No device made it, so nobody holds a lease yet. False
 * when it is not available any more; the claim that asked then looks for something else.
 */
export function acceptPullRequest(db: Db, caller: Caller, offer: NewPullCheck): boolean {
  return db.tx((now) => {
    spendForClaim(db, caller);
    requireWork(db);
    const approved = stillApproved(db, offer);
    if (approved.refused) return false;
    const { row, isNew } = approved;
    // The limits may have been reached while GitHub was being read.
    const { max_per_week, author_owner } = offer;
    if (
      max_per_week !== null &&
      ((isNew && row && row.approval !== '') ||
        author_owner === null ||
        standingThisWeek(db, offer.repo, now) >= max_per_week ||
        !mayHaveStanding(db, author_owner, now))
    )
      return false;
    db.reading.delete(pullId(offer.repo, offer.issue));
    const { author } = offer;
    const by = author === null || author_owner === null ? null : { login: author, owner: author_owner };
    const open = tasksOf(db, offer.repo, now);
    if (open.some((task) => task.issue === offer.issue) || active(open, 'pull_request') >= offer.max_active)
      return false;
    insert(
      db,
      'issues',
      { ...approvedIssue(offer), head_commit: offer.head_commit },
      `${update('repo, number', ...APPROVED, 'head_commit')},
         abandoned = CASE approval WHEN excluded.approval THEN abandoned ELSE 0 END`,
    );
    const task = insertTask(db, offer, now, {
      type: 'pull_request',
      state: nextState('eligible', 'pull_request_accepted'),
      candidate_digest: offer.candidate.digest,
      author,
      author_owner,
      // Whoever comes from outside is as unknown to us as somebody who is new here.
      author_is: by === null ? 'new' : familiar(db, placeOf(offer), by),
      reviews: reviewsFor(offer, offer.author),
      head_commit: offer.head_commit,
      title: offer.title,
      open_since: offer.open_since,
    });
    // Only the newest check of a pull request is worth reading.
    db.sql.exec(
      'UPDATE reports SET listed = 0 WHERE repo = ? AND pull = ? AND listed = 1',
      offer.repo,
      offer.issue,
    );
    insertCandidate(db, task, offer.candidate, offer.static_checks, now);
    if (max_per_week !== null)
      insert(db, 'standing_checks', {
        author: author_owner,
        started_at: now,
        repo: offer.repo,
        task_id: task.id,
      });
    if (offer.asked_by !== null) rememberAsker(db, offer.repo, offer.asked_by, offer.asked_by_account);
    audit(db, now, null, 'pull_request_accepted', task.id);
    return true;
  });
}

/**
 * The next version of a change that went back. `keys`: the projects that they named. `newer`: the project has other code
 * now, which does not touch the files of this change. Null when somebody else was faster.
 */
export function grantVersion(
  db: Db,
  caller: Caller,
  choice: { task_id: string; version: number; by_project: boolean; keys: string[]; plans: boolean },
  newer: NewerCode | null,
): Grant | null {
  return db.tx((now) => {
    const task = taskById(db, choice.task_id);
    const { device, history, known, refused } = admitWriter(db, caller, now, task?.repo);
    if (refused) return { refused };
    if (task?.version !== choice.version) return null;
    const { keys, plans } = choice;
    const busy = !known && writesAlready(db, device.owner, idsOf(history.map((past) => past.task_id)));
    const who = { person: device, keys, history, known, busy, plans, now };
    const why = whyNotWrite(db, task, who, choice.by_project);
    if (why) return { refused: why };
    spend(db, caller);
    // Who wrote it is set only when a version comes. Until then it is still the last one, and somebody else's.
    const next = moveTask(db, task, 'implementation_claimed', now, device.device_id, {
      fence: task.fence + 1,
      revision: task.revision + 1,
      checked_at: now,
      ...(newer ? moveTo(db, task, newer) : {}),
    });
    return { work: workOf(db, next, takeSeat(db, next, WRITER, device, now)) };
  });
}

function moveTo(
  db: Db,
  task: TaskRow,
  { envelope, task_digest, candidate, own_from }: NewerCode,
): Partial<TaskRow> {
  db.sql.exec('UPDATE documents SET envelope = ? WHERE task_id = ?', envelope, task.id);
  const next = own_from === undefined ? { task_digest } : { task_digest, own_from };
  if (!candidate) return next;
  db.sql.exec(
    'UPDATE candidates SET digest = ?, changeset = ?, outline = ?, moved = 1 WHERE task_id = ? AND digest = ?',
    candidate.digest,
    candidate.changeset,
    candidate.outline,
    task.id,
    task.candidate_digest,
  );
  return { ...next, candidate_digest: candidate.digest };
}

/** Null means the seat went to somebody else and the caller should be offered another one. */
export function grantReview(
  db: Db,
  caller: Caller,
  choice: { task_id: string; seat: number; checked: boolean; assigned: Assigned },
  request: ReviewRequest,
): Grant | null {
  return db.tx((now) => {
    const own = choice.assigned === 'own';
    const task = taskById(db, choice.task_id);
    const { device, history, refused } = admit(db, caller, now, task?.repo, own);
    if (refused) return { refused };
    if (!task || (!choice.checked && now - task.checked_at > LIMITS.reviewFactsMs)) return null;
    expireLeases(db, [task], now);
    const seats = seatsOf(db, [task], now);
    // How they get it is worked out again, because it can have changed since it was offered.
    const mayHave = (): (Seat & { assigned: Assigned }) | null => {
      if (own) {
        const seat = ownSeat(db, device, request, task, seats.get(task.id), now);
        return seat && { ...seat, assigned: 'own' };
      }
      const options = reviewOptions(db, { ...device, request, history }, { tasks: [task], seats }, now);
      const option = options.find(({ seat }) => seat === choice.seat);
      const rows = isDrawn(db) ? drawnFor(db, device.owner) : null;
      const assigned = option && assignedTo(option, rows, now);
      return option && assigned ? { ...option, assigned } : null;
    };
    // Somebody else who picked this project may have been faster.
    const option = mayHave();
    if (option?.seat !== choice.seat) return null;
    spend(db, caller);
    const next = updateTask(db, task, {
      fence: task.fence + 1,
      ...(choice.checked ? { checked_at: now } : {}),
    });
    const { seat, role, assigned } = option;
    const taking = { seat, role, assigned, provider: providerOf(request) };
    const lease = takeSeat(db, next, taking, device, now);
    isTaken(db, task.id, device.owner);
    audit(db, now, device.device_id, 'review_claimed', task.id);
    return { work: workOf(db, next, lease) };
  });
}

/** It names its task, so that it is found without looking through anything else. */
const leaseIdFor = (task: string): string => `${token('lease')}_${task.slice('task_'.length)}`;

/** One review is enough only together with a final check, and nobody has that at their own work. As in the gate. */
const reviewsFor = ({ reviews, trusted }: NewWork, author: string | null): number =>
  trusted?.some((login) => login !== author?.toLowerCase())
    ? reviews
    : Math.max(reviews, PLATFORM_LIMITS.minIndependentReviews);
