import { ApiError, say } from '@invitedhands/protocol';
import { DAY, GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import type { Caller, DeviceRow } from '../rows.ts';
import { type Db, insert, type Switches } from './db.ts';

/** Who sends a request, whether it may, and what it costs. */

export function audit(
  db: Db,
  now: number,
  device: string | null,
  event: string,
  task: string | null = null,
): void {
  db.sql.exec(
    `INSERT INTO audit (device_id, at, n, event, task_id)
     VALUES (?1, ?2, (SELECT COALESCE(MAX(n), -1) + 1 FROM audit WHERE device_id = ?1 AND at = ?2), ?3, ?4)`,
    device ?? '',
    now,
    event,
    task,
  );
}

export function readSwitches(db: Db): Switches {
  const row = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'switches'`);
  return row ? JSON.parse(row.value) : db.at_first;
}

export function requireWork(db: Db): void {
  if (!readSwitches(db).work) throw new ApiError('paused', say('work_paused'));
}

export function callerOf(db: Db, caller: Caller, now: number, allowRevoked = false): DeviceRow {
  const device = db.one<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', caller.device_id);
  if (!device) throw new ApiError('unauthenticated', say('not_connected'));
  if (!db.requests.take(device.owner, now)) throw new ApiError('rate_limited', say('wait_one_minute'));
  if (device.revoked_at !== null && !allowRevoked) throw new ApiError('forbidden', say('disconnected'));
  refuseReplay(db, caller);
  // Only the day, and seldom, because nobody has to know when somebody's computer was on.
  if (now - device.seen > LIMITS.seenEveryMs)
    db.sql.exec('UPDATE devices SET seen = ? WHERE device_id = ?', dayOf(now), device.device_id);
  return device;
}

/** When the day began, in UTC. */
export const dayOf = (now: number): number => now - (now % DAY);

export function refuseReplay(db: Db, caller: Caller): void {
  const used = db.one<{ request: string | null }>(
    'SELECT request FROM nonces WHERE created = ? AND nonce = ?',
    caller.created,
    caller.nonce,
  );
  // The further steps of the request that used it go on.
  if (used && (used.request === null || used.request !== caller.request))
    throw new ApiError('unauthenticated', say('sent_twice'));
}

/** Part of the same transaction as the change it protects. Requests that a second time change nothing store none. */
export function spend(db: Db, caller: Caller): void {
  // `refuseReplay` ran before, so a row that is there already was written by an earlier step of this request.
  insert(db, 'nonces', { created: caller.created, nonce: caller.nonce }, 'ON CONFLICT DO NOTHING');
}

/** For a change that is made on the way, before the request is over: it counts as sent, and can still go on. */
export function spendForClaim(db: Db, caller: Caller): void {
  refuseReplay(db, caller);
  const row = { created: caller.created, nonce: caller.nonce, request: caller.request ?? null };
  insert(db, 'nonces', row, 'ON CONFLICT DO NOTHING');
}

/**
 * One transaction. When it is a step of a claim and writes something, the claim counts as sent with it. `caller` is left
 * out where no claim is behind it.
 */
export function claimTx<T>(db: Db, caller: Caller | undefined, body: (now: number) => T): T {
  return db.tx((now) => {
    if (!caller) return body(now);
    const before = db.written();
    const result = body(now);
    if (db.written() !== before) spendForClaim(db, caller);
    return result;
  });
}

export function countUpstream(
  db: Db,
  owner: string,
  now: number,
  requests: number = GITHUB_REQUESTS.issue,
): void {
  if (!db.upstream.take(owner, now, requests)) throw new ApiError('rate_limited', say('wait_ten_minutes'));
}

export function ownerOf(db: Db, deviceId: string): string | null {
  return db.one<{ owner: string }>('SELECT owner FROM devices WHERE device_id = ?', deviceId)?.owner ?? null;
}

/** For what the operator changes. Who they are was checked before. */
export function onlyOnce(db: Db, caller: Caller): void {
  refuseReplay(db, caller);
  spend(db, caller);
}
