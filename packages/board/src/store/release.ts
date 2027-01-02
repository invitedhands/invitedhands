import { ApiError, say, type TaskEvent, type TaskStatus } from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import {
  type AttestationRow,
  accountOf,
  type Caller,
  type DeviceRow,
  type Material,
  type OpeningRow,
  type ReleaseRow,
  type TaskRow,
} from '../rows.ts';
import { callerOf, countUpstream, readSwitches, requireWork, spend } from './caller.ts';
import { type Db, insert, update } from './db.ts';
import { readMaterial, statusOf } from './decisions.ts';
import { contributor, releasesThisWeek } from './offers.ts';
import { openingOf, requireTurn } from './openings.ts';
import { openPullRequests } from './projects.ts';
import { enter } from './record.ts';
import { isOver, waitingForMaintainer } from './rules.ts';
import { moveTask, releaseOf, settle, spendIssue, taskById, tasksOf } from './tasks.ts';

/** From the finished change to the pull request. */

/** `given`: null for the writer, who can always open it. Somebody else only after they got it, see `openings.ts`. */
function theirTask(
  db: Db,
  device: DeviceRow,
  taskId: string,
  now: number,
): { task: TaskRow; given: OpeningRow | null } {
  const task = taskById(db, taskId);
  const writes = task?.implementer_device === device.device_id;
  const given = task && !writes ? openingOf(db, task.id, device.owner) : null;
  if (!task || (!writes && given?.device_id !== device.device_id))
    throw new ApiError('not_found', say('no_such_task'));
  return { task: settle(db, task, now), given };
}

/** The permission that is running, or a refusal when somebody else has it. */
function runningPermission(db: Db, task: TaskRow, device: DeviceRow): ReleaseRow {
  const release = releaseOf(db, task)!;
  if (release.device_id !== device.device_id) throw new ApiError('conflict', say('somebody_opens_it'));
  return release;
}

/**
 * Whether this computer may still say that the pull request is there. The writer may. Somebody else only while the
 * permission is theirs and they did not give their turn back or close what they had opened. Reporting late is fine.
 */
function requireReporter(db: Db, task: TaskRow, { device_id }: DeviceRow, given: OpeningRow | null): void {
  if (!given) return;
  const ended = given.closed_at !== null || given.returned === 1 || task.only_writer === 1;
  if (ended || releaseOf(db, task)?.device_id !== device_id)
    throw new ApiError('conflict', say('nothing_allowed'));
}

/** A pause of all work holds for permissions too. */
function requireReleases(db: Db): void {
  requireWork(db);
  if (!readSwitches(db).releases) throw new ApiError('paused', say('submissions_paused'));
}

export function prepareRelease(
  db: Db,
  caller: Caller,
  taskId: string,
):
  | { kind: 'authorized'; envelope: string; changeset: string }
  | {
      kind: 'decide';
      material: Material;
      unconfirmed: string[];
      open: number[];
      /** Who opens it, when that is not the writer. */
      opener: { login: string; account: number } | null;
      /** The evidence as it is given out now. Its certificate names whoever had the last permission. Null in a simulation. */
      evidence: string | null;
    } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, given } = theirTask(db, device, taskId, now);
    requireReleases(db);
    const material = readMaterial(db, task, true);
    if (task.state === 'release_authorized')
      return {
        kind: 'authorized',
        envelope: runningPermission(db, task, device).envelope,
        changeset: material.changeset!,
      };
    if (task.state !== 'qualified')
      throw new ApiError(
        'conflict',
        task.state === 'submitted'
          ? say('pull_request_open', { number: task.pull_request! })
          : say('not_ready_to_send'),
        `It is ${task.state.replaceAll('_', ' ')}.`,
      );
    if (isOver(task, now)) throw new ApiError('conflict', say('not_ready_to_send'), 'Its time has passed.');
    requireTurn(db, task, given, now);
    countUpstream(db, device.owner, now);
    const open = openPullRequests(db, task.repo);
    const opener = given && { login: device.login, account: accountOf(device)! };
    const found = db.one<{ body: string }>(
      'SELECT body FROM evidence WHERE candidate_digest = ? AND task_id = ?',
      task.candidate_digest,
      task.id,
    );
    const evidence = found?.body ?? null;
    return { kind: 'decide', material, unconfirmed: unconfirmed(db, task, now), open, opener, evidence };
  });
}

/** Lapsed permissions in the same repository whose pull request may have been opened but never reported. */
function unconfirmed(db: Db, task: TaskRow, now: number): string[] {
  return db
    .all<ReleaseRow>('SELECT * FROM releases WHERE repo = ?', task.repo)
    .filter(
      (row) =>
        row.task_id !== task.id &&
        row.submitted_at === null &&
        row.expires_at <= now &&
        row.issued_at > now - LIMITS.submissionWindowMs,
    )
    .map((row) => row.task_id)
    .slice(0, LIMITS.unreportedAtOnce);
}

/** The board has another key than when this was finished. No review is lost, and the gate decides about them once more. */
export function decideAgain(db: Db, taskId: string, version: number): boolean {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (task?.state !== 'qualified' || task.version !== version) return false;
    moveTask(db, task, 'review_lost', now, null, { evidence_digest: null, evaluate: 1, seats_since: now });
    return true;
  });
}

interface Release {
  task: { id: string; version: number };
  grant: Omit<ReleaseRow, 'repo' | 'task_id' | 'submitted_at' | 'owner' | 'device_id'>;
  /** `others`: when this person sent their other changes, as it was when the rules of the project were asked. */
  limits: { weekly_cap: number; max_open: number; others: number[] | null };
  title: string;
  /** From now on everybody can read the evidence. `leaf`: its entry in the public record. `body`: null when it stays. */
  evidence: { leaf: string | null; body: string | null };
}

export function authorizeRelease(
  db: Db,
  caller: Caller,
  { task: { id, version }, grant, limits, title, evidence }: Release,
): string {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, given } = theirTask(db, device, id, now);
    requireReleases(db);
    // Two requests at once: both get the permission that was written first.
    if (task.state === 'release_authorized') return runningPermission(db, task, device).envelope;
    if (task.state !== 'qualified' || task.version !== version || task.simulated === 1 || isOver(task, now))
      throw new ApiError('conflict', say('changed_meanwhile'));
    requireTurn(db, task, given, now);
    // Other results that wait for their turn do not count here, or two of them would block each other.
    const before = waitingForMaintainer(tasksOf(db, task.repo, now)).filter(
      (other) => other.id !== task.id && other.state !== 'qualified',
    );
    if (before.length >= limits.max_open) throw new ApiError('conflict', say('maintainer_has_enough'));
    if (!hasFewNewPeople(db, task)) throw new ApiError('conflict', say('changed_meanwhile'));
    const { weekly_cap, others } = limits;
    const { pull_requests } = contributor(db, device.device_id, task.repo, task.id);
    if (others && pull_requests.some((at) => !others.includes(at)))
      throw new ApiError('conflict', say('changed_meanwhile'));
    if (releasesThisWeek(db, task.repo, now, task.id) >= weekly_cap)
      throw new ApiError('conflict', say('enough_this_week'));
    spend(db, caller);
    const row = { ...grant, owner: device.owner, device_id: device.device_id };
    insert(
      db,
      'releases',
      { repo: task.repo, task_id: task.id, ...row },
      update('repo, task_id', ...Object.keys(row)),
    );
    if (evidence.body !== null)
      db.sql.exec(
        'UPDATE evidence SET body = ? WHERE candidate_digest = ? AND task_id = ? AND withdrawn IS NULL',
        evidence.body,
        task.candidate_digest,
        task.id,
      );
    if (evidence.leaf !== null) enter(db, now, evidence.leaf);
    moveTask(db, task, 'release_authorized', now, device.device_id, { checked_at: now, title });
    return grant.envelope;
  });
}

/**
 * Counted once more, in the same step as the permission: whatever happened to the seats meanwhile, a change with two new
 * people, or with one who looked for safety, never goes out.
 */
function hasFewNewPeople(db: Db, task: TaskRow): boolean {
  const rows = db.all<Pick<AttestationRow, 'owner' | 'role' | 'familiar'>>(
    'SELECT owner, role, familiar FROM attestations WHERE task_id = ? AND revision = ? AND fills = 1',
    task.id,
    task.revision,
  );
  const fresh = rows.filter(({ role, familiar }) => role !== 'implementer' && familiar === 'new');
  const people = new Set(fresh.map(({ owner }) => owner)).size + (task.author_is === 'new' ? 1 : 0);
  return people <= LIMITS.newPeople.perChange && fresh.every(({ role }) => role !== 'security');
}

export function prepareSubmission(
  db: Db,
  caller: Caller,
  taskId: string,
  pull: number,
): Material | TaskStatus {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, given } = theirTask(db, device, taskId, now);
    requireReporter(db, task, device, given);
    if (task.pull_request !== null) {
      if (task.pull_request === pull) return statusOf(db, task, device.owner);
      throw new ApiError('conflict', say('pull_request_open', { number: task.pull_request! }));
    }
    if (!awaitsPullRequest(db, task)) throw new ApiError('conflict', say('nothing_allowed'));
    countUpstream(db, device.owner, now);
    return readMaterial(db, task, false);
  });
}

/** A permission that ran out before the report arrived still belongs to this candidate. */
function awaitsPullRequest(db: Db, task: TaskRow): boolean {
  return task.state === 'release_authorized' || (task.state === 'qualified' && releaseOf(db, task) !== null);
}

/** Called only after GitHub has shown the pull request on the authorised branch. */
export function confirmPullRequest(db: Db, caller: Caller, taskId: string, pull: ShownPull): TaskStatus {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, given } = theirTask(db, device, taskId, now);
    requireReporter(db, task, device, given);
    if (task.pull_request === pull.number) return statusOf(db, task, device.owner);
    if (!awaitsPullRequest(db, task)) throw new ApiError('conflict', say('nothing_allowed'));
    spend(db, caller);
    return statusOf(db, confirmed(db, task, pull, now, device.device_id), device.owner);
  });
}

/** One that we found and nobody reported. False when the work ended while GitHub was being read. */
export function foundPullRequest(db: Db, taskId: string, pull: ShownPull): boolean {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (task?.pull_request === pull.number) return true;
    if (!task || !awaitsPullRequest(db, task)) return false;
    confirmed(db, task, pull, now, null);
    return true;
  });
}

interface ShownPull {
  number: number;
  head_commit: string;
}

function confirmed(
  db: Db,
  task: TaskRow,
  { number, head_commit }: ShownPull,
  now: number,
  actor: string | null,
): TaskRow {
  const events: TaskEvent[] =
    task.state === 'qualified'
      ? ['release_authorized', 'pull_request_confirmed']
      : ['pull_request_confirmed'];
  const next = moveTask(db, task, events, now, actor, {
    pull_request: number,
    head_commit,
    submitted_at: now,
    checked_at: now,
  });
  db.sql.exec(
    `UPDATE releases SET submitted_at = ?, envelope = '' WHERE repo = ? AND task_id = ?`,
    now,
    task.repo,
    task.id,
  );
  spendIssue(db, next, null);
  return next;
}
