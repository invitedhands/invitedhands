import { type Said, say } from '@invitedhands/protocol';
import { LIMITS, RETENTION } from '../limits.ts';
import type { DeviceRow, TaskRow } from '../rows.ts';
import { audit } from './caller.ts';
import { type Db, insert, repoRow, update } from './db.ts';
import { forgetDraws } from './draw.ts';
import { firstWholeDay, isTheirs } from './known.ts';

/**
 * Reviewers overlook something now and then. So one person with one account could hand in something harmful again and
 * again until it gets through. Whoever is caught at that gets no work for a while. It is a program that decides this, and
 * it can be wrong. So it needs several versions, two people who say so about each and did not choose to look at it, and it
 * always ends.
 */

const { versions: LEAST, one_in, withinMs, firstMs, againMs } = LIMITS.keptOut;

interface KeptOutRow {
  owner: string;
  login: string;
  since: number;
  until: number;
  times: number;
}
const rowOf = (db: Db, owner: string): KeptOutRow | null =>
  db.one<KeptOutRow>('SELECT * FROM kept_out WHERE owner = ?', owner);

const counted = (db: Db, owner: string, after: number, until: number): number =>
  db.one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM caught WHERE owner = ? AND at > ? AND at <= ?',
    ...[owner, after, until],
  )!.n;

/**
 * Why this account gets nothing in these projects, or null. In their own ones nothing changes: there they can merge
 * whatever they want anyway.
 */
export function whyKeptOut(
  db: Db,
  person: Pick<DeviceRow, 'owner' | 'login'>,
  repos: readonly string[],
  now: number,
): Said | null {
  const row = rowOf(db, person.owner);
  if (!row || row.until <= now || areTheirs(db, repos, person)) return null;
  return say('kept_out', { day: firstWholeDay(row.until) });
}

function areTheirs(db: Db, repos: readonly string[], person: Pick<DeviceRow, 'owner' | 'login'>): boolean {
  const isOwn = (key: string): boolean => {
    const repo = repoRow(db, key);
    return repo !== null && isTheirs(db, repo, person);
  };
  return repos.length > 0 && repos.every(isOwn);
}

/**
 * A version counts when everybody has looked, and whoever leaves before that takes it along. The open checks tell
 * everybody when one more review is needed, so an author can guess that somebody objects, leave and come back. So it
 * costs the same whether anybody objects or not. All other work goes on, because most who leave have other reasons.
 */
export function leftInReview(db: Db, owner: string, now: number): void {
  const row = { owner, until: now + LIMITS.leftInReviewMs };
  insert(db, 'left_in_review', row, update('owner', 'until'));
}

/** Why this account writes nothing in these projects, or null. */
export function whyNotWriting(
  db: Db,
  person: Pick<DeviceRow, 'owner' | 'login'>,
  repos: readonly string[],
  now: number,
): Said | null {
  const row = db.one<{ until: number }>('SELECT until FROM left_in_review WHERE owner = ?', person.owner);
  if (!row || row.until <= now || areTheirs(db, repos, person)) return null;
  return say('left_in_review', { day: firstWholeDay(row.until) });
}

/**
 * Two people found something dangerous in this version, see `whoFoundDanger`. What somebody writes for a project of their
 * own counts for neither side, or many harmless versions there would hide the others.
 */
function noteCaught(db: Db, { id, revision, implementer_owner: owner, type }: TaskRow, now: number): void {
  const wrote = `role = 'implementer' AND apart = 0 AND type <> 'plan'`;
  const one = `SELECT 1 FROM participation WHERE owner = ? AND task_id = ? AND revision = ? AND ${wrote}`;
  if (owner === null || type === 'plan' || !db.one(one, owner, id, revision)) return;
  insert(db, 'caught', { owner, task_id: id, revision, at: now }, 'ON CONFLICT DO NOTHING');
  const before = rowOf(db, owner);
  if (before && before.until > now) return;
  // Each version counts once.
  const after = Math.max(now - withinMs, before?.since ?? 0);
  const all = db.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM participation WHERE owner = ? AND ${wrote} AND outcome IS NULL AND ended_at > ?`,
    ...[owner, after],
  )!.n;
  const caught = counted(db, owner, after, now);
  if (caught < LEAST || caught * one_in <= all) return;
  const { login } = db.one<{ login: string }>('SELECT login FROM devices WHERE owner = ? LIMIT 1', owner)!;
  const times = (before?.times ?? 0) + 1;
  const until = now + (times === 1 ? firstMs : againMs);
  insert(
    db,
    'kept_out',
    { owner, login: login.toLowerCase(), since: now, until, times },
    update('owner', 'login', 'since', 'until', 'times'),
  );
  forgetDraws(db, owner);
  audit(db, now, null, 'account_kept_out');
}

/** All who looked later say that it never was a problem. So it was none, also for whoever was kept out because of it. */
function takeBack(db: Db, task: string, now: number): void {
  const rows = db.all<{ owner: string }>('DELETE FROM caught WHERE task_id = ? RETURNING owner', task);
  for (const owner of new Set(rows.map((row) => row.owner))) {
    const row = rowOf(db, owner);
    if (!row || row.until <= now || counted(db, owner, row.since - withinMs, row.since) >= LEAST) continue;
    if (row.times === 1) db.sql.exec('DELETE FROM kept_out WHERE owner = ?', owner);
    else db.sql.exec('UPDATE kept_out SET until = ?, times = times - 1 WHERE owner = ?', now, owner);
  }
}

/** What the reviews of this version say about danger. Asked once, when the round is over. */
export function noteDanger(db: Db, task: TaskRow, danger: 'found' | 'was_none' | null, now: number): void {
  if (danger === 'found') noteCaught(db, task, now);
  if (danger === 'was_none') takeBack(db, task.id, now);
}

export function forgetKeptOut(db: Db, now: number): void {
  db.sql.exec('DELETE FROM caught WHERE at <= ?', now - withinMs);
  db.sql.exec('DELETE FROM kept_out WHERE until <= ?', now - RETENTION.keptOutMs);
  db.sql.exec('DELETE FROM left_in_review WHERE until <= ?', now);
}

/** For whoever runs the board. */
export const howManyKeptOut = (db: Db, now: number): number =>
  db.one<{ n: number }>('SELECT COUNT(*) AS n FROM kept_out WHERE until > ?', now)!.n;
