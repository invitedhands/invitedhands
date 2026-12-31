import { type AnswerRequest, ApiError, type RepoRef, say, type Unfinished } from '@invitedhands/protocol';
import { afterAnswer, wholePoints } from '../rounds.ts';
import type { Asker, Caller, LeaseRow, TaskRow } from '../rows.ts';
import { audit, callerOf, requireWork, spend } from './caller.ts';
import type { Db } from './db.ts';
import { startOver } from './going-back.ts';
import { whoAsks } from './own-checks.ts';
import { allRounds, DROPPED, saveRounds, versionOf } from './rounds.ts';
import { endLease, moveTask, openTaskOf, settle, spendIssue, taskById, updateTask } from './tasks.ts';

/** What somebody of a project says about a change that went back, and what only they can read about it. */

const goesOn = ({ state }: TaskRow): boolean =>
  ['changes_requested', 'implementing', 'independent_review'].includes(state);

function changeThere(db: Db, repo: string, issue: number, now: number) {
  const found = openTaskOf(db, repo, issue);
  const task = found && settle(db, found, now);
  const rounds =
    task && task.type !== 'plan' && goesOn(task) ? allRounds(db, [task]).get(task.id) : undefined;
  if (!task || !rounds) throw new ApiError('conflict', say('answer_not_needed'));
  return { task, rounds };
}

/** Whom GitHub has to show as somebody with a say before `answerChange`. Null for whoever is trusted. */
export function whoAnswers(
  db: Db,
  caller: Caller,
  repo: string,
  { issue, version }: Pick<AnswerRequest, 'issue' | 'version'>,
): (Asker & { repository: RepoRef }) | null {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    requireWork(db);
    const { task, rounds } = changeThere(db, repo, issue, now);
    if (rounds.versions !== version) throw new ApiError('conflict', say('answer_too_old'));
    return whoAsks(db, task, device, now);
  });
}

/** `trusted`: nobody asked GitHub, because the policy names this person. That has to be so still. */
export function answerChange(
  db: Db,
  caller: Caller,
  repo: string,
  { issue, version, answer, words }: AnswerRequest,
  trusted: boolean,
): void {
  db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, rounds } = changeThere(db, repo, issue, now);
    if (rounds.versions !== version) throw new ApiError('conflict', say('answer_too_old'));
    if (trusted && whoAsks(db, task, device, now) !== null)
      throw new ApiError('forbidden', say('answer_not_yours'));
    spend(db, caller);
    audit(db, now, device.device_id, `change_${answer}`, task.id);
    if (answer === 'drop') {
      spendIssue(db, moveTask(db, task, 'superseded', now), DROPPED);
      return;
    }
    const who = { by: device.login, person: device.owner, at: now };
    saveRounds(db, task.id, afterAnswer(rounds, { answer, words }, who));
    if (answer !== 'start_over') {
      // Whoever works on it now goes on. The next ones read what was said.
      updateTask(db, task, { asked_at: null, ...(task.asked_at === null ? {} : { stepped_at: now }) });
      return;
    }
    for (const lease of db.all<LeaseRow>('SELECT * FROM leases WHERE task_id = ?', task.id))
      endLease(db, lease, 'stopped', now, null);
    startOver(db, taskById(db, task.id)!, now, { keep: true }, device.device_id);
  });
}

/**
 * Everything about one change that went back. `asks`: whom GitHub has to show as somebody with a say before they read it,
 * or null for whoever is trusted. What may be about code that is merged already is not in it, see `private_notes`.
 */
export function unfinished(
  db: Db,
  caller: Caller,
  repo: string,
  issue: number,
): { asks: (Asker & { repository: RepoRef }) | null; body: string } {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    const { task, rounds } = changeThere(db, repo, issue, now);
    const changeOf = (digest: string | null): string | null =>
      versionOf(db, task.id, digest)?.changeset ?? null;
    const before = rounds.given_up;
    const old = changeOf(before?.digest ?? null);
    const parts = {
      issue,
      versions: rounds.versions,
      points: JSON.stringify(wholePoints(rounds.points) satisfies Unfinished['points']),
      change: changeOf(task.candidate_digest),
      given_up:
        before && old ? `{"change":${old},"points":${JSON.stringify(wholePoints(before.points))}}` : null,
    };
    return {
      asks: whoAsks(db, task, device, now),
      body: `{${Object.entries(parts)
        .map(([name, text]) => `"${name}":${text}`)
        .join(',')}}`,
    };
  });
}
