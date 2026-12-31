import { type ProjectsToLookAt, repoKey } from '@invitedhands/protocol';
import { askerOf } from '../assignment.ts';
import { HOUR, LIMITS, MINUTE } from '../limits.ts';
import { type Caller, OFFERS, type RepoRow } from '../rows.ts';
import { PLACES, randomPlace } from '../sample.ts';
import { personPlace } from './askers.ts';
import { FORGETTABLE } from './being-read.ts';
import { audit, onlyOnce, readSwitches, refuseReplay } from './caller.ts';
import { type Db, insert, repoRow, setting, update } from './db.ts';
import { howManyKeptOut } from './kept-out.ts';
import { waitForKnown } from './seats.ts';
import { endAll } from './tasks.ts';

/** What only the operator can do. */

/** Nobody gets work from there for a week, unless the operator has looked before that. */
export function stopProject(db: Db, key: string, now: number): void {
  const { owner, name } = repoRow(db, key)!;
  block(db, { owner, name }, true, now);
  db.sql.exec('UPDATE repositories SET stopped_at = ? WHERE key = ?', now, key);
  audit(db, now, null, 'repository_stopped');
}

/** The week is over. Only what other people say can stop it once more. */
export function startProject(db: Db, { key, owner, name }: RepoRow, now: number): void {
  db.sql.exec('UPDATE given_back SET settled = 1 WHERE repo = ?', key);
  block(db, { owner, name }, false, now);
  audit(db, now, null, 'repository_started');
}

export function switches(db: Db): { work: boolean; releases: boolean } {
  return readSwitches(db);
}

export function setSwitches(db: Db, caller: Caller, value: { work: boolean; releases: boolean }): void {
  db.tx((now) => {
    onlyOnce(db, caller);
    setting(db, 'switches', JSON.stringify({ work: value.work, releases: value.releases }));
    audit(db, now, null, 'switches_changed');
  });
}

export function blockRepository(
  db: Db,
  caller: Caller,
  repository: { owner: string; name: string },
  blocked: boolean,
): number {
  return db.tx((now) => {
    onlyOnce(db, caller);
    // The operator has looked, so what people reported before has done its work.
    if (!blocked)
      db.sql.exec('UPDATE given_back SET settled = 1, seen = 1 WHERE repo = ?', repoKey(repository));
    audit(db, now, null, blocked ? 'repository_blocked' : 'repository_unblocked');
    return block(db, repository, blocked, now);
  });
}

export interface ShutProject {
  key: string;
  owner: string;
  name: string;
  stopped_at: number | null;
}

/** An older state of the database came back, in which this project can be open. Says whether it was. */
export function shutAgain(db: Db, { key, owner, name, stopped_at }: ShutProject, now: number): boolean {
  const was_open = repoRow(db, key)?.blocked !== 1;
  if (was_open) {
    block(db, { owner, name }, true, now);
    audit(db, now, null, 'repository_blocked');
  }
  // One that stopped by itself begins again after its week.
  db.sql.exec('UPDATE repositories SET stopped_at = ? WHERE key = ?', stopped_at, key);
  return was_open;
}

function block(db: Db, repository: { owner: string; name: string }, blocked: boolean, now: number): number {
  const key = repoKey(repository);
  const { owner, name } = repository;
  // What was read about it before is not known any more. The other columns only matter for a new row.
  const unread = {
    accepting: 0,
    pulls: '[]',
    standing: '{"next":null,"pulls":[]}',
    checked_at: 0,
    refresh_at: 0,
    blocked: blocked ? 1 : 0,
    offers: blocked ? OFFERS.blocked : OFFERS.nothing,
    stopped_at: null,
  };
  insert(
    db,
    'repositories',
    {
      key,
      owner,
      name,
      ...unread,
      summary: null,
      issues: '[]',
      quiet_until: 0,
      failures: 0,
      place: personPlace(db, askerOf({ repo: key, asked_by: null })) + PLACES,
      spot: randomPlace(),
      since: now,
    },
    update('key', ...Object.keys(unread)),
  );
  db.list = null;
  if (!blocked) return 0;
  const ended = endAll(db, key, now);
  db.sql.exec(`DELETE FROM issues WHERE repo = ? AND ${FORGETTABLE}`, key);
  return ended;
}

/** Projects that stopped by themselves, or from which work comes back often. Reads a lot, for one person. */
export function projectsToLookAt(db: Db, caller: Caller): ProjectsToLookAt['projects'] {
  refuseReplay(db, caller);
  const since = db.clock() - LIMITS.reportsMs;
  const people = (reason: string): string =>
    `(SELECT COUNT(DISTINCT owner) FROM given_back WHERE repo = r.key AND reason = '${reason}' AND at > ?1
       AND seen = 0)`;
  return db
    .all<Record<'refused' | 'suspicious' | 'given_back', number> & RepoRow>(
      `SELECT * FROM (
       SELECT r.owner, r.name, r.stopped_at, ${people('provider_refused')} AS refused,
         ${people('suspicious_project')} AS suspicious, COALESCE(b.n, 0) AS given_back
       FROM repositories r LEFT JOIN (
         SELECT t.repo, COUNT(DISTINCT p.owner) AS n FROM participation p JOIN tasks t ON t.id = p.task_id
         WHERE p.outcome IN ('declined', 'abandoned', 'expired') AND p.ended_at > ?1 GROUP BY t.repo
       ) b ON b.repo = r.key
     ) WHERE stopped_at IS NOT NULL OR refused + suspicious > 0 OR given_back >= ?2
     ORDER BY stopped_at IS NULL, refused + suspicious DESC, given_back DESC LIMIT 100`,
      since,
      LIMITS.givenBackOften,
    )
    .map(({ owner, name, stopped_at, refused, suspicious, given_back }) => ({
      repository: { owner, name },
      stopped: stopped_at !== null,
      refused,
      suspicious,
      given_back,
      since,
    }));
}

const TIMERS = ['upkeep', 'look_around'] as const;
const ranAt = (timer: (typeof TIMERS)[number]): string => `${timer}_ran_at`;

const lastRun = (db: Db, timer: (typeof TIMERS)[number]): number | null => {
  const row = db.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', ranAt(timer));
  return row ? Number(row.value) : null;
};

/**
 * Noted at the end of a run. So one that was cut off, because it computed for too long, looks like none. Not each time,
 * because rows are what the free plan has least of.
 */
export function timerRan(db: Db, timer: (typeof TIMERS)[number]): void {
  if (db.clock() - (lastRun(db, timer) ?? 0) < LIMITS.timerNotedEveryMs) return;
  db.tx((now) => setting(db, ranAt(timer), String(now)));
}

/** Totals only. `minutes_since_…` is missing until that timer has run, and up to an hour when all is well. */
export function metrics(db: Db, caller: Caller): Record<string, number> {
  refuseReplay(db, caller);
  const count = (sql: string): number => db.one<{ n: number }>(sql)!.n;
  const stuck = waitForKnown(db, db.clock());
  const metrics: Record<string, number> = {
    devices: count('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL'),
    accounts: count('SELECT COUNT(DISTINCT owner) AS n FROM devices WHERE revoked_at IS NULL'),
    repositories: count('SELECT COUNT(*) AS n FROM repositories WHERE accepting = 1'),
    leases: count('SELECT COUNT(*) AS n FROM leases'),
    known_accounts: count(
      'SELECT COUNT(DISTINCT d.owner) AS n FROM devices d JOIN known k ON k.owner = d.owner',
    ),
    kept_out_accounts: howManyKeptOut(db, db.clock()),
    waiting_for_known: stuck.count,
    waiting_for_known_hours: stuck.since === null ? 0 : Math.floor((db.clock() - stuck.since) / HOUR),
  };
  for (const row of db.all<{ state: string; n: number }>(
    'SELECT state, COUNT(*) AS n FROM tasks GROUP BY state',
  ))
    metrics[`tasks_${row.state}`] = row.n;
  for (const timer of TIMERS) {
    const last = lastRun(db, timer);
    if (last !== null) metrics[`minutes_since_${timer}`] = Math.floor((db.clock() - last) / MINUTE);
  }
  return metrics;
}
