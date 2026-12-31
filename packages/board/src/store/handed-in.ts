import {
  ApiError,
  type GateCheck,
  type Lease,
  PLATFORM_LIMITS,
  type Policy,
  say,
  stopsChange,
  type TaskStatus,
} from '@invitedhands/protocol';
import { asksForTests, testsComeFirst } from '../assignment.ts';
import { type GivenBackFor, REFUSAL_FOR, stopsProject } from '../given-back.ts';
import { GITHUB_REQUESTS, LEASE_MS, LIMITS, MINUTE } from '../limits.ts';
import {
  failedAsFindings,
  hasNewWriter,
  mustAsk,
  type Rounds,
  whatWentWrong,
  withWriter,
} from '../rounds.ts';
import {
  type Arrival,
  type AttestationRow,
  accountOf,
  type Caller,
  type DeviceRow,
  type GivenBackRow,
  type LeaseContext,
  type LeaseRow,
  type NewCandidate,
  type PrivateNoteRow,
  type TaskRow,
  type Writer,
  writersOf,
} from '../rows.ts';
import { audit, callerOf, requireWork, spend } from './caller.ts';
import { type Db, insert, update } from './db.ts';
import { statusOf, unfilled } from './decisions.ts';
import { startOver } from './going-back.ts';
import { insertCandidate } from './grants.ts';
import { stopProject } from './operator.ts';
import { wentToPerson } from './people-first.ts';
import { enter } from './record.ts';
import { feedbackOf, lastRound, roundsOf, saveRounds, writeFeedback } from './rounds.ts';
import { authorOf } from './rules.ts';
import {
  endLease,
  gaveUp,
  moveTask,
  noteEnd,
  spendIssue,
  taskById,
  updateTask,
  writeChecks,
} from './tasks.ts';

/** What comes back: changes, signed reviews, and jobs that somebody gave back. */

/** Whoever made the report `g` is known and has finished a job in the last weeks. Otherwise two new accounts could end anything. */
const HAS_FINISHED = `EXISTS (SELECT 1 FROM known k WHERE k.owner = g.owner)
  AND EXISTS (SELECT 1 FROM participation p
    WHERE p.owner = g.owner AND p.outcome IS NULL AND p.ended_at IS NOT NULL AND p.apart = 0)`;

/** One answer for unknown, foreign, ended and expired leases, so that a probe learns nothing. */
function leaseOf(db: Db, device: DeviceRow, id: string, fence: number, now: number): LeaseRow {
  const lease = db.one<LeaseRow>('SELECT * FROM leases WHERE task_id = ? AND id = ?', taskOf(id), id);
  if (lease?.device_id !== device.device_id || lease.expires_at <= now)
    throw new ApiError(
      'gone',
      say(wentToPerson(db, taskOf(id), device.owner) ? 'person_goes_first' : 'job_gone'),
    );
  if (lease.fence !== fence) throw new ApiError('conflict', say('job_gone'));
  return lease;
}

/**
 * Every computer that works asks this every few minutes and before each step, so that it hears soon when its project
 * was stopped. So the answer reads a handful of rows whatever is going on, and most of the time it writes one, so that a
 * signed request cannot be sent twice. The lease changes only once a third of the time is used up.
 *
 * `look`: the task, when it is time to see at GitHub whether this change is still wanted. A job is over long before the
 * regular look at it, and whoever writes a change for nothing wastes their AI plan.
 */
export function renewLease(
  db: Db,
  caller: Caller,
  id: string,
  fence: number,
): { lease: Lease; look: string | null } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    requireWork(db);
    const lease = leaseOf(db, device, id, fence, now);
    const time = LEASE_MS[lease.role];
    const expires = Math.min(now + time, lease.granted_at + LIMITS.leaseCapMs);
    // With `look` the service asks once more in the same request, and only that last answer counts it as sent.
    const answer = (expires_at: number, look: string | null = null) => {
      if (look === null) spend(db, caller);
      return { lease: { id, role: lease.role, fence, expires_at }, look };
    };
    if (lease.expires_at - now > (2 * time) / 3 || expires - lease.expires_at < MINUTE)
      return answer(lease.expires_at);
    db.sql.exec(
      'UPDATE leases SET expires_at = ? WHERE task_id = ? AND seat = ? AND id = ? AND fence = ?',
      expires,
      lease.task_id,
      lease.seat,
      id,
      fence,
    );
    const looks = lease.role === 'implementer' && db.upstream.take(device.owner, now, GITHUB_REQUESTS.issue);
    return answer(expires, looks ? lease.task_id : null);
  });
}

export function releaseLease(
  db: Db,
  caller: Caller,
  id: string,
  fence: number,
  reason: GivenBackFor | null,
): void {
  db.tx((now) => {
    const device = callerOf(db, caller, now);
    requireWork(db);
    const lease = leaseOf(db, device, id, fence, now);
    spend(db, caller);
    const task = taskById(db, lease.task_id)!;
    const counts =
      reason === 'tests_do_not_work'
        ? noteTests(db, task, lease, now)
        : reason !== null && noteGivenBack(db, task, lease, reason, now);
    const harmful = reason === 'provider_refused' || reason === 'suspicious_project';
    // Somebody's version can be the cause as well as the issue, so first the next one begins without it.
    const without = counts && harmful && task.type !== 'pull_request' && task.candidate_digest !== null;
    // Before the lease ends, because giving a job back too often spends the issue with another reason.
    if (reason !== null && counts && !without) spendIssue(db, task, REFUSAL_FOR[reason]);
    endLease(db, lease, lease.role === 'implementer' ? 'abandoned' : 'declined', now, device.device_id);
    if (!counts) return;
    const left = taskById(db, task.id)!;
    if (without) startOver(db, left, now, { keep: false, feedback: [] });
    else if (left.open === 1) moveTask(db, left, 'superseded', now);
    audit(db, now, device.device_id, 'job_not_passed_on', task.id);
    const reports = db.all<GivenBackRow>(
      `SELECT * FROM given_back g WHERE repo = ? AND settled = 0 AND ${HAS_FINISHED}`,
      task.repo,
    );
    if (stopsProject(reports)) stopProject(db, task.repo, now);
  });
}

/** Whether this report counts. Otherwise the job was only given back, and somebody else gets it. */
function noteGivenBack(db: Db, task: TaskRow, lease: LeaseRow, reason: GivenBackFor, now: number): boolean {
  // It would take the label away from everybody, on the word of somebody who can come back under another name.
  if (lease.familiar === 'new') return false;
  const whole = reason === 'whole_unreadable';
  if (whole && (lease.role !== 'security' || task.built_by === null)) return false;
  const before = db.all<GivenBackRow>(
    `SELECT * FROM given_back WHERE owner = ? AND at > ? AND reason <> 'tests_do_not_work'`,
    lease.owner,
    now - LIMITS.reportsMs,
  );
  if (before.length >= LIMITS.reportsPerOwner || before.some(({ repo }) => repo === task.repo)) return false;
  // Somebody else's pull request or review can be the cause, too, and says nothing about the project.
  const others = task.type === 'pull_request' || (lease.role === 'implementer' && task.revision > 0);
  const settled = db.one(
    'SELECT 1 FROM given_back WHERE repo = ? AND owner = ? AND settled = 1',
    task.repo,
    lease.owner,
  );
  insert<GivenBackRow>(
    db,
    'given_back',
    {
      repo: task.repo,
      number: task.issue,
      owner: lease.owner,
      epoch: task.epoch,
      at: now,
      reason,
      author: authorOf(task),
      about_project: whole || others ? 0 : 1,
      settled: settled ? 1 : 0,
    },
    `${update('repo, number, owner', 'epoch', 'at', 'reason', 'author', 'about_project', 'settled')}, seen = 0`,
  );
  return true;
}

/** Notes that the tests did not work before anything was changed. Whether two people say so whose word counts. */
function noteTests(db: Db, task: TaskRow, lease: LeaseRow, now: number): boolean {
  const runs = lease.role === 'implementer' || lease.role === 'test_run';
  if (!runs || !asksForTests(task.profile)) return false;
  // The author signed that they gave a result, so this computer is the problem. Nobody ran them for a pull request.
  if (lease.role === 'test_run' && task.type !== 'pull_request' && task.tests_first === 0) return false;
  // A report about the project itself weighs more and stays.
  insert<GivenBackRow>(
    db,
    'given_back',
    {
      repo: task.repo,
      number: task.issue,
      owner: lease.owner,
      epoch: task.epoch,
      at: now,
      reason: 'tests_do_not_work',
      author: null,
      about_project: 0,
      settled: 0,
    },
    `${update('repo, number, owner', 'epoch', 'at')} WHERE reason = excluded.reason`,
  );
  const reports = db.all(
    `SELECT owner FROM given_back g
     WHERE repo = ? AND number = ? AND epoch = ? AND reason = 'tests_do_not_work' AND ${HAS_FINISHED}`,
    task.repo,
    task.issue,
    task.epoch,
  );
  return reports.length > 1;
}

/** The tests gave a result on another computer, so the first one was the problem. */
function forgetTests(db: Db, task: TaskRow): void {
  db.sql.exec(
    `DELETE FROM given_back WHERE repo = ? AND number = ? AND reason = 'tests_do_not_work'`,
    task.repo,
    task.issue,
  );
}

/** `whole`: with the lines of the change, which most requests do not need. */
export function leaseContext(db: Db, caller: Caller, id: string, fence: number, whole = false): LeaseContext {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const done = db.one<AttestationRow>(
      `SELECT a.* FROM participation p JOIN attestations a ON a.task_id = p.task_id AND a.lease_id = ?
       WHERE p.owner = ? AND a.device_id = ? LIMIT 1`,
      id,
      device.owner,
      device.device_id,
    );
    const lease = done ? null : leaseOf(db, device, id, fence, now);
    const task = taskById(db, done?.task_id ?? lease!.task_id)!;
    const document = db.one<{ envelope: string }>(
      'SELECT envelope FROM documents WHERE task_id = ?',
      task.id,
    )!;
    return {
      task_id: task.id,
      role: done?.role ?? lease!.role,
      fence,
      task_digest: task.task_digest,
      candidate_digest: task.candidate_digest,
      envelope: document.envelope,
      change: changeOf(db, task, whole),
      granted_at: lease?.granted_at ?? null,
      open_points: done ? 0 : (lastRound(db, task.id, lease!.role)?.points.length ?? 0),
      said: roundsOf(db, task.id).said,
      public_key: device.public_key,
      account: accountOf(device),
      delivered: done && {
        envelope: done.envelope,
        nonce: done.nonce,
        received_at: done.received_at,
        candidate_digest: task.candidate_digest,
      },
    };
  });
}

function changeOf(db: Db, task: TaskRow, whole: boolean): string | null {
  const found = db.one<{ change: string | null }>(
    `SELECT ${whole ? 'changeset' : 'outline'} AS change FROM candidates
     WHERE task_id = ? AND digest = ? ORDER BY revision DESC`,
    task.id,
    task.candidate_digest,
  );
  return found?.change ?? null;
}

/** A version, as its author hands it in. */
interface HandedIn {
  lease: { id: string; fence: number };
  /** `tested`: the author ran the same tests that somebody else has to run now. */
  candidate: NewCandidate & { attestation: string; tested: boolean; policy: Policy };
  /** `fixed` depend on nothing but the policy, the type and the change, so later decisions use them again. */
  checks: { fixed: GateCheck[]; other: GateCheck[] };
  arrival: Arrival | null;
}

export function registerCandidate(
  db: Db,
  caller: Caller,
  { lease: { id, fence }, candidate, checks, arrival }: HandedIn,
): { status: TaskStatus; received_at: number } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const lease = leaseOf(db, device, id, fence, now);
    const task = taskById(db, lease.task_id)!;
    if (lease.role !== 'implementer') throw new ApiError('forbidden', say('other_kind_of_job'));
    // With newer code of the project the same change can be right, for example after somebody has corrected a test there.
    if (
      db.one(
        'SELECT 1 FROM candidates WHERE task_id = ? AND digest = ? AND moved = 0',
        task.id,
        candidate.digest,
      )
    )
      throw new ApiError('unprocessable', say('same_change'));
    spend(db, caller);
    // Nothing that was said about the previous candidate says anything about this one.
    db.sql.exec('DELETE FROM attestations WHERE task_id = ?', task.id);
    if (candidate.tested) forgetTests(db, task);
    const said = { fills: true, objects: false, withheld: false, envelope: candidate.attestation };
    const received_at = insertAttestation(db, lease, task, said, arrival, now);
    const all = [...checks.fixed, ...checks.other];
    const passed = !all.some(stopsChange);
    noteEnd(db, lease, task, passed ? null : 'failed', now);
    const before = task.revision > 0 ? roundsOf(db, task.id) : null;
    if (before) keepOnly(db, task, [task.candidate_digest, before.given_up?.digest ?? null]);
    if (before && !passed) {
      insertCandidate(db, task, { ...candidate, changeset: null, outline: null }, checks.fixed, now);
      const next = refuseVersion(db, task, before, lease, { checks: all, policy: candidate.policy }, now);
      return { status: { ...statusOf(db, next, device.owner), checks: all }, received_at };
    }
    insertCandidate(db, task, candidate, checks.fixed, now);
    if (before) noteVersion(db, task, before);
    const writers = withWriter(writersOf(task), writerOf(lease, { part: true }), LIMITS.rounds.backOften);
    const next = moveTask(
      db,
      task,
      ['candidate_registered', passed ? 'static_checks_passed' : 'static_checks_failed'],
      now,
      device.device_id,
      {
        candidate_digest: candidate.digest,
        implementer_device: lease.device_id,
        implementer_owner: lease.owner,
        author_is: hasNewWriter(writers) ? 'new' : lease.familiar,
        writers: JSON.stringify(writers),
        stepped_at: now,
        decide_at: null,
        asked_at: null,
        extra_reviews: '[]',
        set_aside: 0,
        left_objections: '[]',
        unanswered: 0,
        newcomer_left: 0,
        tests_first: testsComeFirst(task.profile, candidate.tested) ? 1 : 0,
        evaluate: 0,
        checked_at: 0,
        seats_since: now,
      },
    );
    writeChecks(db, task.id, all);
    // One bad change does not take the issue away from everybody else.
    if (!passed) gaveUp(db, next, lease.familiar === 'new', now);
    return { status: statusOf(db, next, device.owner), received_at };
  });
}

const writerOf = (
  { owner, device_id, familiar }: LeaseRow,
  { part, back_at = null }: Pick<Writer, 'part'> & { back_at?: number | null },
): Writer => ({ owner, device: device_id, part, familiar, back_at });

/** Of all versions but these, only the digest stays. */
function keepOnly(db: Db, task: TaskRow, digests: (string | null)[]): void {
  db.sql.exec(
    `UPDATE candidates SET changeset = NULL, outline = NULL WHERE task_id = ? AND changeset IS NOT NULL
       AND digest NOT IN (SELECT value FROM json_each(?) WHERE value IS NOT NULL)`,
    task.id,
    JSON.stringify(digests),
  );
}

/** A later version came. When the project was asked, somebody of it wrote this one, and that is an answer. */
function noteVersion(db: Db, task: TaskRow, before: Rounds): void {
  const versions = before.versions + 1;
  saveRounds(db, task.id, {
    ...before,
    ...{ versions, previous: task.candidate_digest, why: [], asks: null },
    answered: task.asked_at === null ? before.answered : versions,
  });
}

/**
 * The automatic checks refuse a later version. The one before it stays, and whoever writes next reads what was wrong. It
 * counts like one that went back, but not as a step: otherwise nothing but such versions could keep a change forever.
 */
function refuseVersion(
  db: Db,
  task: TaskRow,
  before: Rounds,
  lease: LeaseRow,
  { checks, policy }: { checks: GateCheck[]; policy: Policy },
  now: number,
): TaskRow {
  const counted: Rounds = { ...before, versions: before.versions + 1 };
  const asks = task.type !== 'plan' && task.asked_at === null && mustAsk(counted, policy);
  saveRounds(db, task.id, asks ? { ...counted, asks: whatWentWrong(counted, null) } : counted);
  const list = [...failedAsFindings(checks), ...feedbackOf(db, task.id)];
  const words = list.map(({ summary }) => summary);
  const fresh = list.filter(({ summary }, index) => words.indexOf(summary) === index);
  writeFeedback(db, task.id, fresh.slice(0, PLATFORM_LIMITS.maxFindings));
  const writer = writerOf(lease, { part: false, back_at: now });
  return moveTask(db, task, ['candidate_registered', 'version_refused'], now, lease.device_id, {
    writers: JSON.stringify(withWriter(writersOf(task), writer, LIMITS.rounds.backOften)),
    ...(asks ? { asked_at: now, stepped_at: now } : {}),
  });
}

/** Returns when it arrived. That, the statement and its entry in the public record are written in one step. */
function insertAttestation(
  db: Db,
  lease: LeaseRow,
  task: TaskRow,
  said: { fills: boolean; objects: boolean; withheld: boolean; envelope: string },
  arrival: Arrival | null,
  now: number,
): number {
  const received_at = arrival ? enter(db, now, arrival.leaf) : now;
  const { seat, role, device_id, owner, assigned, provider, familiar } = lease;
  insert<AttestationRow>(db, 'attestations', {
    task_id: task.id,
    lease_id: lease.id,
    revision: task.revision,
    seat,
    role,
    device_id,
    owner,
    assigned,
    provider,
    familiar,
    fills: said.fills ? 1 : 0,
    objects: said.objects ? 1 : 0,
    withheld: said.withheld ? 1 : 0,
    received_at,
    envelope: said.envelope,
    nonce: arrival?.nonce ?? null,
  });
  return received_at;
}

/** `evaluate`: the task to decide, or null while other seats are open. The reviewer never learns which. */
export function recordAttestation(
  db: Db,
  caller: Caller,
  leaseId: string,
  fence: number,
  report: {
    candidate_digest: string;
    envelope: string;
    /** Whether the verdict can count at all. An objection always does. */
    counts: boolean;
    objects: boolean;
    /** It objects, and only the maintainer may read why. */
    withheld: boolean;
    /** Set when the reviewer says something that only the maintainer may read. */
    for_maintainer: Pick<PrivateNoteRow, 'goal' | 'objects' | 'said'> | null;
    simulated: boolean;
  },
  arrival: Arrival | null,
): { evaluate: string | null; received_at: number } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    requireWork(db);
    const lease = leaseOf(db, device, leaseId, fence, now);
    const task = taskById(db, lease.task_id)!;
    if (
      lease.role === 'implementer' ||
      task.state !== 'independent_review' ||
      task.candidate_digest !== report.candidate_digest
    )
      throw new ApiError('gone', say('job_gone'));
    spend(db, caller);
    const { objects, withheld } = report;
    const fills = report.counts || objects;
    const said = { fills, objects, withheld, envelope: report.envelope };
    const received_at = insertAttestation(db, lease, task, said, arrival, now);
    if (fills) noteEnd(db, lease, task, null, now);
    if (fills && lease.role === 'test_run') forgetTests(db, task);
    if (report.for_maintainer) {
      const { goal, objects, said } = report.for_maintainer;
      insert<PrivateNoteRow>(db, 'private_notes', {
        repo: task.repo,
        goal,
        at: now,
        device_id: device.device_id,
        part: task.issue,
        objects,
        said,
        read_at: null,
      });
    }
    db.sql.exec(
      'DELETE FROM leases WHERE task_id = ? AND seat = ? AND id = ?',
      task.id,
      lease.seat,
      lease.id,
    );
    audit(db, now, device.device_id, 'attestation_recorded', task.id);
    // The reviews open only when the whole gate accepts the test run, so it is asked right away.
    const first = task.tests_first === 1 && lease.role === 'test_run';
    // Once all others are back the gate decides again, also when a seat for the last look is open from before.
    const evaluate =
      objects || first || unfilled(db, task).every(({ role }) => role === 'final' && lease.role !== 'final');
    updateTask(db, task, {
      evaluate: evaluate ? 1 : task.evaluate,
      // An answer that counts for nothing is no better than none.
      ...(!fills && lease.familiar === 'new' ? { newcomer_left: 1 } : {}),
      simulated: report.simulated || device.standing !== 'verified' ? 1 : task.simulated,
    });
    return { evaluate: evaluate ? task.id : null, received_at };
  });
}

const taskOf = (lease: string): string => `task_${lease.split('_')[2]}`;
