import {
  ACTIVE_STATES,
  ApiError,
  type GateCheck,
  nextState,
  say,
  type TaskEvent,
  TERMINAL_STATES,
} from '@invitedhands/protocol';
import type { SqlValue } from '../driver.ts';
import { DAY, LIMITS } from '../limits.ts';
import {
  type DeviceRow,
  endedByThem,
  type IssueRow,
  type LeaseRow,
  type ParticipationRow,
  type ReleaseRow,
  type TaskRow,
} from '../rows.ts';
import { countHelper } from './askers.ts';
import { audit } from './caller.ts';
import type { Db } from './db.ts';
import { noteHelp } from './known.ts';
import { notePutAside, PUT_ASIDE } from './rounds.ts';
import { idsOf, isOver, TRIED } from './rules.ts';

/** Tasks, their seats and the people who hold them: reading them, and every step from one state to the next. */

const MAY_OFFER = `((accepting = 1 AND issues <> '[]')
  + 2 * (pulls <> '[]' OR json_array_length(standing, '$.pulls') > 0) + 4 * (accepting = 1 AND plans <> '[]'))`;

export function taskById(db: Db, id: string): TaskRow | null {
  return db.one<TaskRow>('SELECT * FROM tasks WHERE id = ?', id);
}

/** What is going on in one project, after every deadline that has passed there. */
export function tasksOf(db: Db, repo: string, now: number): TaskRow[] {
  const read = () =>
    db.all<TaskRow>('SELECT * FROM tasks INDEXED BY tasks_open WHERE repo = ? AND open = 1', repo);
  let tasks = read();
  const implementing = tasks.filter((task) => task.state === 'implementing');
  if (expireLeases(db, implementing, now)) tasks = read();
  return tasks.map((task) => settle(db, task, now)).filter((task) => task.open === 1);
}

export function openTaskOf(db: Db, repo: string, issue: number): TaskRow | null {
  return db.one<TaskRow>('SELECT * FROM tasks WHERE repo = ? AND issue = ? AND open = 1', repo, issue);
}

export function releaseOf(db: Db, task: TaskRow): ReleaseRow | null {
  return db.one<ReleaseRow>('SELECT * FROM releases WHERE repo = ? AND task_id = ?', task.repo, task.id);
}

/** Whatever is deleted or hidden in one of them is in the other as well. */
export const PARTICIPATION_TABLES = ['participation', 'participation_before'] as const;

const PARTICIPATION =
  'owner, task_id, revision, role, repo, issue, epoch, granted_at, outcome, ended_at, author, type, apart';

/** Every time this person got a job, also when they took the same seat again. */
export function historyOf(db: Db, owner: string): ParticipationRow[] {
  return db.all<ParticipationRow>(
    `SELECT ${PARTICIPATION} FROM participation WHERE owner = ?1
     UNION ALL SELECT ${PARTICIPATION} FROM participation_before WHERE owner = ?1`,
    owner,
  );
}

/** Before a seat is written again for the same person, what stood there is put aside. */
export function keepParticipation(
  db: Db,
  { owner, task_id, revision, role }: Pick<ParticipationRow, 'owner' | 'task_id' | 'revision' | 'role'>,
): void {
  db.sql.exec(
    `INSERT INTO participation_before (${PARTICIPATION}, n)
     SELECT ${PARTICIPATION},
       (SELECT COUNT(*) FROM participation_before
        WHERE owner = ?1 AND task_id = ?2 AND revision = ?3 AND role = ?4)
     FROM participation WHERE owner = ?1 AND task_id = ?2 AND revision = ?3 AND role = ?4`,
    owner,
    task_id,
    revision,
    role,
  );
}

/**
 * The present leases of one person, found through their own history. Looking through the leases of everybody would
 * take longer the more people there are.
 */
export function leasesOf(
  db: Db,
  owner: string,
  now: number,
): { leases: LeaseRow[]; history: ParticipationRow[] } {
  const history = historyOf(db, owner);
  const recent = history.filter((row) => row.granted_at > now - DAY && row.ended_at === null);
  if (recent.length === 0) return { leases: [], history };
  const leases = db.all<LeaseRow>(
    'SELECT * FROM leases WHERE task_id IN (SELECT value FROM json_each(?)) AND owner = ?',
    idsOf(recent.map((row) => row.task_id)),
    owner,
  );
  const over = leases.filter((lease) => lease.expires_at <= now);
  for (const lease of over) endLease(db, lease, 'expired', now, null);
  return {
    leases: leases.filter((lease) => lease.expires_at > now),
    history: over.length > 0 ? historyOf(db, owner) : history,
  };
}

/** Compare-and-set: the row must still be exactly what the caller looked at. */
export function updateTask(db: Db, task: TaskRow, changes: Partial<TaskRow>): TaskRow {
  const names = Object.keys(changes) as (keyof TaskRow)[];
  // Whatever changed, a seat may be free now.
  const set = [...names.map((name) => `${name} = ?`), 'version = version + 1, draw_at = 0'].join(', ');
  const changed = db.sql.exec(
    `UPDATE tasks SET ${set} WHERE id = ? AND state = ? AND version = ? RETURNING version`,
    ...names.map((name) => changes[name] as SqlValue),
    task.id,
    task.state,
    task.version,
  );
  if (changed.length !== 1) throw new ApiError('conflict', say('changed_meanwhile'));
  return { ...task, ...changes, version: task.version + 1 };
}

/** The only way a task changes state. */
export function moveTask(
  db: Db,
  task: TaskRow,
  events: TaskEvent | TaskEvent[],
  now: number,
  actor: string | null = null,
  changes: Partial<TaskRow> = {},
): TaskRow {
  const list = Array.isArray(events) ? events : [events];
  const state = list.reduce(nextState, task.state);
  const closing = TERMINAL_STATES.has(state);
  if (state !== 'implementing') {
    // Whoever still has the job loses it here, and that was no try.
    if (task.state === 'implementing')
      db.sql.exec(
        `UPDATE participation SET outcome = 'stopped', ended_at = ?1
         WHERE owner IN (SELECT owner FROM leases WHERE task_id = ?2) AND task_id = ?2 AND ended_at IS NULL`,
        now,
        task.id,
      );
    db.sql.exec('DELETE FROM leases WHERE task_id = ?', task.id);
  }
  if (state !== 'independent_review') db.sql.exec('DELETE FROM drawn WHERE task_id = ?', task.id);
  const moved = updateTask(db, task, {
    ...changes,
    state,
    ...(closing ? { open: 0, closed_at: now, evaluate: 0 } : {}),
  });
  audit(db, now, actor, list.at(-1)!, task.id);
  if (state === 'merged') noteHelp(db, task);
  // The maintainer has seen what was said about all parts together, and accepted the last one.
  if (state === 'merged' && task.built_by !== null)
    db.sql.exec(
      'DELETE FROM private_notes WHERE repo = ? AND goal = ? AND part <> goal AND objects = 1',
      task.repo,
      task.part_of,
    );
  if (closing || (ACTIVE_STATES.has(task.state) && !ACTIVE_STATES.has(state))) mayOffer(db, task.repo);
  return moved;
}

/** Something ended, so there may be room for something new. The next claim that looks at the project finds out. */
export function mayOffer(db: Db, repo: string): void {
  db.sql.exec(
    `UPDATE repositories SET offers = ${MAY_OFFER} WHERE key = ? AND blocked = 0 AND offers < ${MAY_OFFER}`,
    repo,
  );
}

export function writeChecks(db: Db, task: string, checks: GateCheck[]): void {
  db.sql.exec('UPDATE documents SET checks = ? WHERE task_id = ?', JSON.stringify(checks), task);
}

/** The issue is not offered again until the maintainer approves it anew. `why`: what they read about it, if anything. */
export function spendIssue(db: Db, task: TaskRow, why: string | null): void {
  db.sql.exec(
    'UPDATE issues SET spent = 1, refusal = ? WHERE repo = ? AND number = ? AND epoch = ? AND spent = 0',
    why,
    task.repo,
    task.issue,
    task.epoch,
  );
}

function countAbandonment(db: Db, task: TaskRow, now: number): void {
  const row = db.one<{ abandoned: number }>(
    `UPDATE issues SET abandoned = abandoned + 1 WHERE repo = ? AND number = ? AND epoch = ? RETURNING abandoned`,
    task.repo,
    task.issue,
    task.epoch,
  );
  if ((row?.abandoned ?? 0) < LIMITS.abandonmentsPerApproval) return;
  spendIssue(db, task, TRIED);
  if (task.open === 1) moveTask(db, task, 'superseded', now);
}

export function endLease(
  db: Db,
  lease: LeaseRow,
  outcome: NonNullable<ParticipationRow['outcome']>,
  now: number,
  actor: string | null,
): void {
  const gone = db.sql.exec(
    'DELETE FROM leases WHERE task_id = ? AND seat = ? AND id = ? AND fence = ? RETURNING id',
    lease.task_id,
    lease.seat,
    lease.id,
    lease.fence,
  );
  const task = taskById(db, lease.task_id);
  if (gone.length !== 1 || !task) throw new ApiError('gone', say('job_gone'));
  noteEnd(db, lease, task, outcome, now);
  const isNew = lease.familiar === 'new';
  if (lease.role !== 'implementer') {
    if (endedByThem(outcome) && lease.assigned !== 'own')
      db.sql.exec(
        `UPDATE tasks SET unanswered = unanswered + 1, newcomer_left = MAX(newcomer_left, ?), draw_at = 0
         WHERE id = ?`,
        isNew ? 1 : 0,
        task.id,
      );
    audit(db, now, actor, `review_${outcome}`, task.id);
    return;
  }
  // The last version is still there, and somebody else can go on with it at once.
  if (task.revision > 0) {
    moveTask(db, task, 'version_abandoned', now, actor);
    return;
  }
  const nobody = { implementer_device: null, implementer_owner: null };
  const back = moveTask(db, task, 'implementation_abandoned', now, actor, nobody);
  if (endedByThem(outcome)) gaveUp(db, back, isNew, now);
}

/** Two people end an issue by giving it up. Anybody can be new twice, so then it only goes to others first. */
export function gaveUp(db: Db, task: TaskRow, isNew: boolean, now: number): void {
  if (!isNew) {
    countAbandonment(db, task, now);
    return;
  }
  db.sql.exec(
    'UPDATE issues SET dropped_at = ? WHERE repo = ? AND number = ? AND epoch = ?',
    now,
    task.repo,
    task.issue,
    task.epoch,
  );
}

/** A project that this person can have made just for this. Finishing something there would prove nothing. */
export function isApart(db: Db, repo: string, { login }: DeviceRow): boolean {
  if (repo.split('/')[0] === login.toLowerCase()) return true;
  return (
    db.one(
      `SELECT 1 FROM repositories WHERE key = ? AND json_extract(summary, '$.only') IS NOT NULL`,
      repo,
    ) !== null
  );
}

/** What became of a job for the person who had it. `outcome` is null when its result counts. */
export function noteEnd(
  db: Db,
  lease: LeaseRow,
  task: TaskRow,
  outcome: ParticipationRow['outcome'],
  now: number,
): void {
  db.sql.exec(
    `UPDATE participation SET outcome = ?, ended_at = ?
     WHERE owner = ? AND task_id = ? AND revision = ? AND role = ?`,
    outcome,
    now,
    lease.owner,
    task.id,
    task.revision,
    lease.role,
  );
  if (outcome === null) countHelper(db, lease.owner, task);
}

/** True when a lease ran out, so that the caller has to read these tasks again. */
export function expireLeases(db: Db, tasks: Pick<TaskRow, 'id'>[], now: number): boolean {
  if (tasks.length === 0) return false;
  const expired = db.all<LeaseRow>(
    'SELECT * FROM leases WHERE task_id IN (SELECT value FROM json_each(?)) AND expires_at <= ?',
    idsOf(tasks.map((task) => task.id)),
    now,
  );
  for (const lease of expired) endLease(db, lease, 'expired', now, null);
  return expired.length > 0;
}

/** Whether a permission of ours runs or ran out a short time ago, so that its pull request can be open already. */
function canBeUnreported(db: Db, task: TaskRow, now: number): boolean {
  if (task.state !== 'qualified' && task.state !== 'release_authorized') return false;
  const release = releaseOf(db, task);
  return release !== null && now < release.expires_at + LIMITS.unreportedMs;
}

/** Applies every deadline that has passed for one task. Writes nothing when none has. */
export function settle(db: Db, task: TaskRow, now: number): TaskRow {
  let current = task;
  if (current.state === 'release_authorized' && (releaseOf(db, current)?.expires_at ?? 0) <= now)
    current = moveTask(db, current, 'release_lapsed', now);
  if (current.open === 0 || current.state === 'submitted') return current;
  if (isOver(current, now)) return canBeUnreported(db, current, now) ? current : ended(db, current, now);
  // Whoever has not looked by now holds up the others, so it goes back with what there is.
  if (
    current.state === 'independent_review' &&
    current.evaluate === 0 &&
    (current.decide_at ?? now + 1) <= now
  )
    current = updateTask(db, current, { evaluate: 1 });
  return current;
}

/** Nothing happened for so long that the work ends. */
function ended(db: Db, task: TaskRow, now: number): TaskRow {
  const over = moveTask(db, task, 'deadline_passed', now);
  if (task.asked_at !== null) {
    notePutAside(db, task);
    spendIssue(db, over, PUT_ASIDE);
  } else if (task.state === 'changes_requested') gaveUp(db, over, task.author_is === 'new', now);
  return over;
}

export function issueRow(db: Db, repo: string, number: number): IssueRow | null {
  return db.one<IssueRow>('SELECT * FROM issues WHERE repo = ? AND number = ?', repo, number);
}

/** Everything that is under way in this project. A pull request that is open already belongs to the maintainer. */
export function endAll(db: Db, repo: string, now: number): number {
  const affected = db
    .all<TaskRow>('SELECT * FROM tasks INDEXED BY tasks_open WHERE repo = ? AND open = 1', repo)
    .filter((task) => task.state !== 'submitted');
  for (const task of affected) moveTask(db, task, 'consent_withdrawn', now);
  return affected.length;
}

export function cancel(db: Db, task: TaskRow, checks: GateCheck[], now: number): void {
  const stopped = moveTask(db, task, 'consent_withdrawn', now);
  writeChecks(db, task.id, checks);
  // Whoever made the pull request could close and open it again forever, so one label allows two attempts.
  if (task.type === 'pull_request') countAbandonment(db, stopped, now);
}
