import { ApiError, MAX_CLOCK_SKEW_S, say } from '@invitedhands/protocol';
import type { Row, SqlDriver } from './driver.ts';
import { DAY } from './limits.ts';
import type { StorePort } from './port.ts';

/**
 * Going back to an older state of the whole database, for the day on which it is broken. Cloudflare keeps the states of
 * 30 days, but whoever deleted their data since then would be there again, without a key and so for good. The same goes
 * for whoever was shut out. So their numbers are noted beside the database before, and all of it happens once more after.
 */

export const OLDEST_MS = 30 * DAY;

/** What Cloudflare offers for it. No other database that we use can do this. */
export interface OlderStates {
  getBookmarkForTime(time: number): Promise<string>;
  /** From the next start on. The answer leads to the moment right before that. */
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
}

/** What holds in every older state as well. */
export interface Stays {
  /** Computers about which everything was deleted. */
  left: string[];
  /** Computers that may do nothing any more. Somebody else can have their key. */
  revoked: string[];
  /** The same from before it went back the last time. The state of now may never have had them, see `leaveAgain`. */
  revoked_before: string[];
  blocked_owners: Row[];
  /** Blocked by the operator, or stopped by themselves. */
  projects: Row[];
  kept_out: Row[];
  left_in_review: Row[];
  /** Requests that were sent a moment ago, or somebody could send them once more. */
  nonces: Row[];
}
export type Part = keyof Stays;

export const NOTHING: Stays = {
  left: [],
  revoked: [],
  revoked_before: [],
  blocked_owners: [],
  projects: [],
  kept_out: [],
  left_in_review: [],
  nonces: [],
};

/** Read without the rest of the store, which may be the part that is broken. `unreadable`: nobody knows these now. */
export function whatStays(sql: SqlDriver, now: number): { stays: Stays; unreadable: Part[] } {
  const since = now - OLDEST_MS - DAY;
  const noted = (event: string): string[] =>
    ids(sql.exec('SELECT device_id FROM audit WHERE event = ? AND at > ?', event, since));
  const reads: Record<Part, () => Stays[Part]> = {
    left: () => noted('device_removed'),
    revoked: () => ids(sql.exec('SELECT device_id FROM devices WHERE revoked_at > ?', since)),
    revoked_before: () => noted('device_revoked'),
    blocked_owners: () => sql.exec('SELECT * FROM blocked_owners'),
    projects: () => sql.exec('SELECT key, owner, name, stopped_at FROM repositories WHERE blocked = 1'),
    kept_out: () => sql.exec('SELECT * FROM kept_out'),
    left_in_review: () => sql.exec('SELECT * FROM left_in_review'),
    nonces: () =>
      sql.exec('SELECT * FROM nonces WHERE created >= ?', Math.floor(now / 1000) - MAX_CLOCK_SKEW_S - 1),
  };
  const unreadable: Part[] = [];
  const stays = { ...NOTHING };
  for (const part of Object.keys(reads) as Part[])
    try {
      Object.assign(stays, { [part]: reads[part]() });
    } catch {
      unreadable.push(part);
    }
  return { stays, unreadable };
}
const ids = (rows: Row[]): string[] => rows.map(({ device_id }) => String(device_id));

/** An earlier try may have gone back already, and then only its notes know who left before that. */
export const together = (one: Stays, other: Stays): Stays => ({
  left: [...new Set([...one.left, ...other.left])],
  revoked: [...new Set([...one.revoked, ...other.revoked])],
  revoked_before: [...new Set([...one.revoked_before, ...other.revoked_before])],
  blocked_owners: [...one.blocked_owners, ...other.blocked_owners],
  projects: [...one.projects, ...other.projects],
  kept_out: [...one.kept_out, ...other.kept_out],
  left_in_review: [...one.left_in_review, ...other.left_in_review],
  nonces: [...one.nonces, ...other.nonces],
});

/** `undo`: the way back. `refused`: there is no such state, and nothing changed. */
export type Chosen = { undo: string } | { refused: string };

/** How the service does it, see `goBack`. `mark`: a random name for this one time. */
export interface Past {
  /** Another database, which is empty and stays as it is meanwhile. */
  beside: StorePort;
  /** From now on this database answers nobody else, so that nobody can leave unnoticed. */
  close(mark: string): Promise<ReturnType<typeof whatStays>>;
  /** `to`: a time, or the answer of an earlier call, which leads back to where that one began. */
  choose(mark: string, to: number | string): Promise<Chosen>;
  /** Takes effect here. It never answers, because it ends the program that would. */
  restart(): Promise<void>;
}

/** The setting that is only there when nothing went back. */
export const MARK = 'going_back';

/** On one's own computer the database is a file. */
export const noOlderStates = (): ApiError =>
  new ApiError(
    'not_found',
    say('request_not_accepted'),
    'This board has its database in a file on this computer. Stop the board, and put an older copy of the file in its place.',
  );
