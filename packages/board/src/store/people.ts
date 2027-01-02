import { ApiError, type Device, type ReviewRole, say } from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import { RANKS } from '../results.ts';
import { withoutPerson } from '../rounds.ts';
import {
  type AttestationRow,
  accountOf,
  type Caller,
  type DeviceRow,
  type LeaseRow,
  type ParticipationRow,
  personKey,
  type TaskRow,
  writersOf,
} from '../rows.ts';
import { audit, callerOf, countUpstream, dayOf, onlyOnce, spend } from './caller.ts';
import { type Db, insert } from './db.ts';
import { noteToCheck } from './decisions.ts';
import { forgetDraws } from './draw.ts';
import { startOver } from './going-back.ts';
import { leftInReview } from './kept-out.ts';
import { forget, isKnown, makeKnown } from './known.ts';
import { endOpenings, forgetOpenings } from './openings.ts';
import { allRounds, saidBy, saveRounds } from './rounds.ts';
import { proofOf } from './rules.ts';
import {
  endLease,
  historyOf,
  moveTask,
  PARTICIPATION_TABLES,
  releaseOf,
  taskById,
  updateTask,
  writeChecks,
} from './tasks.ts';
import { keepCertificate, purge, SOMEBODY_LEFT } from './upkeep.ts';

/** People and their computers: connecting, leaving, and being kept out. */

const OBJECTOR_LEFT =
  'Somebody who no longer takes part had something to say here. What they wrote is deleted.';

const REVOKED =
  'The operator revoked a participant after this result was checked. Treat the change as unverified.';

export function deviceKey(db: Db, deviceId: string): string | null {
  return (
    db.one<{ public_key: string }>('SELECT public_key FROM devices WHERE device_id = ?', deviceId)
      ?.public_key ?? null
  );
}

/**
 * Before GitHub is asked for the proof. A device that is enrolled already gets its answer again; under a new login it
 * has to prove that it is still the same account. `address`: null when GitHub is not asked. Every try counts for the
 * looks that everybody shares.
 */
export function startEnrolment(
  db: Db,
  deviceId: string,
  login: string,
  address: string | null,
): Device | null {
  const now = db.clock();
  const known = db.one<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', deviceId);
  if (known && known.revoked_at !== null) throw new ApiError('forbidden', say('disconnected'));
  if (known?.login.toLowerCase() === login.toLowerCase()) return toDevice(db, known);
  if (address === null) return null;
  const isFirst = db.proofsFrom.fits(address, now, LIMITS.proofs.perAddress);
  if (
    !db.proofsFrom.fits(address, now, 1) ||
    !(db.proofs.take('everybody', now) || (isFirst && db.firstProofs.take('everybody', now)))
  )
    throw new ApiError('rate_limited', say('wait_ten_minutes'));
  // One that we refused ourselves is no wrong try, so this address is still among the first ones later.
  db.proofsFrom.add(address, now, 1);
  return null;
}

/** Before GitHub is asked what this account did before. */
export function startLooking(db: Db, account: number): void {
  if (!db.proofsOf.take(String(account), db.clock()))
    throw new ApiError('rate_limited', say('wait_ten_minutes'));
}

export function enroll(
  db: Db,
  input: {
    device_id: string;
    public_key: string;
    login: string;
    /** GitHub's number for the account that was just proven, and where. Null in simulated mode. */
    account: number | null;
    proof: { gist: string; version: string } | null;
    standing: DeviceRow['standing'];
    /** GitHub shows that others merged their work long ago. */
    known: boolean;
    address: string | null;
  },
): Device {
  const device = connect(db, input);
  // Many people in one room can connect at the same time. How often one account can repeat it is counted on its own.
  if (input.address !== null) {
    db.proofsFrom.add(input.address, db.clock(), -1);
    db.proofs.add('everybody', db.clock(), -1);
  }
  return device;
}

function connect(db: Db, input: Omit<Parameters<typeof enroll>[1], 'address'>): Device {
  return db.tx((now) => {
    const { login } = input;
    const owner = personKey(login, input.account);
    const blocked = 'SELECT 1 FROM blocked_owners WHERE owner IN (?, ?)';
    if (db.one(blocked, owner, personKey(login, null)))
      throw new ApiError('forbidden', say('account_blocked'));
    if (input.known) makeKnown(db, owner, now);
    const known = db.one<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', input.device_id);
    if (known) {
      if (known.revoked_at !== null) throw new ApiError('forbidden', say('disconnected'));
      if (known.owner !== owner) throw enrolmentRefused();
      assignLogin(db, owner, login, now);
      db.sql.exec(
        'UPDATE devices SET gist = ?, gist_version = ? WHERE device_id = ?',
        input.proof?.gist ?? null,
        input.proof?.version ?? null,
        known.device_id,
      );
      audit(db, now, known.device_id, 'login_changed');
      return toDevice(db, { ...known, login });
    }
    const devices = db.all<DeviceRow>('SELECT * FROM devices WHERE owner = ? AND revoked_at IS NULL', owner);
    if (devices.length >= LIMITS.devicesPerOwner)
      throw new ApiError('conflict', say('too_many_computers', { number: LIMITS.devicesPerOwner }));
    assignLogin(db, owner, login, now);
    const row: DeviceRow = {
      device_id: input.device_id,
      public_key: input.public_key,
      owner,
      login,
      standing: input.standing,
      enrolled_at: now,
      revoked_at: null,
      gist: input.proof?.gist ?? null,
      gist_version: input.proof?.version ?? null,
      seen: dayOf(now),
    };
    insert(db, 'devices', row);
    audit(db, now, row.device_id, 'device_enrolled');
    return toDevice(db, row);
  });
}

/** `owner` has just proven that `login` is theirs, so it is nobody else's any more. */
function assignLogin(db: Db, owner: string, login: string, now: number): void {
  db.sql.exec('UPDATE devices SET login = ? WHERE owner = ? AND login <> ?', login, owner, login);
  revokeDevices(
    db,
    db.all<DeviceRow>(
      'SELECT * FROM devices WHERE login = ? COLLATE NOCASE AND owner <> ? AND revoked_at IS NULL',
      login,
      owner,
    ),
    now,
    'The GitHub login of a participant belongs to another account now, so this result can no longer be checked.',
  );
}

/** What `exportDevice` shows from tables that need no more thought: the columns, and by what a row is this person's. */
const EXPORTED = {
  leases: ['* FROM leases WHERE device_id = ?', 'device'],
  joined: ['repo, at FROM joined WHERE owner = ?', 'owner'],
  gave_way: ['repo, number, at FROM gave_way WHERE person = ?', 'owner'],
  wants_to_do: ['repo, number, since FROM spoken_for WHERE login = ?', 'login'],
  given_back: ['repo, number, at, reason FROM given_back WHERE owner = ?', 'owner'],
  openings: ['task_id, at, until, closed_at, passed_on FROM openings WHERE owner = ?', 'owner'],
  releases: ['* FROM releases WHERE owner = ?', 'owner'],
  in_the_draw: ['at, request FROM asked WHERE owner = ?', 'owner'],
  drawn: ['task_id, at FROM drawn WHERE owner = ?', 'owner'],
  found_dangerous: ['task_id, revision, at FROM caught WHERE owner = ?', 'owner'],
  no_work_for_a_while: ['since, until, times FROM kept_out WHERE owner = ?', 'owner'],
  nothing_to_write_for_a_while: ['until FROM left_in_review WHERE owner = ?', 'owner'],
  helped: ['at, place, repo FROM helped WHERE owner = ?', 'owner'],
  private_notes: ['* FROM private_notes WHERE device_id = ?', 'device'],
  // Pull requests of theirs that a project had checked without a label.
  checks_of_yours: ['repo, started_at FROM standing_checks WHERE author = ?', 'owner'],
  audit: ['at, event, task_id FROM audit WHERE device_id = ?', 'device'],
} as const;

/** Everything held about the caller, as JSON text. Stored documents are embedded without parsing them. */
export function exportDevice(db: Db, caller: Caller): string {
  return db.tx((now) => {
    const device = callerOf(db, caller, now, true);
    countUpstream(db, device.owner, now);
    const by = { device: device.device_id, owner: device.owner, login: device.login.toLowerCase() };
    const participation = historyOf(db, device.owner);
    const ids = JSON.stringify([...new Set(participation.map((row) => row.task_id))]);
    const mine = db.all<TaskRow>(
      `SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND implementer_owner = ?`,
      ids,
      device.owner,
    );
    const values = {
      device: {
        ...toDevice(db, device),
        known_since:
          db.one<{ since: number }>('SELECT since FROM known WHERE owner = ?', device.owner)?.since ?? null,
        last_asked: device.seen,
        login: device.login,
        other_computers: othersOf(db, device).length,
        proof: proofOf(device),
        // How every other table names them.
        person: device.owner,
        revoked_at: device.revoked_at,
      },
      public_key: device.public_key,
      // Reviews are blind, so this says that there is an author, never who.
      participation: participation.map((row) => ({ ...row, author: row.author === null ? null : 'hidden' })),
      // Who built the other parts of a goal, wrote another version or was left out is about them. And before everybody
      // has looked, nobody may see here that somebody objects: whoever does harm would leave before it counts.
      implemented_tasks: mine.map(
        ({
          built_by: _,
          writers: _1,
          left_out: _2,
          decide_at: _3,
          version: _4,
          extra_reviews: _5,
          seats_since: _6,
          ...task
        }) => task,
      ),
      said_for_projects: saidBy(db, device.owner).flatMap(({ task_id, rounds }) =>
        rounds.said.flatMap(({ person, words, tests, at }) =>
          person === device.owner ? [{ task_id, words, tests, at }] : [],
        ),
      ),
      ...Object.fromEntries(
        Object.entries(EXPORTED).map(([name, [rows, key]]) => [name, db.all(`SELECT ${rows}`, by[key])]),
      ),
    };
    const parts = {
      ...Object.fromEntries(Object.entries(values).map(([name, value]) => [name, JSON.stringify(value)])),
      candidates: `[${participation.flatMap((row) => candidatesOf(db, row)).join(',')}]`,
      attestations: `[${statementsBy(db, device, ids).join(',')}]`,
      certificates: `[${certificatesOf(db, device).join(',')}]`,
    };
    return `{${Object.entries(parts)
      .map(([name, text]) => `"${name}":${text}`)
      .join(',')}}`;
  });
}

/** Of a change that several people wrote, only their own versions. */
function candidatesOf(db: Db, { task_id, revision, role }: ParticipationRow): string[] {
  if (role !== 'implementer') return [];
  const rows = db.all<{ revision: number; digest: string; registered_at: number; changeset: string | null }>(
    'SELECT revision, digest, registered_at, changeset FROM candidates WHERE task_id = ? AND revision = ?',
    task_id,
    revision,
  );
  return rows.map(({ changeset, ...row }) => {
    const fields = JSON.stringify({ task_id, ...row });
    return `${fields.slice(0, -1)},"changeset":${changeset ?? 'null'}}`;
  });
}

/** What stays of a pull request that they wrote or opened when everything else about it is deleted. */
const certificatesOf = (db: Db, { owner }: DeviceRow): string[] =>
  db
    .all<{ body: string }>('SELECT body FROM evidence WHERE writer = ?1 OR opener = ?1', owner)
    .map(({ body }) => body);

const othersOf = (db: Db, { owner, device_id }: DeviceRow): DeviceRow[] =>
  db.all<DeviceRow>('SELECT * FROM devices WHERE owner = ? AND device_id <> ?', owner, device_id);

function statementsBy(db: Db, { device_id }: DeviceRow, ids: string): string[] {
  const rows = db.all<AttestationRow>(
    'SELECT * FROM attestations WHERE task_id IN (SELECT value FROM json_each(?)) AND device_id = ?',
    ids,
    device_id,
  );
  return rows.map(({ task_id, role, received_at, envelope }) => {
    const fields = JSON.stringify({ task_id, role, received_at });
    return `${fields.slice(0, -1)},"envelope":${envelope}}`;
  });
}

/**
 * Deletes the computer that asks and what is held about it. `everywhere`: all computers of this account, because somebody
 * who has lost the key of one cannot ask with it.
 */
export function removeDevice(db: Db, caller: Caller, everywhere: boolean): void {
  db.tx((now) => {
    const device = callerOf(db, caller, now, true);
    spend(db, caller);
    const leaving = [...(everywhere ? othersOf(db, device) : []), device];
    if (leaving.some((one) => endsReview(db, one))) leftInReview(db, device.owner, now);
    for (const one of leaving) remove(db, one, now);
  });
}

/** Whether others look at a change of this computer right now, not counting plans and projects of their own. */
const endsReview = (db: Db, device: DeviceRow): boolean =>
  device.revoked_at === null &&
  historyOf(db, device.owner)
    .filter(({ role, type, apart }) => role === 'implementer' && type !== 'plan' && apart === 0)
    .some(({ task_id }) => {
      const task = taskById(db, task_id);
      return task?.open === 1 && task.state === 'independent_review' && hasPart(task, device);
    });

/** They wrote the version that counts, or something in it. */
const hasPart = (task: TaskRow, { device_id }: DeviceRow): boolean =>
  task.implementer_device === device_id ||
  writersOf(task).some(({ device, part }) => device === device_id && part);

/** Audit rows stay until they are pruned; they hold only the device id, which no longer leads to anybody. */
function remove(db: Db, device: DeviceRow, now: number): void {
  withdraw(db, device, now, SOMEBODY_LEFT, true);
  for (const task of touchedTasks(db, device)) erase(db, task, device);
  forgetOpenings(db, device);
  // Two that say the same sentence about the same moment are one.
  db.sql.exec(`UPDATE OR REPLACE private_notes SET device_id = '' WHERE device_id = ?`, device.device_id);
  for (const { task_id, rounds } of saidBy(db, device.owner))
    saveRounds(db, task_id, withoutPerson(rounds, device.owner));
  if (othersOf(db, device).length === 0) forgetAccount(db, device.owner);
  db.sql.exec('DELETE FROM devices WHERE device_id = ?', device.device_id);
  audit(db, now, device.device_id, 'device_removed');
}

/** The last computer of this account leaves. */
function forgetAccount(db: Db, owner: string): void {
  forgetDraws(db, owner);
  // Rows about open work keep reviews independent; they go when that work ends. The work of a plan ends with the last
  // of its parts, or whoever wrote or read it could come back and review them.
  for (const table of PARTICIPATION_TABLES) {
    db.sql.exec(
      `DELETE FROM ${table} WHERE owner = ? AND task_id NOT IN
       (SELECT id FROM tasks INDEXED BY tasks_open WHERE open = 1 AND state <> 'submitted')
       AND NOT (type = 'plan' AND outcome IS NULL AND instr(repo, '#') = 0 AND NOT EXISTS (SELECT 1 FROM tasks INDEXED BY tasks_parts
         WHERE repo = ${table}.repo AND part_of = ${table}.issue AND built_by IS NOT NULL
           AND state = 'merged'))`,
      owner,
    );
    // Nobody else's record says any longer whose work it was.
    db.sql.exec(`DELETE FROM ${table} WHERE author = ? AND task_id NOT IN (SELECT id FROM tasks)`, owner);
    db.sql.exec(`UPDATE ${table} SET author = NULL WHERE author = ?`, owner);
  }
  forget(db, owner);
  db.sql.exec('DELETE FROM joined WHERE owner = ?', owner);
  // Of finished work whose details are gone already only this has their name in it.
  db.sql.exec(
    `UPDATE evidence SET withdrawn = ?1, body = '', writer = NULL, opener = NULL WHERE writer = ?2 OR opener = ?2`,
    SOMEBODY_LEFT,
    owner,
  );
}

function touchedTasks(db: Db, device: DeviceRow): TaskRow[] {
  const ids = new Set(historyOf(db, device.owner).map((row) => row.task_id));
  return [...ids].flatMap((id) => taskById(db, id) ?? []);
}

function erase(db: Db, task: TaskRow, device: DeviceRow): void {
  db.sql.exec('DELETE FROM attestations WHERE task_id = ? AND device_id = ?', task.id, device.device_id);
  db.sql.exec(
    `UPDATE evidence SET whole = 0, body = '', writer = NULL, opener = NULL
     WHERE candidate_digest = ? AND task_id = ? AND withdrawn IS NOT NULL`,
    task.candidate_digest,
    task.id,
  );
  // Nobody can use that permission any more, and it names everybody who took part.
  if (task.state !== 'release_authorized')
    db.sql.exec(
      `UPDATE releases SET envelope = '' WHERE repo = ? AND task_id = ? AND envelope <> ''`,
      task.repo,
      task.id,
    );
  forgetWriter(db, task, device);
  if (task.implementer_device !== device.device_id) return;
  if (task.open === 0 && task.submitted_at === null) {
    purge(db, [task]);
    return;
  }
  // The pull request itself is public on GitHub. Only its number is kept, to notice when it is closed.
  db.sql.exec('DELETE FROM candidates WHERE task_id = ?', task.id);
  // One of them says whose change it was, and nobody can go on with it any more.
  if (task.submitted_at !== null) writeChecks(db, task.id, []);
  // Whoever built a part does not review the last one, where somebody looks at all of them together.
  const isPart = task.part_of !== null;
  updateTask(db, taskById(db, task.id)!, {
    implementer_device: null,
    ...(isPart ? {} : { implementer_owner: null }),
  });
}

/**
 * Their computer goes from the list of writers. The account stays until there is a pull request, or somebody could write
 * a version, leave and come back to review it. In a part of a goal it stays for the last part.
 */
function forgetWriter(db: Db, task: TaskRow, { device_id, owner }: DeviceRow): void {
  const rounds = allRounds(db, [task]).get(task.id);
  if (rounds) saveRounds(db, task.id, withoutPerson(rounds, owner));
  const stays = (task.open === 1 && task.state !== 'submitted') || task.part_of !== null;
  const writers = writersOf(task);
  const left_out = (JSON.parse(task.left_out) as string[]).filter((one) => stays || one !== owner);
  const without = writers.flatMap((one) => {
    if (one.owner !== owner || one.device !== device_id) return [one];
    return stays ? [{ ...one, device: null }] : [];
  });
  const changes = { writers: JSON.stringify(without), left_out: JSON.stringify(left_out) };
  if (changes.writers === task.writers && changes.left_out === task.left_out) return;
  updateTask(db, task, changes);
}

/** They wrote something that somebody could still go on with, or that the maintainer could read. */
function withdrawVersions(db: Db, task: TaskRow, now: number): void {
  // Somebody else may be writing the next version from this one.
  for (const lease of db.all<LeaseRow>('SELECT * FROM leases WHERE task_id = ?', task.id))
    endLease(db, lease, 'stopped', now, null);
  startOver(db, taskById(db, task.id)!, now, { keep: false });
}

/**
 * Takes back everything a device contributed. Work that has not reached a maintainer stops or needs a new reviewer.
 * A reviewer who only `left` does not cast doubt on a pull request that is open already.
 */
function withdraw(db: Db, device: DeviceRow, now: number, reason: string, left = false): void {
  for (const lease of db.all<LeaseRow>('SELECT * FROM leases WHERE device_id = ?', device.device_id)) {
    endLease(db, lease, 'revoked', now, null);
    if (left) rememberNewcomer(db, lease);
  }
  endOpenings(db, device, now);
  // Their words go, but that does not refute them, and nobody else looks at the whole before the last part is ready.
  db.sql.exec(
    'UPDATE private_notes SET said = ? WHERE device_id = ?',
    JSON.stringify([OBJECTOR_LEFT]),
    device.device_id,
  );
  for (const found of touchedTasks(db, device)) {
    const task = left ? rememberObjections(db, found, device) : found;
    // Nothing counts on somebody who was blocked before, so they cannot end anything any more by leaving.
    if (left && device.revoked_at !== null) continue;
    const implemented = task.implementer_device === device.device_id;
    const wrote = writersOf(task).filter((one) => one.device === device.device_id);
    const part = hasPart(task, device);
    if (wrote.length > 0) dropGivenUp(db, task);
    const reviews = db.all<Pick<AttestationRow, 'task_id' | 'role' | 'assigned' | 'familiar'>>(
      `SELECT task_id, role, assigned, familiar FROM attestations
       WHERE task_id = ? AND device_id = ? AND revision = ?`,
      task.id,
      device.device_id,
      task.revision,
    );
    if (left) for (const review of reviews) rememberNewcomer(db, review);
    if (!part && reviews.length === 0) continue;
    if (left && !implemented && task.submitted_at !== null) keepCertificate(db, task);
    else
      db.sql.exec(
        `UPDATE evidence SET withdrawn = ? WHERE candidate_digest = ? AND task_id = ? AND withdrawn IS NULL`,
        reason,
        task.candidate_digest,
        task.id,
      );
    if (task.type === 'pull_request')
      db.sql.exec(
        'UPDATE reports SET rank = ?, reason = ? WHERE repo = ? AND pull = ? AND task_id = ?',
        RANKS.objections,
        reason,
        task.repo,
        task.issue,
        task.id,
      );
    if (task.open === 0 || task.state === 'submitted') continue;
    if (part) {
      // The issue stays available. Before a change went back, all of it is theirs, so nothing has to stay. And a pull
      // request with their change can be on its way, and then nobody goes on with it.
      const all = !allRounds(db, [task]).has(task.id);
      if (all || task.candidate_digest === null || releaseOf(db, task) !== null)
        moveTask(db, task, 'superseded', now);
      else withdrawVersions(db, task, now);
      // When its author deletes their data instead, nothing of this is left to read.
      writeChecks(db, task.id, [
        {
          id: 'implementer_not_blocked',
          status: 'fail',
          detail: 'the operator blocked the computer that wrote this change',
        },
      ]);
    } else if (task.state === 'qualified' && releaseOf(db, task) === null) {
      // Nobody but its author could read the evidence until now, so new evidence can take the place of the old.
      reopenSeats(db, moveTask(db, task, 'review_lost', now, null, { evidence_digest: null }), device, now);
    } else if (task.state === 'qualified' || task.state === 'release_authorized') {
      // A pull request can be on its way with evidence that does not count any more. Nobody is at fault, so the issue
      // stays available.
      moveTask(db, task, 'superseded', now);
      const detail = left
        ? 'a reviewer deleted their data after this change qualified'
        : 'the operator blocked a reviewer after this change qualified';
      writeChecks(db, task.id, [{ id: 'review_threshold', status: 'missing', detail }]);
    } else if (task.state === 'independent_review') {
      reopenSeats(db, task, device, now);
    }
  }
}

/**
 * Somebody new who leaves still was the one new person of this version, like somebody who gives a review back. Otherwise
 * the next new account could take part, and then the one after it.
 */
function rememberNewcomer(
  db: Db,
  { task_id, role, assigned, familiar }: Pick<LeaseRow, 'task_id' | 'role' | 'assigned' | 'familiar'>,
): void {
  if (familiar === 'new' && role !== 'implementer' && assigned !== 'own')
    db.sql.exec('UPDATE tasks SET newcomer_left = 1 WHERE id = ?', task_id);
}

/** Nobody knows which lines of it are theirs. */
function dropGivenUp(db: Db, task: TaskRow): void {
  const rounds = allRounds(db, [task]).get(task.id);
  if (!rounds?.given_up) return;
  db.sql.exec(
    'UPDATE candidates SET changeset = NULL, outline = NULL WHERE task_id = ? AND digest = ?',
    task.id,
    rounds.given_up.digest,
  );
  saveRounds(db, task.id, { ...rounds, given_up: null });
}

/** Their words go, and the maintainer still reads that somebody objected. */
function rememberObjections(db: Db, task: TaskRow, device: DeviceRow): TaskRow {
  const { n } = db.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM attestations
     WHERE task_id = ? AND device_id = ? AND revision = ? AND objects = 1`,
    task.id,
    device.device_id,
    task.revision,
  )!;
  return n > 0 && task.open === 1 ? updateTask(db, task, { set_aside: task.set_aside + n }) : task;
}

/**
 * Nothing is dropped: the gate ignores the approval of somebody who was revoked, but not their objection, because
 * removing a person does not refute what they said. It asks for one more review of that kind, so there has to be a
 * seat for it.
 */
function reopenSeats(db: Db, task: TaskRow, device: DeviceRow, now: number): void {
  const settled = db.all<{ role: ReviewRole; objects: number }>(
    `UPDATE attestations SET fills = 0 WHERE task_id = ? AND device_id = ? AND revision = ? AND fills = 1
     RETURNING role, objects`,
    task.id,
    device.device_id,
    task.revision,
  );
  const standing = db.one(
    'SELECT 1 FROM attestations WHERE task_id = ? AND revision = ? AND fills = 1 AND objects = 1',
    task.id,
    task.revision,
  );
  const extra = settled.filter((row) => row.objects === 1).map(({ role }) => role);
  const left_objections = [...(JSON.parse(task.left_objections) as ReviewRole[]), ...extra];
  // It can hold what this person signed. Whoever does their review again leads to a new one.
  if (settled.some(({ role }) => role !== 'final')) noteToCheck(db, task.id, null);
  updateTask(db, task, {
    evaluate: standing ? 1 : 0,
    seats_since: now,
    left_objections: JSON.stringify(left_objections),
    extra_reviews: JSON.stringify([...(JSON.parse(task.extra_reviews) as ReviewRole[]), ...extra]),
  });
}

function revokeDevices(db: Db, devices: DeviceRow[], now: number, reason = REVOKED): number {
  for (const device of devices) {
    db.sql.exec('UPDATE devices SET revoked_at = ? WHERE device_id = ?', now, device.device_id);
    withdraw(db, device, now, reason);
    audit(db, now, device.device_id, 'device_revoked');
  }
  return devices.length;
}

/**
 * Blocks the account that holds the login here, or held it last, and the one that has it at GitHub now: its number is
 * `account`. A login that nobody has is blocked by its name.
 *
 * `unread`: GitHub could not be asked for that number, and the name can belong to another account than the one that held
 * it here. So the name is blocked too, and the answer says `numberMissing`, to be sent again.
 */
export function revokeOwner(
  db: Db,
  caller: Caller,
  login: string,
  account: number | null,
  unread: boolean,
): { revoked: number; numberMissing: boolean } {
  return db.tx((now) => {
    onlyOnce(db, caller);
    const holder = db.one<{ owner: string }>(
      `SELECT owner FROM devices WHERE login = ? COLLATE NOCASE
       ORDER BY revoked_at IS NOT NULL, enrolled_at DESC LIMIT 1`,
      login,
    );
    const owners = new Set(holder ? [holder.owner] : []);
    if (unread || account !== null || !holder) owners.add(personKey(login, account));
    let revoked = 0;
    for (const owner of owners)
      revoked += shutOut(db, { owner, login: login.toLowerCase(), blocked_at: now }, now);
    return { revoked, numberMissing: unread };
  });
}

export interface Blocked {
  owner: string;
  login: string;
  blocked_at: number;
}

export function shutOut(db: Db, blocked: Blocked, now: number): number {
  const { owner } = blocked;
  insert(db, 'blocked_owners', blocked, 'ON CONFLICT DO NOTHING');
  forget(db, owner);
  db.sql.exec('DELETE FROM given_back WHERE owner = ?', owner);
  db.sql.exec('DELETE FROM joined WHERE owner = ?', owner);
  return revokeDevices(
    db,
    db.all<DeviceRow>('SELECT * FROM devices WHERE owner = ? AND revoked_at IS NULL', owner),
    now,
  );
}

/**
 * An older state of the database came back, in which these computers are still there. `left`: everything about them was
 * deleted since then. `revoked`: they may do nothing any more. The answer: how many left once more. When it is so old that
 * it never had them, the next state can be a later one that has. So it notes all of them, see `whatStays`.
 */
export function leaveAgain(db: Db, { left, revoked }: { left: string[]; revoked: string[] }): number {
  return db.tx((now) => {
    const those = (ids: string[]): DeviceRow[] =>
      db.all<DeviceRow>(
        'SELECT * FROM devices WHERE device_id IN (SELECT value FROM json_each(?))',
        JSON.stringify(ids),
      );
    const gone = those(left);
    for (const device of gone) remove(db, device, now);
    revokeDevices(
      db,
      those(revoked).filter((device) => device.revoked_at === null),
      now,
    );
    noteAll(db, left, 'device_removed', now);
    noteAll(db, revoked, 'device_revoked', now);
    return gone.length;
  });
}

function noteAll(db: Db, ids: string[], event: string, now: number): void {
  const rows = db.all<{ device_id: string }>(
    'SELECT device_id FROM audit WHERE event = ? AND device_id IN (SELECT value FROM json_each(?))',
    event,
    JSON.stringify(ids),
  );
  const noted = new Set(rows.map(({ device_id }) => device_id));
  for (const id of new Set(ids)) if (!noted.has(id)) audit(db, now, id, event);
}

/**
 * Lets a blocked account enrol again. Its old devices stay revoked: what was decided without them stays decided. Whoever
 * only gets no work for a while, because a program decided it, gets some again at once.
 */
export function unblockOwner(db: Db, caller: Caller, login: string, account: number | null): number {
  return db.tx((now) => {
    onlyOnce(db, caller);
    // The last one has no name in it, because it begins when somebody asks us to delete everything.
    const tables = { blocked_owners: 'login', kept_out: 'login', left_in_review: 'owner' };
    const rows = Object.entries(tables).flatMap(([table, name]) =>
      db.all<{ owner: string; login?: string }>(
        `DELETE FROM ${table} WHERE ${name} = ?1 OR owner IN (?2, ?3)
           OR owner IN (SELECT owner FROM devices WHERE login = ?1 COLLATE NOCASE)
         RETURNING owner${table === 'left_in_review' ? '' : ', login'}`,
        login.toLowerCase(),
        personKey(login, null),
        personKey(login, account),
      ),
    );
    // The account can have been blocked under an earlier name, and then that name is blocked on its own as well.
    for (const before of new Set(rows.flatMap((row) => (row.login ? [row.login] : []))))
      rows.push(
        ...db.all<{ owner: string }>(
          'DELETE FROM blocked_owners WHERE owner = ? RETURNING owner',
          personKey(before, null),
        ),
      );
    const freed = new Set(rows.map(({ owner }) => owner));
    for (const owner of freed) db.sql.exec('DELETE FROM caught WHERE owner = ?', owner);
    if (freed.size > 0) audit(db, now, null, 'account_unblocked');
    return freed.size;
  });
}

export function revokeDevice(db: Db, caller: Caller, deviceId: string): number {
  return db.tx((now) => {
    onlyOnce(db, caller);
    return revokeDevices(
      db,
      db.all<DeviceRow>('SELECT * FROM devices WHERE device_id = ? AND revoked_at IS NULL', deviceId),
      now,
    );
  });
}

export const enrolmentRefused = (): ApiError => new ApiError('forbidden', say('connection_refused'));

function toDevice(db: Db, row: DeviceRow): Device {
  const account = accountOf(row);
  return {
    device_id: row.device_id,
    owner: row.login.toLowerCase(),
    standing: row.standing,
    enrolled_at: row.enrolled_at,
    known: isKnown(db, row.owner),
    // Whoever works for a person signs this number.
    ...(account === null ? {} : { account }),
  };
}
