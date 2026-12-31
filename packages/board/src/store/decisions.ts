import {
  ApiError,
  type GateCheck,
  type Participant,
  type ReviewRole,
  say,
  type TaskStatus,
} from '@invitedhands/protocol';
import { freeSeats, type Seat } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import { fullHour, RANKS } from '../results.ts';
import { wentBackTo } from '../rounds.ts';
import {
  type AttestationRow,
  type Caller,
  type Decision,
  type DeviceRow,
  labelledAt,
  type Material,
  OWN_CHECK,
  type TaskRow,
  type Writer,
  writersOf,
} from '../rows.ts';
import { audit, callerOf } from './caller.ts';
import { type Db, insert, repoRow, update } from './db.ts';
import { startOver } from './going-back.ts';
import { noteDanger } from './kept-out.ts';
import { mayHaveOpened, openingOf } from './openings.ts';
import { enter } from './record.ts';
import { roundsOf, saveRounds } from './rounds.ts';
import { proofOf, requestsFor, TRIED } from './rules.ts';
import { seatsOf } from './seats.ts';
import {
  cancel,
  expireLeases,
  issueRow,
  moveTask,
  releaseOf,
  settle,
  spendIssue,
  taskById,
  updateTask,
} from './tasks.ts';

/** What the reviews together mean, and the state of a task for the people who worked on it. */

const WAITS_FOR_FINAL =
  'everything else has passed, and now somebody whom the maintainer trusts looks at it, so it can take until they have time';

const WAITS_FOR_SECURITY =
  'the maintainer chose whose AI does the security review of this project, so it can take until they have time';

const WAITS_FOR_TESTS =
  'somebody who can run the tests of this project comes first, and the reviews start after they passed';

/** Seats without a review that counts, whether somebody works on one or not. */
export function unfilled(db: Db, task: TaskRow): Seat[] {
  const filled = db.all<{ seat: number }>(
    'SELECT seat FROM attestations WHERE task_id = ? AND revision = ? AND fills = 1',
    task.id,
    task.revision,
  );
  return freeSeats(task, new Set(filled.map(({ seat }) => seat)));
}

function participantOf(db: Db, deviceId: string, owner: string): { row: DeviceRow | null; by: Participant } {
  const row = db.one<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', deviceId);
  return {
    row,
    by: {
      device_id: deviceId,
      owner: row?.login.toLowerCase() ?? owner,
      standing: row?.standing ?? 'simulated',
      // A device that no longer exists counts exactly like a revoked one.
      revoked: !row || row.revoked_at !== null,
    },
  };
}

export function readMaterial(db: Db, task: TaskRow, whole: boolean): Material {
  const document = db.one<{ envelope: string }>('SELECT envelope FROM documents WHERE task_id = ?', task.id)!;
  const repo = repoRow(db, task.repo)!;
  const candidate = db.one<
    Record<'outline' | 'changeset' | 'static_checks', string | null> & { registered_at: number }
  >(
    `SELECT registered_at, outline, ${whole ? 'changeset, static_checks' : 'NULL AS changeset, NULL AS static_checks'}
     FROM candidates WHERE task_id = ? AND digest = ? ORDER BY revision DESC`,
    task.id,
    task.candidate_digest,
  );
  const release = releaseOf(db, task);
  const implementer = task.implementer_device
    ? participantOf(db, task.implementer_device, task.implementer_owner!)
    : null;
  return {
    task,
    repository: { owner: repo.owner, name: repo.name },
    project_id: repo.project_id,
    labelled_at: labelledAt(issueRow(db, task.repo, task.issue)?.approval ?? ''),
    envelope: document.envelope,
    outline: candidate?.outline ?? null,
    changeset: candidate?.changeset ?? null,
    static_checks: candidate?.static_checks ? JSON.parse(candidate.static_checks) : null,
    implementer: implementer?.by ?? null,
    implementer_login: implementer?.row?.login ?? null,
    writers: otherWriters(db, task),
    rounds: roundsOf(db, task.id),
    open_seats: unfilled(db, task).map(({ role }) => role),
    attestations: db
      .all<AttestationRow>(
        'SELECT * FROM attestations WHERE task_id = ? AND revision = ? ORDER BY seat, received_at',
        task.id,
        task.revision,
      )
      .map((row) => {
        const { row: device, by } = participantOf(db, row.device_id, row.owner);
        return {
          envelope: row.envelope,
          lease_id: row.lease_id,
          role: row.role,
          public_key: device?.public_key ?? '',
          person: row.owner,
          by,
          proof: device && proofOf(device),
          assigned: row.assigned,
          fills: row.fills === 1,
          objects: row.objects === 1,
          withheld: row.withheld === 1,
          familiar: row.familiar,
        };
      }),
    open_since: task.open_since ?? candidate?.registered_at ?? task.created_at,
    gave_back: whole ? gaveBack(db, task) : 0,
    release,
    released_to: release && participantOf(db, release.device_id, release.owner).by.owner,
    may_have_opened: mayHaveOpened(db, task),
  };
}

/** Each account once, whatever number of versions it wrote. */
function otherWriters(db: Db, task: TaskRow): Material['writers'] {
  const found = new Map<string, Material['writers'][number]>();
  for (const { owner: person, device, part, familiar } of writersOf(task)) {
    if (device === null || person === task.implementer_owner) continue;
    const { owner } = participantOf(db, device, person).by;
    const before = found.get(owner);
    const all: Pick<Writer, 'part' | 'familiar'> = {
      part: part || before?.part === true,
      familiar: before?.familiar === 'new' ? 'new' : familiar,
    };
    found.set(owner, { owner, ...all });
  }
  return [...found.values()];
}

/** Volunteers who had a check of this version and did not finish it. That can be a warning. */
const gaveBack = (db: Db, { id, revision }: TaskRow): number =>
  db.one<{ n: number }>(
    `SELECT COUNT(DISTINCT owner) AS n FROM participation WHERE task_id = ? AND revision = ?
       AND role <> 'implementer' AND outcome NOT IN ('revoked', 'stopped') AND apart <> ?`,
    id,
    revision,
    OWN_CHECK,
  )!.n;

/** `whole`: with the lines of the change, also when nothing has to be decided. */
export function material(db: Db, taskId: string, whole = false): Material | null {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (!task) return null;
    const current = settle(db, task, now);
    const undecided = current.state === 'independent_review' && current.evaluate === 1;
    return current.open === 1 ? readMaterial(db, current, whole || undecided) : null;
  });
}

/** A final check that does not count any more, for example because the account got another name, needs its seat back. */
function reopenFinals(db: Db, task: TaskRow, count: readonly string[]): void {
  const filled = db.all<Pick<AttestationRow, 'lease_id' | 'device_id' | 'owner'>>(
    `SELECT lease_id, device_id, owner FROM attestations
     WHERE task_id = ? AND revision = ? AND role = 'final' AND fills = 1 AND objects = 0`,
    task.id,
    task.revision,
  );
  for (const { lease_id, device_id, owner } of filled)
    if (!count.includes(participantOf(db, device_id, owner).by.owner))
      db.sql.exec(
        'UPDATE attestations SET fills = 0 WHERE task_id = ? AND lease_id = ? AND fills = 1',
        task.id,
        lease_id,
      );
}

export function noteToCheck(db: Db, task: string, text: string | null): void {
  db.sql.exec('UPDATE documents SET to_check = ? WHERE task_id = ?', text, task);
}

/** False when the task moved on while GitHub was being read. The next caller starts over from current facts. */
export function applyDecision(db: Db, taskId: string, version: number, decision: Decision): boolean {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (!task || task.version !== version || task.state !== 'independent_review') return false;
    if (decision.hold) {
      const decide_at = task.decide_at ?? now + LIMITS.rounds.waitMs;
      updateTask(db, task, { evaluate: 0, checked_at: now, decide_at });
      return true;
    }
    if (decision.round || decision.event) noteDanger(db, task, decision.danger, now);
    if (decision.round) {
      goBack(db, task, decision, decision.round, now);
      return true;
    }
    if (!decision.event) {
      if (decision.missing.includes('final')) reopenFinals(db, task, decision.looked_last);
      const open = unfilled(db, task).map(({ role }) => role);
      // With two final checks there can be one seat for them already.
      const more = decision.missing.filter((role) => {
        const at = open.indexOf(role);
        if (at >= 0) open.splice(at, 1);
        return at < 0;
      });
      const extra = [...(JSON.parse(task.extra_reviews) as ReviewRole[]), ...more];
      const opens = task.tests_first === 1 && !decision.missing.includes('test_run');
      updateTask(db, task, {
        evaluate: 0,
        checked_at: now,
        decide_at: null,
        ...(more.length > 0 ? { extra_reviews: JSON.stringify(extra) } : {}),
        ...(opens ? { tests_first: 0 } : {}),
        ...(more.length > 0 || opens ? { seats_since: now } : {}),
      });
      if (decision.to_check !== null) noteToCheck(db, task.id, decision.to_check);
      return true;
    }
    const { evidence } = decision;
    const next = moveTask(db, task, decision.event, now, null, {
      evaluate: 0,
      checked_at: now,
      simulated: decision.simulated ? 1 : 0,
      evidence_digest: evidence?.digest ?? null,
      decide_at: null,
    });
    if (evidence)
      insert(
        db,
        'evidence',
        {
          candidate_digest: task.candidate_digest,
          task_id: task.id,
          repo: task.repo,
          decided_at: now,
          open: evidence.open ? 1 : 0,
          whole: 1,
          withdrawn: null,
          body: evidence.body,
        },
        update('candidate_digest, task_id', 'repo', 'decided_at', 'open', 'whole', 'withdrawn', 'body'),
      );
    if (evidence?.leaf) enter(db, now, evidence.leaf);
    if (next.state === 'checked') finishReport(db, task, decision, now);
    db.sql.exec(
      'UPDATE documents SET checks = ?, feedback = ?, confirmations = ? WHERE task_id = ?',
      JSON.stringify(decision.checks),
      decision.feedback,
      JSON.stringify(decision.confirmations),
      task.id,
    );
    if (next.state === 'rejected' || next.state === 'checked')
      spendIssue(db, next, next.state === 'rejected' ? TRIED : null);
    return true;
  });
}

/** The round is over. What was said goes along to the next version, whoever writes it. */
function goBack(
  db: Db,
  task: TaskRow,
  { checks, feedback, simulated }: Decision,
  { rounds, next, left_out }: NonNullable<Decision['round']>,
  now: number,
): void {
  const out = new Set([...(JSON.parse(task.left_out) as string[]), ...left_out]);
  const back = moveTask(db, task, 'gate_changes_requested', now, null, {
    evaluate: 0,
    checked_at: now,
    simulated: simulated ? 1 : 0,
    evidence_digest: null,
    decide_at: null,
    stepped_at: now,
    asked_at: next === 'ask_project' ? now : null,
    writers: JSON.stringify(wentBackTo(writersOf(task), now)),
    left_out: JSON.stringify([...out]),
  });
  saveRounds(db, task.id, rounds);
  db.sql.exec(
    'UPDATE documents SET checks = ?, feedback = ? WHERE task_id = ?',
    JSON.stringify(checks),
    feedback,
    task.id,
  );
  if (next === 'start_over') startOver(db, back, now, { keep: true, why: rounds.why });
}

/** The newest report about a commit or for an issue replaces an older one: the maintainer asked for it. */
function finishReport(
  db: Db,
  task: TaskRow,
  { evidence, reason, notes, tests_run }: Decision,
  now: number,
): void {
  // The evidence contains the change, and nothing works with it any more.
  db.sql.exec('DELETE FROM candidates WHERE task_id = ?', task.id);
  if (!evidence) return;
  if (task.type === 'plan') {
    db.sql.exec(
      // With a second plan, parts of the first may be finished already, and the whole contains them.
      `UPDATE issues SET plan_task = task_id, plan_outdated = 0, plan_checked_at = 0,
         plan_since = COALESCE(plan_since, envelope ->> '$.baseline.commit'),
         plan_digest = envelope ->> '$.issue.content_digest'
       FROM documents WHERE task_id = ? AND repo = ? AND number = ?`,
      task.id,
      task.repo,
      task.issue,
    );
    return;
  }
  db.sql.exec(
    `INSERT OR REPLACE INTO reports
       (repo, pull, head_commit, task_id, candidate_digest, listed, rank, decided_at, title, reason, notes, tests_run,
        base_branch)
     SELECT ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, envelope ->> '$.baseline.branch' FROM documents WHERE task_id = ?`,
    task.repo,
    task.issue,
    task.head_commit,
    task.id,
    task.candidate_digest,
    reason === null ? RANKS.no_objection : RANKS.objections,
    fullHour(now),
    task.title,
    reason,
    JSON.stringify(notes),
    tests_run === null ? null : Number(tests_run),
    task.id,
  );
}

/** Consent is gone, the text or the code changed, or somebody else was faster. */
export function cancelTask(db: Db, taskId: string, version: number, checks: GateCheck[]): boolean {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (!task || task.version !== version || task.open === 0 || task.state === 'submitted') return false;
    cancel(db, task, checks, now);
    return true;
  });
}

export function markChecked(
  db: Db,
  taskId: string,
  version: number,
  confirmations: string[] | null = null,
): void {
  db.tx((now) => {
    const task = taskById(db, taskId);
    if (!task || task.version !== version || task.open !== 1) return;
    updateTask(db, task, { checked_at: now });
    if (confirmations) ask(db, task, confirmations);
  });
}

/** The project asks for other sentences than the person was shown. The next status has the right ones. */
export function askToConfirm(db: Db, taskId: string, confirmations: string[]): void {
  db.tx(() => {
    const task = taskById(db, taskId);
    if (task?.state === 'qualified') ask(db, task, confirmations);
  });
}

function ask(db: Db, task: TaskRow, confirmations: string[]): void {
  const text = JSON.stringify(confirmations);
  db.sql.exec(
    'UPDATE documents SET confirmations = ? WHERE task_id = ? AND confirmations <> ?',
    text,
    task.id,
    text,
  );
}

/** Approvals that an update made unreadable. They count for nothing, so somebody else has to do them again. */
export function repeatReviews(db: Db, taskId: string, version: number, leases: string[]): void {
  db.tx((now) => {
    const task = taskById(db, taskId);
    if (!task || task.version !== version || task.state !== 'independent_review') return;
    db.sql.exec(
      `UPDATE attestations SET fills = 0
       WHERE task_id = ? AND lease_id IN (SELECT value FROM json_each(?)) AND fills = 1`,
      task.id,
      JSON.stringify(leases),
    );
    updateTask(db, task, { evaluate: 0, checked_at: now, seats_since: now });
    audit(db, now, null, 'reviews_unreadable', task.id);
  });
}

export function statusOf(db: Db, task: TaskRow, viewer: string): TaskStatus {
  const own = task.implementer_owner === viewer;
  const document = db.one<{ checks: string; confirmations: string }>(
    'SELECT checks, confirmations FROM documents WHERE task_id = ?',
    task.id,
  );
  const repo = repoRow(db, task.repo);
  const [owner, name] = task.repo.split('/') as [string, string];
  const undecided = ['eligible', 'implementing', 'validation_pending', 'independent_review'];
  // Says nothing about how the other reviews went, only why it takes longer.
  const { free = [], secured = false, last } = seatsOf(db, [task], db.clock()).get(task.id) ?? {};
  const waits: GateCheck[] = [];
  if (task.state === 'independent_review' && task.tests_first === 1)
    waits.push({ id: 'independent_test_run', status: 'missing', detail: WAITS_FOR_TESTS });
  if (secured && free.some(({ role }) => role === 'security'))
    waits.push({ id: 'security_review', status: 'missing', detail: WAITS_FOR_SECURITY });
  if (last) waits.push({ id: 'final_check', status: 'missing', detail: WAITS_FOR_FINAL });
  return {
    task_id: task.id,
    repository: { owner: repo?.owner ?? owner, name: repo?.name ?? name },
    issue: task.issue,
    type: task.type,
    state: task.state,
    candidate_digest: task.candidate_digest,
    pull_request: task.pull_request,
    checks: own && document && !undecided.includes(task.state) ? JSON.parse(document.checks) : waits,
    simulated: task.simulated === 1,
    confirmations: own && document && task.state === 'qualified' ? JSON.parse(document.confirmations) : [],
  };
}

/** `check` tells the service that GitHub may know something newer about this task. */
export function taskStatus(db: Db, caller: Caller, taskId: string): { status: TaskStatus; check: boolean } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    expireLeases(db, [{ id: taskId }], now);
    const found = taskById(db, taskId);
    const involved =
      found &&
      (found.implementer_owner === device.owner ||
        db.one('SELECT 1 FROM participation WHERE owner = ? AND task_id = ?', device.owner, taskId) ||
        openingOf(db, taskId, device.owner) ||
        // They opened it for somebody else, and want to know what became of it.
        releaseOf(db, found)?.owner === device.owner);
    if (!found || !involved) throw new ApiError('not_found', say('no_such_task'));
    const task = settle(db, found, now);
    const read = task.state === 'submitted' ? statesAt(db, task) : task.checked_at;
    const old = now - read > LIMITS.recheckOnReadMs;
    // Nobody here waits for the check of an existing pull request, so whoever took part may finish it.
    const check =
      (task.implementer_owner === device.owner || task.type === 'pull_request') &&
      (task.evaluate === 1 || (old && ['submitted', 'qualified'].includes(task.state))) &&
      db.upstream.take(device.owner, now, requestsFor(task));
    return { status: statusOf(db, task, device.owner), check };
  });
}

function statesAt(db: Db, { repo, checked_at }: TaskRow): number {
  if (checked_at === 0) return 0;
  const row = repoRow(db, repo);
  return Math.max(checked_at, row?.states_at ?? 0);
}
