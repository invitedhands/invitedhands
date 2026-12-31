import { recordDay } from '@invitedhands/protocol/record';
import { DAY, LIMITS } from '../limits.ts';
import { groupRange, type LastLine, type LineRow, nextDay, type RecordDue } from '../record.ts';
import type { Caller } from '../rows.ts';
import { callerOf, spend } from './caller.ts';
import { type Db, insert, setting, update } from './db.ts';

/** The entries and the lines of the public record, see `record.ts`. */

const newest = (db: Db): LastLine | null =>
  db.one<LastLine>('SELECT number, day, digest FROM record_lines ORDER BY number DESC LIMIT 1');

/**
 * Puts something into the record and says when. Never into a day that has its line, whatever the clock says: a receipt
 * for it would look as if we had left something out. Belongs into the step that stores what has arrived.
 */
export function enter(db: Db, now: number, leaf: string): number {
  const last = newest(db);
  const at = last ? Math.max(now, Date.parse(nextDay(last.day))) : now;
  insert(db, 'record_entries', { day: recordDay(at), leaf }, 'ON CONFLICT DO NOTHING');
  return at;
}

function dueNow(db: Db, now: number): RecordDue | null {
  const last = newest(db);
  const first = `SELECT MIN(COALESCE(MIN(day), ?1), ?1) AS day FROM record_entries`;
  const day = last ? nextDay(last.day) : db.one<{ day: string }>(first, recordDay(now - DAY))!.day;
  return now >= Date.parse(day) + DAY + LIMITS.record.waitMs ? { last, day } : null;
}

/** Null while no day is over, or shortly after a look that did not end well. */
export function recordDue(db: Db): RecordDue | null {
  return db.tx((now) => {
    const again = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'record_again'`);
    if (now < Number(again?.value ?? 0)) return null;
    const due = dueNow(db, now);
    if (due) setting(db, 'record_again', String(now + LIMITS.record.againMs));
    return due;
  });
}

export const recordEntries = (db: Db, day: string): string[] =>
  db.all<{ leaf: string }>('SELECT leaf FROM record_entries WHERE day = ?', day).map(({ leaf }) => leaf);

/** The next day that is due. Nothing is stored when somebody else was faster, or something came in meanwhile. */
export function addLine(db: Db, line: LineRow, entries: number): RecordDue | null {
  return db.tx((now) => {
    const due = dueNow(db, now);
    if (due?.day !== line.day || (due.last?.number ?? 0) + 1 !== line.number) return null;
    if (recordEntries(db, line.day).length !== entries) return null;
    insert(db, 'record_lines', line);
    setting(db, 'record_again', '0');
    return dueNow(db, now);
  });
}

/** Lines of ours that only GitHub had any more. What belongs to them here is not whole, so nothing can be proven with it. */
export function takeBackLines(db: Db, lines: LineRow[]): void {
  db.tx(() => {
    for (const line of lines) {
      const last = newest(db);
      if ((last?.number ?? 0) + 1 !== line.number) return;
      insert(db, 'record_lines', line);
      db.sql.exec('DELETE FROM record_entries WHERE day = ?', line.day);
    }
    setting(db, 'record_again', '0');
  });
}

export function recordLines(db: Db, numbers: number[]): { last: LastLine | null; lines: LineRow[] } {
  const lines = db.all<LineRow>(
    'SELECT * FROM record_lines WHERE number IN (SELECT value FROM json_each(?))',
    JSON.stringify(numbers),
  );
  return { last: newest(db), lines };
}

/** The envelopes after this number, or the newest ones. */
export function recordAfter(db: Db, after: number | null): string[] {
  const from = after ?? (newest(db)?.number ?? 0) - LIMITS.record.page;
  return db
    .all<{ envelope: string }>(
      'SELECT envelope FROM record_lines WHERE number > ? ORDER BY number LIMIT ?',
      from,
      LIMITS.record.page,
    )
    .map(({ envelope }) => envelope);
}

/** All entries of the same group, and the line of the day once there is one. */
export interface FoundEntry {
  leaves: string[];
  line: LineRow | null;
}

/** Null when nothing can be proven with what is here. */
function entryIn(db: Db, day: string, leaf: string): FoundEntry | null {
  const { from, to } = groupRange(leaf);
  const leaves = db
    .all<{ leaf: string }>(
      'SELECT leaf FROM record_entries WHERE day = ? AND leaf >= ? AND leaf < ?',
      day,
      from,
      to,
    )
    .map((row) => row.leaf);
  const line = db.one<LineRow>('SELECT * FROM record_lines WHERE day = ?', day);
  return leaves.includes(leaf) && line?.groups !== null ? { leaves, line } : null;
}

/**
 * Where the entry of a receipt stands. One that is gone comes back today, once, and `late` says when that was. For that
 * the receipt has to be signed by us (`isOurs`). Null for any other.
 */
export function recordEntry(
  db: Db,
  caller: Caller,
  day: string,
  leaf: string,
  isOurs: boolean,
): (FoundEntry & { late: number | null }) | null {
  return db.tx((now) => {
    // Also for somebody who was blocked: most of all they want to know whether their objection still stands there.
    callerOf(db, caller, now, true);
    spend(db, caller);
    const inTime = entryIn(db, day, leaf);
    if (inTime) return { ...inTime, late: null };
    const before = db.one<{ at: number }>('SELECT at FROM record_late WHERE leaf = ?', leaf);
    const again = before && entryIn(db, recordDay(before.at), leaf);
    if (again) return { ...again, late: before.at };
    if (!isOurs) return null;
    const late = enter(db, now, leaf);
    insert(db, 'record_late', { leaf, at: late }, update('leaf', 'at'));
    return { leaves: [leaf], line: null, late };
  });
}

/** A finished change that was decided on this day (`at`, its beginning). It can have waited for its permission. */
export function finishedEntry(db: Db, at: number, leaf: string): FoundEntry | null {
  const days = Array.from({ length: LIMITS.taskLifetimeMs / DAY + 1 }, (_, n) => recordDay(at + n * DAY));
  const found = db.one<{ day: string }>(
    `SELECT day FROM record_entries WHERE day IN (SELECT value FROM json_each(?)) AND leaf = ?`,
    JSON.stringify(days),
    leaf,
  );
  return found && entryIn(db, found.day, leaf);
}
