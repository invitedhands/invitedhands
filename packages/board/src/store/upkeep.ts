import { LONGEST_CLAIM_MS, MAX_CLOCK_SKEW_S } from '@invitedhands/protocol';
import { shuffled } from '../assignment.ts';
import { DAY, LIMITS, RETENTION } from '../limits.ts';
import { OFFERS, type RepoRow, type TaskRow } from '../rows.ts';
import { someOpenTasks } from '../sample.ts';
import { FORGETTABLE } from './being-read.ts';
import { type Db, insert, setting } from './db.ts';
import { forgetKeptOut } from './kept-out.ts';
import { forget, welcome } from './known.ts';
import { forgetOldOpenings } from './openings.ts';
import { startProject } from './operator.ts';
import { idsOf } from './rules.ts';
import {
  expireLeases,
  mayOffer,
  PARTICIPATION_TABLES,
  releaseOf,
  settle,
  taskById,
  updateTask,
} from './tasks.ts';

/** What runs without anybody asking: deadlines, deleting, looking at GitHub again. */

export const SOMEBODY_LEFT = 'A participant deleted their data, so this result can no longer be checked.';

const DETAILS_GONE =
  'The change and the reviews were deleted, after 90 days or because somebody who took part deleted their data. The certificate stays valid.';

/**
 * Deadlines, releases that lapsed, and retention. Safe to run at any time and as often as wanted. Requests apply the
 * deadlines of whatever they look at themselves, so it does not matter that a run may not get to every task.
 */
export function cleanup(db: Db): void {
  db.limiters.turn(db.clock());
  db.tx((now) => {
    const over = someOpenTasks(
      db.sql,
      `t.state = 'release_authorized' OR t.stepped_at <= ? OR (t.decide_at <= ? AND t.evaluate = 0)
         OR EXISTS (SELECT 1 FROM leases l WHERE l.task_id = t.id AND l.expires_at <= ?)`,
      now - LIMITS.taskLifetimeMs,
      now,
      now,
    );
    expireLeases(db, over, now);
    for (const { id } of over) settle(db, taskById(db, id)!, now);
    db.sql.exec('DELETE FROM nonces WHERE created < ?', Math.floor(now / 1000) - MAX_CLOCK_SKEW_S - 1);
    const paused = db.all<RepoRow>(
      `SELECT * FROM repositories INDEXED BY repositories_offers WHERE offers = ${OFFERS.blocked} AND stopped_at <= ?`,
      now - LIMITS.stoppedMs,
    );
    for (const repo of paused) startProject(db, repo, now);
    welcome(db, now);
  });
  db.tx((now) => retain(db, now));
}

function retain(db: Db, now: number): void {
  const last = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'retention_at'`);
  if (last && now - Number(last.value) < LIMITS.retentionEveryMs) return;
  // The report about a pull request is read as long as the evidence of a submitted change. After a permission the pull
  // request can exist without us knowing it, and without its evidence it would look forged.
  const discarded = db.all<TaskRow>(
    `SELECT * FROM tasks WHERE open = 0 AND CASE
       WHEN submitted_at IS NOT NULL THEN submitted_at <= ?2
       WHEN state = 'checked' OR EXISTS (SELECT 1 FROM releases r WHERE r.repo = tasks.repo AND r.task_id = tasks.id)
         THEN closed_at <= ?2
       ELSE closed_at <= ?1 END LIMIT ?3`,
    now - RETENTION.discardedMs,
    now - RETENTION.submittedMs,
    LIMITS.cleanupBatch,
  );
  purge(db, discarded);
  const unused = db.sql.exec(
    `DELETE FROM issues WHERE (repo, number) IN
       (SELECT repo, number FROM issues WHERE look_at <= ? AND ${FORGETTABLE} LIMIT ?) RETURNING number`,
    now,
    LIMITS.cleanupBatch,
  );
  const old = db.all<TaskRow>(
    'SELECT * FROM tasks INDEXED BY tasks_open WHERE open = 1 AND submitted_at <= ?',
    now - RETENTION.submittedMs,
  );
  for (const task of old) deleteContent(db, task);
  for (const table of PARTICIPATION_TABLES)
    db.sql.exec(
      `DELETE FROM ${table} WHERE granted_at <= CASE type WHEN 'plan' THEN ? ELSE ? END
       AND task_id NOT IN (SELECT id FROM tasks)`,
      now - RETENTION.planPeopleMs,
      now - LIMITS.sameAuthorMs,
    );
  db.sql.exec('DELETE FROM private_notes WHERE at <= ?', now - RETENTION.privateNotesMs);
  db.sql.exec('DELETE FROM given_back WHERE at <= ?', now - RETENTION.givenBackMs);
  db.sql.exec('DELETE FROM spoken_for WHERE since <= ?', now - LONGEST_CLAIM_MS);
  db.sql.exec('DELETE FROM looked_for WHERE until <= ?', now);
  db.sql.exec('DELETE FROM gave_way WHERE at <= ?', now - LONGEST_CLAIM_MS);
  db.sql.exec('DELETE FROM joined WHERE at <= ?', now - LONGEST_CLAIM_MS);
  forgetOldOpenings(db, now);
  forgetKeptOut(db, now);
  db.sql.exec('DELETE FROM asked WHERE at <= ?', now - DAY);
  db.sql.exec('DELETE FROM helped WHERE at <= ?', now - RETENTION.helpedMs);
  db.sql.exec('DELETE FROM standing_checks WHERE started_at <= ?', now - LIMITS.taskLifetimeMs);
  db.sql.exec('DELETE FROM webhook_deliveries WHERE received_at <= ?', now - RETENTION.webhookMs);
  db.sql.exec('DELETE FROM unread_policies WHERE started_at <= ?', now - LIMITS.slowPolicyAgainMs);
  db.sql.exec('DELETE FROM audit WHERE at <= ?', now - RETENTION.auditMs);
  forgetIdle(db, now);
  // With more to delete, the next run goes on.
  if (Math.max(discarded.length, unused.length) < LIMITS.cleanupBatch)
    setting(db, 'retention_at', String(now));
}

/**
 * People stop without telling us. What is public of their work stays, and whoever comes back connects again. Then they
 * can also delete the rest.
 */
function forgetIdle(db: Db, now: number): void {
  const gone = db.sql.exec(
    `DELETE FROM devices WHERE device_id IN (SELECT device_id FROM devices WHERE seen <= ? LIMIT ?) RETURNING owner`,
    now - RETENTION.idleMs,
    LIMITS.cleanupBatch,
  );
  for (const owner of new Set(gone.map((row) => String(row.owner))))
    if (!db.one('SELECT 1 FROM devices WHERE owner = ?', owner)) forget(db, owner);
}

/** Patches, signed statements and evidence. */
function deleteContent(db: Db, task: TaskRow): void {
  // Of versions that were given up.
  db.sql.exec(
    `DELETE FROM evidence WHERE task_id = ?1
       AND candidate_digest IN (SELECT digest FROM candidates WHERE task_id = ?1 AND digest IS NOT ?2)`,
    task.id,
    task.candidate_digest,
  );
  db.sql.exec('DELETE FROM candidates WHERE task_id = ?', task.id);
  db.sql.exec('DELETE FROM attestations WHERE task_id = ?', task.id);
  if (task.submitted_at !== null) keepCertificate(db, task);
  else
    db.sql.exec(
      'DELETE FROM evidence WHERE candidate_digest = ? AND task_id = ?',
      task.candidate_digest,
      task.id,
    );
}

/**
 * An honest pull request must not look forged because we deleted something. The certificate says no more than the
 * pull request itself: project, issue, files, who wrote it and who opened it. When the one who opened it for somebody else
 * has deleted their data, their name goes now. A withdrawn code keeps only the reason.
 */
export function keepCertificate(db: Db, task: TaskRow): void {
  const writer = task.implementer_owner;
  const opener = releaseOf(db, task)?.owner || null;
  if (opener === null)
    db.sql.exec(
      'UPDATE evidence SET withdrawn = ? WHERE candidate_digest = ? AND task_id = ? AND withdrawn IS NULL',
      SOMEBODY_LEFT,
      task.candidate_digest,
      task.id,
    );
  db.sql.exec(
    `UPDATE evidence SET whole = 0, open = 1, writer = CASE WHEN withdrawn IS NULL THEN ? END,
       opener = CASE WHEN withdrawn IS NULL THEN ? END,
       body = CASE WHEN withdrawn IS NULL
         THEN json_object('certificate', json_extract(body, '$.certificate'), 'note', ?) ELSE '' END
     WHERE candidate_digest = ? AND task_id = ? AND whole = 1`,
    writer,
    opener === writer ? null : opener,
    DETAILS_GONE,
    task.candidate_digest,
    task.id,
  );
}

export function purge(db: Db, tasks: TaskRow[]): void {
  if (tasks.length === 0) return;
  for (const task of tasks) {
    deleteContent(db, task);
    db.sql.exec('DELETE FROM documents WHERE task_id = ?', task.id);
    db.sql.exec('DELETE FROM rounds WHERE task_id = ?', task.id);
    db.sql.exec('DELETE FROM releases WHERE repo = ? AND task_id = ?', task.repo, task.id);
    if (task.type === 'pull_request')
      db.sql.exec(
        'DELETE FROM reports WHERE repo = ? AND pull = ? AND task_id = ?',
        task.repo,
        task.issue,
        task.id,
      );
    db.sql.exec('DELETE FROM tasks WHERE id = ?', task.id);
  }
  // Whoever wrote or read a plan reviews none of its parts, however long those take. Whose plan it was does not matter.
  const plans = tasks.filter((task) => task.type === 'plan' && task.state === 'checked');
  for (const table of PARTICIPATION_TABLES) {
    if (plans.length > 0)
      db.sql.exec(
        `UPDATE ${table} SET author = NULL WHERE task_id IN (SELECT value FROM json_each(?))`,
        idsOf(plans.map((task) => task.id)),
      );
    // Who reviewed whom is needed for longer than the work itself.
    db.sql.exec(
      `DELETE FROM ${table} WHERE task_id IN (SELECT value FROM json_each(?))
       AND (author IS NULL OR outcome IS NOT NULL OR granted_at <= ?)`,
      idsOf(tasks.filter((task) => !plans.includes(task)).map((task) => task.id)),
      db.clock() - LIMITS.sameAuthorMs,
    );
  }
}

/**
 * Open tasks that should be compared with GitHub. In random order: a task whose check keeps failing or running out of
 * time must not keep the others waiting.
 */
export function dueTasks(db: Db): string[] {
  const now = db.clock();
  const undecided = db.all<{ id: string }>(
    `SELECT id FROM tasks INDEXED BY tasks_review
     WHERE open = 1 AND state = 'independent_review' AND evaluate = 1 LIMIT ?`,
    LIMITS.cleanupBatch,
  );
  const due = someOpenTasks(
    db.sql,
    `t.evaluate = 0 AND CASE t.state WHEN 'submitted'
       THEN t.checked_at = 0 OR MAX(t.checked_at, (SELECT states_at FROM repositories WHERE key = t.repo)) <= ?
       ELSE t.checked_at <= ? END`,
    now - LIMITS.recheckSubmittedMs,
    now - LIMITS.recheckOpenMs,
  );
  return shuffled([...undecided, ...due])
    .slice(0, LIMITS.recheckBatch)
    .map((task) => task.id);
}

/** Marks tasks for a new look at GitHub. An event can do nothing else, whatever it claims. */
export function webhook(
  db: Db,
  delivery: string,
  signature: string,
  target: { repo: string; issue: number | null; pull: number | null },
): string[] {
  return db.tx((now) => {
    // The signature covers only the body, so the same body under another number of delivery is the same delivery.
    // A real number has no colon.
    const signed = `body:${signature}`;
    if (db.one('SELECT 1 FROM webhook_deliveries WHERE id IN (?, ?)', delivery, signed)) return [];
    const whole = target.issue === null && target.pull === null;
    const affected = db
      .all<TaskRow>('SELECT * FROM tasks INDEXED BY tasks_open WHERE repo = ? AND open = 1', target.repo)
      .filter(
        (task) =>
          whole ||
          (task.type === 'pull_request'
            ? task.issue === target.pull
            : task.issue === target.issue ||
              // An unknown pull request may be the one we are waiting for, or a competitor.
              (target.pull !== null &&
                task.type !== 'plan' &&
                (task.pull_request === target.pull || task.pull_request === null))),
      );
    // The event may be a new label or another text, so the next claim reads it without waiting, and what was wrong
    // with it may be corrected.
    const waiting = db.sql.exec(
      `UPDATE issues SET look_at = 0, refusal = NULL
       WHERE repo = ? AND number IN (?, ?) AND (look_at > ? OR refusal IS NOT NULL) RETURNING number`,
      target.repo,
      target.pull,
      target.issue,
      now,
    );
    if (waiting.length > 0) mayOffer(db, target.repo);
    if (affected.length + waiting.length === 0) return [];
    for (const id of [delivery, signed]) insert(db, 'webhook_deliveries', { id, received_at: now });
    for (const task of affected) if (task.checked_at !== 0) updateTask(db, task, { checked_at: 0 });
    return affected.map((task) => task.id);
  });
}
