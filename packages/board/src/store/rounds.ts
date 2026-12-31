import { type Finding, say } from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import { NO_ROUNDS, openPoints, type Point, type Rounds, wentBack } from '../rounds.ts';
import type { StoredRefusal, TaskRow } from '../rows.ts';
import { type Db, insert, update } from './db.ts';

/** What stays of a change from one version to the next, see `rounds.ts`. */

/** A change that never went back has no row, because most never do. */
export function roundsOf(db: Db, task: string): Rounds {
  const row = db.one<{ body: string }>('SELECT body FROM rounds WHERE task_id = ?', task);
  return row ? (JSON.parse(row.body) as Rounds) : NO_ROUNDS;
}

/** Of all these tasks that went back at least once. */
export const allRounds = (db: Db, tasks: readonly TaskRow[]): Map<string, Rounds> =>
  new Map(
    db
      .all<{ task_id: string; body: string }>(
        'SELECT task_id, body FROM rounds WHERE task_id IN (SELECT value FROM json_each(?))',
        JSON.stringify(tasks.map(({ id }) => id)),
      )
      .map(({ task_id, body }) => [task_id, JSON.parse(body) as Rounds]),
  );

/** What this person said in the name of a project, about changes that they may never have worked on. */
export const saidBy = (db: Db, owner: string): { task_id: string; rounds: Rounds }[] =>
  db
    .all<{ task_id: string; body: string }>(
      'SELECT task_id, body FROM rounds WHERE instr(body, ?) > 0',
      `"person":${JSON.stringify(owner)}`,
    )
    .map(({ task_id, body }) => ({ task_id, rounds: JSON.parse(body) as Rounds }));

export const saveRounds = (db: Db, task: string, rounds: Rounds): void =>
  insert(db, 'rounds', { task_id: task, body: JSON.stringify(rounds) }, update('task_id', 'body'));

export const feedbackOf = (db: Db, task: string): Finding[] =>
  JSON.parse(
    db.one<{ feedback: string }>('SELECT feedback FROM documents WHERE task_id = ?', task)!.feedback,
  );

export const writeFeedback = (db: Db, task: string, feedback: Finding[]): void => {
  db.sql.exec('UPDATE documents SET feedback = ? WHERE task_id = ?', JSON.stringify(feedback), task);
};

/** One version of a change, as long as its code is there. */
export const versionOf = (db: Db, task: string, digest: string | null) =>
  db.one<{ digest: string; changeset: string }>(
    `SELECT digest, changeset FROM candidates
     WHERE task_id = ? AND digest = ? AND changeset IS NOT NULL ORDER BY revision DESC`,
    task,
    digest,
  );

/** What the correctness and the security review of a later version read about the last one, and have to answer. */
export function lastRound(
  db: Db,
  task: string,
  role: string,
): { rounds: Rounds; points: Point[]; changeset: string } | null {
  if (role !== 'correctness' && role !== 'security') return null;
  const rounds = roundsOf(db, task);
  const last = rounds.review > 1 ? versionOf(db, task, rounds.previous) : null;
  return last && { rounds, points: openPoints(rounds), changeset: last.changeset };
}

export const PUT_ASIDE = JSON.stringify({ reason: say('put_aside'), again_at: null } satisfies StoredRefusal);
export const DROPPED = JSON.stringify({ reason: say('dropped'), again_at: null } satisfies StoredRefusal);

/** Nobody of the project answered. What went wrong stays on their list for as long as the label does. */
export function notePutAside(db: Db, task: TaskRow): void {
  const place = [task.repo, task.issue, task.epoch];
  const where = 'WHERE repo = ? AND number = ? AND epoch = ?';
  const { title = null } =
    db.one<{ title: string | null }>(`SELECT title FROM issues ${where}`, ...place) ?? {};
  const entry = wentBack(roundsOf(db, task.id), {
    ...{ issue: task.issue, title, state: 'put_aside', since: task.stepped_at },
    put_aside_at: null,
  });
  db.sql.exec(`UPDATE issues SET put_aside = ? ${where}`, JSON.stringify(entry), ...place);
}

/** When the project has had enough time for a word. Null when nobody asks it. */
export const endsWithoutAnswer = ({ asked_at, stepped_at }: TaskRow): number | null =>
  asked_at === null ? null : stepped_at + LIMITS.taskLifetimeMs;
