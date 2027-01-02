import {
  ApiError,
  endsInReport,
  needsPerson,
  type Policy,
  type Said,
  say,
  type TaskEnvelope,
  type TaskStatus,
} from '@invitedhands/protocol';
import { inRandomTurn, madeIt } from '../assignment.ts';
import { DAY, LIMITS } from '../limits.ts';
import { accountOf, type Caller, type DeviceRow, type OpeningRow, personKey, type TaskRow } from '../rows.ts';
import { finishedChanges } from '../sample.ts';
import { callerOf, readSwitches, spend } from './caller.ts';
import { type Db, insert, repoRow } from './db.ts';
import { statusOf } from './decisions.ts';
import { whyKeptOut } from './kept-out.ts';
import { isKnown } from './known.ts';
import { isNamed } from './named.ts';
import { releasesThisWeek } from './offers.ts';
import { isOfProject } from './own-checks.ts';
import { isOver, waitingForMaintainer } from './rules.ts';
import { historyOf, moveTask, releaseOf, taskById, tasksOf, updateTask } from './tasks.ts';

/**
 * A finished change whose writer does not open the pull request, because their computer is off for example. After a day
 * somebody else can do it, who allowed that. Only silence passes a change on: when the writer says no, or GitHub does not
 * let them, nobody else opens it. Otherwise this would be a way around a project that blocked them. A change that only
 * its project has seen waits for its writer, so nobody gets it into their account.
 */

const NOT_SENT = `SELECT id FROM tasks INDEXED BY tasks_open WHERE open = 1 AND state <> 'submitted'`;

export const openingOf = (db: Db, task: string, owner: string): OpeningRow | null =>
  db.one<OpeningRow>('SELECT * FROM openings WHERE task_id = ? AND owner = ?', task, owner);

export const openingsOf = (db: Db, task: string): OpeningRow[] =>
  db.all<OpeningRow>('SELECT * FROM openings WHERE task_id = ?', task);

/** Whether this computer may read the evidence of this change to open its pull request. */
export const mayReadToOpen = (db: Db, task: string, device: string): boolean =>
  openingsOf(db, task).some(({ device_id, until }) => device_id === device && until > db.clock());

/** Throws unless it is their turn. The writer always can, except while somebody else is at it. */
export function requireTurn(db: Db, task: TaskRow, given: OpeningRow | null, now: number): void {
  if (given && (given.until <= now || task.only_writer === 1))
    throw new ApiError('conflict', say('nothing_allowed'));
  if (!given && openingsOf(db, task.id).some(({ until }) => until > now))
    throw new ApiError('conflict', say('somebody_opens_it'));
}

interface Opens {
  device: DeviceRow;
  keys: readonly string[];
  /** Tasks that they worked on, whatever they did there. */
  took_part: ReadonlySet<string>;
  now: number;
}

function documentOf(db: Db, task: TaskRow): { policy: Policy; confirmations: string[] } | null {
  const row = db.one<{ envelope: string; confirmations: string }>(
    'SELECT envelope, confirmations FROM documents WHERE task_id = ?',
    task.id,
  );
  return (
    row && {
      policy: (JSON.parse(row.envelope) as TaskEnvelope).policy,
      confirmations: JSON.parse(row.confirmations) as string[],
    }
  );
}

/** Whether the project takes one more pull request now. Asked again before the permission. */
function hasRoom(db: Db, task: TaskRow, { submission }: Policy, now: number): boolean {
  if (submission.mode === 'preview' || repoRow(db, task.repo)?.blocked !== 0) return false;
  const waiting = waitingForMaintainer(tasksOf(db, task.repo, now)).filter(
    ({ state }) => state !== 'qualified',
  );
  return (
    waiting.length < submission.max_open_pull_requests &&
    releasesThisWeek(db, task.repo, now, task.id) < submission.max_pull_requests_per_week
  );
}

/**
 * Whether somebody known who is not of the project looked at this version. Otherwise one account could write a change, do
 * all checks of it for its own project, and get it opened from the account of a stranger, although nobody else ever saw
 * it. Whom the project named for the security review counts as one of the project. The program of whoever opens it asks
 * the evidence the same. It cannot see who is known here.
 */
const wasSeenOutside = (db: Db, task: TaskRow): boolean =>
  db
    .all<Pick<DeviceRow, 'login' | 'owner'>>(
      `SELECT d.login, d.owner FROM attestations a JOIN devices d ON d.device_id = a.device_id
       WHERE a.task_id = ? AND a.revision = ? AND a.fills = 1 AND a.objects = 0
         AND a.role IN ('correctness', 'security') AND a.assigned IS NOT 'own'`,
      task.id,
      task.revision,
    )
    .some((person) => !isOfProject(db, task, person) && isKnown(db, person.owner));

function mayOpen(db: Db, task: TaskRow, { device, keys, took_part, now }: Opens): boolean {
  if (task.state !== 'qualified' || task.only_writer === 1 || task.simulated === 1) return false;
  if (isOver(task, now) || endsInReport(task.type) || took_part.has(task.id) || madeIt(task, device))
    return false;
  if (task.by_licence === 1 && !keys.includes(task.repo)) return false;
  if (task.invited !== null && !isNamed(db, task.repo, JSON.parse(task.invited), device)) return false;
  const decided = db.one<{ at: number }>(
    `SELECT decided_at AS at FROM evidence WHERE candidate_digest = ? AND task_id = ? AND withdrawn IS NULL`,
    task.candidate_digest,
    task.id,
  );
  if (!decided || now - decided.at < LIMITS.openings.writerMs) return false;
  const before = openingsOf(db, task.id);
  // Whoever belongs to the project gives every one back, and only their own program can see that.
  if (before.filter((one) => one.passed_on === 0).length >= LIMITS.openings.perChange) return false;
  if (before.some(({ owner, until }) => owner === device.owner || until > now)) return false;
  const document = documentOf(db, task);
  // Nobody can sign for what somebody else wrote.
  if (!document || needsPerson(document.policy, document.confirmations)) return false;
  return wasSeenOutside(db, task) && hasRoom(db, task, document.policy, now);
}

/** What they have right now, or null. One at a time for each account, whatever number of computers it has. */
function present(db: Db, owner: string, now: number): { row: OpeningRow; task: TaskRow } | null {
  const rows = db.all<OpeningRow>('SELECT * FROM openings WHERE owner = ? AND until > ?', owner, now);
  for (const row of rows) {
    const task = taskById(db, row.task_id);
    if (task && ['qualified', 'release_authorized'].includes(task.state)) return { row, task };
  }
  return null;
}

/** Whoever lets it pass does not get the same change again, so nobody can hold it up. */
export function claimOpening(
  db: Db,
  caller: Caller,
  keys: readonly string[],
): { opening: { task: TaskStatus; until: number } | null; reasons: Said[] } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    if (!readSwitches(db).releases) throw new ApiError('paused', say('submissions_paused'));
    if (accountOf(device) === null) throw new ApiError('forbidden', say('only_simulated'));
    const has = present(db, device.owner, now);
    // The same answer once more, in case the first one got lost.
    if (has && has.row.device_id === device.device_id)
      return {
        opening: { task: statusOf(db, has.task, device.owner), until: has.row.until },
        reasons: [],
      };
    if (!has && closedOne(db, device.owner, now))
      return {
        opening: null,
        reasons: [say('closed_what_they_opened', { number: LIMITS.openings.closedMs / DAY })],
      };
    const away = has ? null : whyKeptOut(db, device, keys, now);
    if (away) return { opening: null, reasons: [away] };
    const known = isKnown(db, device.owner);
    const took_part = new Set(historyOf(db, device.owner).map(({ task_id }) => task_id));
    const who: Opens = { device, keys, took_part, now };
    const task =
      has || !known
        ? undefined
        : inRandomTurn(finishedChanges(db.sql, keys), ({ repo }) => repo).find((one) =>
            mayOpen(db, one, who),
          );
    if (!task) return { opening: null, reasons: [say(known ? 'nothing_to_open' : 'opening_for_known')] };
    spend(db, caller);
    const until = now + LIMITS.openings.forMs;
    insert(db, 'openings', {
      ...{ task_id: task.id, owner: device.owner, device_id: device.device_id },
      ...{ at: now, until, closed_at: null, passed_on: 0, returned: 0 },
    });
    return { opening: { task: statusOf(db, task, device.owner), until }, reasons: [] };
  });
}

const closedOne = (db: Db, owner: string, now: number): boolean =>
  db.one(
    'SELECT 1 FROM openings WHERE owner = ? AND closed_at > ?',
    owner,
    now - LIMITS.openings.closedMs,
  ) !== null;

/**
 * `account` opened the pull request of this change and closed it again. When they did it for somebody else, that is no
 * answer of the project: only their turn ends, and the next one can open it. Otherwise one account could end one
 * finished change after the other. False when it counts as the answer: the writer closed it, or somebody of the project.
 * Whether somebody of the project ever closed it or wrote there was asked before, see `closed_by_opener`.
 */
export function endsOnlyTheirTurn(db: Db, task: TaskRow, account: number, now: number): boolean {
  const owner = personKey('', account);
  // Without its writer there is nothing left to open, and after so long nobody opens it any more.
  if (task.implementer_device === null || task.implementer_owner === owner || isOver(task, now)) return false;
  const device = db.one<DeviceRow>('SELECT * FROM devices WHERE owner = ? LIMIT 1', owner);
  if (device && isOfProject(db, task, device)) return false;
  db.sql.exec(
    `INSERT INTO openings (task_id, owner, device_id, at, until, closed_at) VALUES (?1, ?2, '', ?3, ?3, ?3)
     ON CONFLICT (task_id, owner) DO UPDATE SET until = MIN(until, ?3), closed_at = COALESCE(closed_at, ?3)`,
    task.id,
    owner,
    now,
  );
  // Somebody else can have the permission by now.
  db.sql.exec(
    `UPDATE releases SET expires_at = MIN(expires_at, ?1), submitted_at = NULL
     WHERE repo = ?2 AND task_id = ?3 AND (submitted_at IS NOT NULL OR owner = ?4)`,
    now,
    task.repo,
    task.id,
    owner,
  );
  if (task.state !== 'submitted') return true;
  moveTask(db, task, 'closed_by_opener', now, null, {
    ...{ pull_request: null, head_commit: null, submitted_at: null, pushed: 0, checked_at: 0 },
  });
  db.sql.exec(
    'UPDATE issues SET spent = 0 WHERE repo = ? AND number = ? AND epoch = ? AND spent = 1',
    task.repo,
    task.issue,
    task.epoch,
  );
  return true;
}

/** The same for a pull request that nobody reported. */
export const closedByOpener = (db: Db, taskId: string, account: number): boolean =>
  db.tx((now) => {
    const task = taskById(db, taskId);
    return task !== null && endsOnlyTheirTurn(db, task, account, now);
  });

/** See `NotSentRequestSchema`. What somebody else than the writer says ends only their own turn. */
export function notSent(db: Db, caller: Caller, taskId: string): TaskStatus {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const task = taskById(db, taskId);
    const writes = task?.implementer_device === device.device_id;
    if (!task || (!writes && openingOf(db, task.id, device.owner)?.device_id !== device.device_id))
      throw new ApiError('not_found', say('no_such_task'));
    if (!['qualified', 'release_authorized'].includes(task.state)) return statusOf(db, task, device.owner);
    spend(db, caller);
    if (!writes && releaseOf(db, task)?.owner !== device.owner)
      db.sql.exec(
        'UPDATE openings SET passed_on = 1 WHERE task_id = ? AND owner = ? AND until > ?',
        task.id,
        device.owner,
        now,
      );
    // After a no of the writer no permission for it holds, whoever has it. Somebody else ends only their own.
    if (writes)
      db.sql.exec(
        `UPDATE releases SET expires_at = MIN(expires_at, ?) WHERE repo = ? AND task_id = ? AND submitted_at IS NULL`,
        now,
        task.repo,
        task.id,
      );
    else {
      if (releaseOf(db, task)?.device_id === device.device_id)
        endPermissions(db, device.device_id, now, task.id);
      db.sql.exec('UPDATE openings SET returned = 1 WHERE task_id = ? AND owner = ?', task.id, device.owner);
    }
    db.sql.exec(
      'UPDATE openings SET until = MIN(until, ?) WHERE task_id = ? AND (? OR owner = ?)',
      now,
      task.id,
      writes ? 1 : 0,
      device.owner,
    );
    return statusOf(db, writes ? updateTask(db, task, { only_writer: 1 }) : task, device.owner);
  });
}

/** Permissions that this computer has and has not used. They lapse at once. `task`: only for this one. */
function endPermissions(db: Db, device: string, now: number, task: string | null = null): void {
  db.sql.exec(
    `UPDATE releases SET expires_at = MIN(expires_at, ?1)
     WHERE device_id = ?2 AND submitted_at IS NULL AND (?3 IS NULL OR task_id = ?3)`,
    now,
    device,
    task,
  );
}

/** Somebody was blocked or leaves: nothing that they were allowed to open goes on. */
export function endOpenings(db: Db, { device_id, owner }: DeviceRow, now: number): void {
  endPermissions(db, device_id, now);
  db.sql.exec(
    'UPDATE openings SET until = MIN(until, ?), returned = 1 WHERE owner = ? AND device_id = ?',
    ...[now, owner, device_id],
  );
}

/**
 * Who opened what for others, when they leave. The pull request itself is public at GitHub. As long as a change is not
 * sent, the number of the account stays, or one that they opened and never reported would not be found. It also stays
 * when they closed what they had opened, or leaving and coming back would give them the next one.
 */
export function forgetOpenings(db: Db, { device_id, owner }: DeviceRow): void {
  db.sql.exec(
    `UPDATE releases SET envelope = '', device_id = '',
       owner = CASE WHEN submitted_at IS NULL THEN owner ELSE '' END WHERE device_id = ?`,
    device_id,
  );
  db.sql.exec(`UPDATE openings SET device_id = '' WHERE owner = ? AND device_id = ?`, owner, device_id);
  if (!db.one('SELECT 1 FROM devices WHERE owner = ? AND device_id <> ?', owner, device_id))
    db.sql.exec(
      `DELETE FROM openings WHERE owner = ? AND closed_at IS NULL AND task_id NOT IN (${NOT_SENT})`,
      owner,
    );
}

/** Once a change is sent or its work has ended, nobody needs to know who could have opened it. */
export const forgetOldOpenings = (db: Db, now: number): void => {
  db.sql.exec(
    `DELETE FROM openings WHERE COALESCE(closed_at, 0) <= ? AND task_id NOT IN (${NOT_SENT})`,
    now - LIMITS.openings.closedMs,
  );
};
