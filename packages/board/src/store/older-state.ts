import { ApiError, MAX_CLOCK_SKEW_S, say } from '@invitedhands/protocol';
import type { SqlValue } from '../driver.ts';
import { MINUTE } from '../limits.ts';
import { MARK, type Stays } from '../older-state.ts';
import type { Caller } from '../rows.ts';
import { audit, onlyOnce } from './caller.ts';
import { type Db, setting } from './db.ts';
import { type ShutProject, shutAgain } from './operator.ts';
import { type Blocked, shutOut } from './people.ts';

/** What the older state needs right after it came back, and the notes that are kept beside it until then. */

export interface Notes {
  /** Null when everything in them was done. */
  stays: Stays | null;
  /** The way back to where the last one began, for as long as Cloudflare keeps it. */
  undo: string | null;
}
const NOTES = 'older_state';
/** When somebody began to go back and has not ended. */
const BUSY = 'older_state_busy';
/** After this, one that never ended was cut off, and the same request may finish it. */
const GIVEN_UP_MS = 2 * MINUTE;

/**
 * In the database beside. The request of the operator counts once there, because the other one forgets it. Only one at a
 * time goes back: two would overwrite the notes of each other and start the database again in the middle.
 */
export function openNotes(db: Db, caller: Caller): Notes {
  return db.tx((now) => {
    // Nothing else cleans up in this database.
    db.sql.exec('DELETE FROM nonces WHERE created < ?', Math.floor(now / 1000) - MAX_CLOCK_SKEW_S - 1);
    onlyOnce(db, caller);
    const busy = db.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', BUSY);
    if (busy && now - Number(busy.value) < GIVEN_UP_MS)
      throw new ApiError(
        'conflict',
        say('request_not_accepted'),
        'It is going back right now. Wait a few minutes, and look at the metrics.',
      );
    setting(db, BUSY, String(now));
    const row = db.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', NOTES);
    return row ? (JSON.parse(row.value) as Notes) : { stays: null, undo: null };
  });
}

/** `done`: nothing more happens now, so the next one may go back. */
export function keepNotes(db: Db, notes: Notes, done = false): void {
  db.tx(() => {
    setting(db, NOTES, JSON.stringify(notes));
    if (done) db.sql.exec('DELETE FROM settings WHERE key = ?', BUSY);
  });
}

/** Whether it stopped halfway, so that somebody has to type the same once more. */
export function areNotesOpen(db: Db): boolean {
  const row = db.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', NOTES);
  return row !== null && (JSON.parse(row.value) as Notes).stays !== null;
}

/**
 * Before anything else happens in the older state. Nobody gets work there until the operator has looked. The answer:
 * how many accounts and projects are shut out once more.
 */
export function holdOlderState(
  db: Db,
  mark: string,
  {
    blocked_owners,
    projects,
    kept_out,
    left_in_review,
    nonces,
  }: Pick<Stays, 'blocked_owners' | 'projects' | 'kept_out' | 'left_in_review' | 'nonces'>,
): { accounts: number; projects: number } {
  return db.tx((now) => {
    if (db.one('SELECT 1 FROM settings WHERE key = ? AND value = ?', MARK, mark))
      throw new ApiError('conflict', say('service_failed'), 'The database did not go back. Nothing changed.');
    setting(db, 'switches', JSON.stringify({ work: false, releases: false }));
    const there = new Set(db.all<Blocked>('SELECT owner FROM blocked_owners').map(({ owner }) => owner));
    const missing = (blocked_owners as unknown as Blocked[]).filter(({ owner }) => !there.has(owner));
    for (const one of missing) shutOut(db, one, now);
    const again = (projects as unknown as ShutProject[]).filter((one) => shutAgain(db, one, now));
    for (const [table, rows] of Object.entries({ kept_out, left_in_review, nonces }))
      for (const row of rows) replace(db, table, row as Record<string, SqlValue>);
    audit(db, now, null, 'went_back');
    return { accounts: missing.length, projects: again.length };
  });
}

function replace(db: Db, table: string, row: Record<string, SqlValue>): void {
  const marks = Object.keys(row).map(() => '?');
  db.sql.exec(
    `INSERT OR REPLACE INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${marks.join(', ')})`,
    ...Object.values(row),
  );
}
