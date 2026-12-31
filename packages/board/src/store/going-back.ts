import { type ClaimRequest, type Finding, isSerious, type Said, say } from '@invitedhands/protocol';
import { askerOf, drawnFrom } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import { isPlaceholder } from '../merged.ts';
import { afterStart, waitsToWrite, wentBackTo } from '../rounds.ts';
import {
  type ClaimPlan,
  type DeviceRow,
  type ParticipationRow,
  summaryOf,
  type TaskRow,
  writersOf,
} from '../rows.ts';
import { waitingVersions } from '../sample.ts';
import { countUpstream } from './caller.ts';
import { type Db, repoRow } from './db.ts';
import { isTheirs } from './known.ts';
import { isNamed } from './named.ts';
import { isOfProject, whoAsks } from './own-checks.ts';
import { feedbackOf, roundsOf, saveRounds, writeFeedback } from './rounds.ts';
import { idsOf, isForOthers, isOver, type Search, TAKEN } from './rules.ts';
import { issueRow, moveTask } from './tasks.ts';

/** A change that went back: who may write the next version, and beginning again from the project's own code. */

/**
 * The next version begins from the project's own code. `keep`: the old one did no harm and nobody who wrote it is gone,
 * so the maintainer can still read it. `why`: what the next writer reads about it. `feedback`: the list for them, when
 * the one that is there does not do.
 */
export function startOver(
  db: Db,
  task: TaskRow,
  now: number,
  { keep, why = [], feedback }: { keep: boolean; why?: string[]; feedback?: Finding[] },
  actor: string | null = null,
): TaskRow {
  const before = roundsOf(db, task.id);
  const old = keep ? task.candidate_digest : null;
  saveRounds(db, task.id, afterStart(before, old, why));
  // Small remarks are about lines that the next writer never sees.
  writeFeedback(
    db,
    task.id,
    feedback ?? feedbackOf(db, task.id).filter((one) => isSerious(one) || isPlaceholder(one)),
  );
  // Whoever hands in the same once more hears that it was here before, so its digest stays.
  if (!keep) db.sql.exec('UPDATE candidates SET changeset = NULL, outline = NULL WHERE task_id = ?', task.id);
  const evidence = 'candidate_digest = ? AND task_id = ? AND withdrawn IS';
  db.sql.exec(`DELETE FROM evidence WHERE ${evidence} NULL`, task.candidate_digest, task.id);
  // Whoever has its code still learns why it counts for nothing.
  db.sql.exec(
    `UPDATE evidence SET whole = 0, body = '' WHERE ${evidence} NOT NULL`,
    task.candidate_digest,
    task.id,
  );
  return moveTask(db, task, 'started_over', now, actor, {
    implementer_device: null,
    implementer_owner: null,
    candidate_digest: null,
    evidence_digest: null,
    evaluate: 0,
    decide_at: null,
    asked_at: null,
    stepped_at: now,
    writers: JSON.stringify(wentBackTo(writersOf(task), now).map((one) => ({ ...one, part: false }))),
  });
}

/** Somebody who asks for work, and what is known about them. */
export interface Writes {
  person: DeviceRow;
  keys: readonly string[];
  history: readonly ParticipationRow[];
  known: boolean;
  /** Somebody new whose last change still waits for its reviews. */
  busy: boolean;
  plans: boolean;
  now: number;
}

/** They had a version of this change lately and did not hand it in. */
const gaveBack = ({ history, now }: Writes, { id }: TaskRow): boolean =>
  history.some(
    ({ task_id, role, outcome, ended_at }) =>
      task_id === id &&
      role === 'implementer' &&
      (outcome === 'abandoned' || outcome === 'expired') &&
      ended_at! > now - LIMITS.rounds.againMs,
  );

/**
 * Why this person does not write the next version, or null. The same rules as for new work, and it can be anybody: the
 * last author, a reviewer or a stranger. `by_project`: it waits for the project, and one of its own people writes it.
 */
export function whyNotWrite(db: Db, task: TaskRow, who: Writes, by_project = false): Said | null {
  const { person, keys, now } = who;
  if (task.state !== 'changes_requested') return TAKEN;
  if (task.asked_at !== null && !by_project) return say('issue_asks_project');
  const named = keys.includes(task.repo);
  if (task.invited !== null && !(named && isNamed(db, task.repo, JSON.parse(task.invited), person)))
    return say('not_on_their_list');
  if (task.by_licence === 1 && !named) return say('nothing_waiting');
  if (task.type === 'plan' && !who.plans) return say('wants_a_plan');
  if (!by_project && waitsToWrite(writersOf(task), person.owner, LIMITS.rounds, now))
    return say('write_again_later');
  if (!by_project && gaveBack(who, task)) return say('issue_tried_before');
  if (who.known || isTheirs({ key: task.repo, asked_by: task.asked_by }, person.login)) return null;
  if (who.busy) return say('waits_for_its_reviews');
  const issue = issueRow(db, task.repo, task.issue);
  return issue && isForOthers(issue, now) ? TAKEN : null;
}

/**
 * Whether anybody may write the next version now: the change went back, begins again from the project's own code, or the
 * project has just answered.
 */
export const waitsForVersion = (task: TaskRow, now: number): boolean =>
  task.state === 'changes_requested' && task.asked_at === null && !isOver(task, now);

/** Open versions of these projects, or some of any project. */
function waiting(db: Db, keys: readonly string[], now: number): TaskRow[] {
  const tasks =
    keys.length === 0
      ? waitingVersions(db.sql)
      : db.all<TaskRow>(
          `SELECT * FROM tasks INDEXED BY tasks_open WHERE repo IN (SELECT value FROM json_each(?))
             AND open = 1 AND state = 'changes_requested' AND asked_at IS NULL`,
          idsOf([...keys]),
        );
  return tasks.filter((task) => waitsForVersion(task, now));
}

/**
 * A change that waits for its next version, drawn like every other work. `absent`: there is one, and it needs a person
 * at the computer. `except`: tasks that this claim has looked at already.
 */
export function planVersion(
  db: Db,
  who: Writes,
  { alone }: Pick<ClaimRequest, 'alone'>,
  { enough }: Pick<Search, 'enough'>,
  except: ReadonlySet<string>,
): { plan: ClaimPlan | null; absent: boolean } {
  const possible = waiting(db, who.keys, who.now).filter(
    (task) => !except.has(task.id) && !enough.has(askerOf(task)) && whyNotWrite(db, task, who) === null,
  );
  const needsPerson = (task: TaskRow): boolean => {
    const row = repoRow(db, task.repo);
    return task.type !== 'plan' && row !== null && summaryOf(row)?.needs_person === true;
  };
  const options = alone ? possible.filter((task) => !needsPerson(task)) : possible;
  const absent = options.length < possible.length;
  if (options.length === 0) return { plan: null, absent };
  const task = drawnFrom(options, (one) => one);
  countUpstream(db, who.person.owner, who.now);
  return { plan: { kind: 'version', task_id: task.id, by_project: false, asks: null }, absent };
}

/** The next version of the change for one issue, for somebody who named it. */
export function planNamedVersion(db: Db, who: Writes, task: TaskRow): ClaimPlan | { why: Said } {
  const by_project = task.asked_at !== null && isOfProject(db, task, who.person);
  const why = whyNotWrite(db, task, who, by_project);
  if (why) return { why };
  countUpstream(db, who.person.owner, who.now);
  return {
    ...{ kind: 'version', task_id: task.id, by_project },
    asks: by_project ? whoAsks(db, task, who.person, who.now) : null,
  };
}
