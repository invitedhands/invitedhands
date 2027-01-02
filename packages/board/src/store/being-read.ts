import { isSaid, type Reason, refusalOf, type Said, say } from '@invitedhands/protocol';
import { type GivenBackFor, REFUSAL_FOR } from '../given-back.ts';
import { GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import type { Caller, PullRefusal, StoredRefusal, TaskRow } from '../rows.ts';
import { ownerOf, spendForClaim } from './caller.ts';
import { type Db, insert, update } from './db.ts';
import { forgetSpokenFor } from './people-first.ts';
import { isAbandoned, isAside, TAKEN, TRIED } from './rules.ts';
import { issueRow, openTaskOf } from './tasks.ts';

/** Notes that something is being read from GitHub, before anybody reads it, and what was found. */

/**
 * A row of `issues` that only says it was looked at: nothing happened there, nothing refers to it, and the project does
 * not list the number.
 */
export const FORGETTABLE = `epoch = 0 AND approval = '' AND spent = 0 AND abandoned = 0 AND head_commit IS NULL
  AND plan_task IS NULL AND plan_since IS NULL AND dropped_at = 0 AND put_aside IS NULL
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.repo = issues.repo AND t.issue = issues.number)
  AND NOT EXISTS (SELECT 1 FROM given_back g WHERE g.repo = issues.repo AND g.number = issues.number)
  AND NOT EXISTS (SELECT 1 FROM repositories r, json_each(r.issues) j WHERE r.key = issues.repo AND j.value = issues.number)
  AND NOT EXISTS (SELECT 1 FROM repositories r, json_each(r.plans) j WHERE r.key = issues.repo AND j.value = issues.number)
  AND NOT EXISTS (SELECT 1 FROM repositories r, json_each(r.pulls) j WHERE r.key = issues.repo AND j.value = issues.number)`;

const unknownIssue = (repo: string, number: number) => ({
  repo,
  number,
  epoch: 0,
  approval: '',
  abandoned: 0,
  spent: 0,
});

/** In `db.reading`. */
export const pullId = (repo: string, number: number): string => `${repo}#${number}`;

const noteOf = (code: 'issue_not_read' | 'pull_request_not_read', again_at: number): string =>
  JSON.stringify({ reason: say(code), again_at, noted: true } satisfies StoredRefusal);

/**
 * Notes that an issue is being read, before anybody reads it. A text can take so long that the request is ended, and
 * then nobody is left to say so. The note goes away with `leaveIssue` or when the work begins. If it stays, the issue
 * is left alone for an hour, or everybody who draws it would fail. Returns why it cannot be read now, or null.
 */
export function takeIssue(db: Db, caller: Caller, repo: string, number: number): Said | null {
  return db.tx((now) => {
    const row = issueRow(db, repo, number);
    if (isAside(row, now)) return say('issue_left_alone');
    if (row && row.look_at > now) return say('issue_being_read');
    // Somebody may have got it since it was offered. Then there is nothing to read.
    const task = db.one<TaskRow>(
      'SELECT * FROM tasks INDEXED BY tasks_open WHERE repo = ? AND issue = ? AND open = 1',
      repo,
      number,
    );
    if (task && !isAbandoned(task)) return TAKEN;
    spendForClaim(db, caller);
    forgetSpokenFor(db, repo, number);
    const look_at = now + LIMITS.pullAgainMs;
    insert(
      db,
      'issues',
      { ...unknownIssue(repo, number), refusal: noteOf('issue_not_read', look_at), look_at },
      update('repo, number', 'refusal', 'look_at'),
    );
    return null;
  });
}

/** `refused`: why nobody can take it, when it was read. */
export function leaveIssue(
  db: Db,
  caller: Caller,
  repo: string,
  number: number,
  refused: { reasons: Reason[]; title: string | null } | null = null,
): void {
  db.tx(() => {
    spendForClaim(db, caller);
    endIssueReading(db, repo, number, refused);
  });
}

/** For use inside of a transaction that has counted the request already, or that has none. */
export function endIssueReading(
  db: Db,
  repo: string,
  number: number,
  refused: { reasons: Reason[]; title: string | null } | null = null,
): void {
  const found = refused && refusalOf(refused.reasons);
  const now = db.clock();
  const again_at = found?.passes ? now + LIMITS.listRefreshMs : null;
  const refusal: StoredRefusal | null = found && { reason: found.reason, again_at, looked_at: now };
  const isTried = found !== null && isSaid(found.reason, 'tried');
  // Anybody can name any number, so nothing stays about one that the project does not offer and that has no history.
  if (refused === null || refused.reasons.some(({ code }) => code === 'gone' || code === 'closed'))
    db.sql.exec(`DELETE FROM issues WHERE repo = ? AND number = ? AND ${FORGETTABLE}`, repo, number);
  db.sql.exec(
    `UPDATE issues SET look_at = 0, refusal = ?1, title = COALESCE(?2, title)
     WHERE repo = ?3 AND number = ?4 AND (look_at <> 0 OR refusal IS NOT ?1)`,
    isTried ? whyEnded(db, repo, number) : refusal && JSON.stringify(refusal),
    refused?.title ?? null,
    repo,
    number,
  );
}

/** What the maintainer reads about work that ended without a result. */
function whyEnded(db: Db, repo: string, number: number): string {
  const report = db.one<{ reason: GivenBackFor }>(
    `SELECT g.reason FROM given_back g JOIN issues i ON i.repo = g.repo AND i.number = g.number
     WHERE g.repo = ? AND g.number = ? AND g.epoch = i.epoch LIMIT 1`,
    repo,
    number,
  );
  return report ? REFUSAL_FOR[report.reason] : TRIED;
}

/**
 * Reading a pull request is the most expensive thing a claim can cause, so only one claim does it. One that is too
 * large for this server ends the request that reads it. Because it was taken before, it does so once an hour and not
 * for everybody who looks for work. The requests are counted now as well, or many claims at the same moment could
 * cause any number of them.
 */
export function takePullRequest(db: Db, caller: Caller, repo: string, number: number): boolean {
  return db.tx((now) => {
    const owner = ownerOf(db, caller.device_id);
    if ((issueRow(db, repo, number)?.look_at ?? 0) > now || openTaskOf(db, repo, number)) return false;
    if (!owner || !db.upstream.take(owner, now, GITHUB_REQUESTS.new_pull_request)) return false;
    spendForClaim(db, caller);
    const look_at = now + LIMITS.pullAgainMs;
    insert(
      db,
      'issues',
      { ...unknownIssue(repo, number), refusal: noteOf('pull_request_not_read', look_at), look_at },
      `${update('repo, number', 'look_at')}, refusal = CASE spent WHEN 1 THEN refusal ELSE excluded.refusal END`,
    );
    db.reading.set(pullId(repo, number), { repo, pulls: true, list: false, since: now });
    return true;
  });
}

/**
 * It was read, and nothing is wrong with it. Without this the note of `takePullRequest` stays, and the maintainer would
 * read that it is too large. `again`: whether it may be read at once, for example when somebody else had the last place.
 */
export function leavePullRequest(db: Db, caller: Caller, repo: string, number: number, again: boolean): void {
  db.tx(() => {
    spendForClaim(db, caller);
    db.reading.delete(pullId(repo, number));
    db.sql.exec(
      `UPDATE issues SET look_at = CASE ?1 WHEN 1 THEN 0 ELSE look_at END,
         refusal = CASE json_extract(refusal, '$.noted') WHEN 1 THEN NULL ELSE refusal END
       WHERE repo = ?2 AND number = ?3`,
      again ? 1 : 0,
      repo,
      number,
    );
  });
}

/**
 * Notes that these files are being read. False when somebody else began and never finished. `issue` was read in the
 * same request, so its own note ends here: if the request does, the files are the reason.
 */
export function startPolicy(db: Db, digest: string, project = '', issue: number | null = null): boolean {
  return db.tx((now) => {
    if (issue !== null) endIssueReading(db, project.toLowerCase(), issue);
    const note = db.one<{ started_at: number }>(
      'SELECT started_at FROM unread_policies WHERE digest = ?',
      digest,
    );
    const age = note ? now - note.started_at : LIMITS.slowPolicyAgainMs;
    if (age >= LIMITS.slowPolicyAgainMs)
      insert(db, 'unread_policies', { digest, started_at: now }, update('digest', 'started_at'));
    return age < LIMITS.policyReadingMs || age >= LIMITS.slowPolicyAgainMs;
  });
}

export function finishPolicy(db: Db, digest: string): void {
  db.sql.exec('DELETE FROM unread_policies WHERE digest = ?', digest);
}

/** It took so many more requests to GitHub than were counted before, or fewer when negative. */
export function countRequests(db: Db, deviceId: string, more: number): void {
  const owner = ownerOf(db, deviceId);
  if (owner) db.upstream.add(owner, db.clock(), more);
}

export function refusePullRequest(
  db: Db,
  caller: Caller,
  { repo, number, title, reasons, used, seen }: PullRefusal,
): void {
  db.tx((now) => {
    spendForClaim(db, caller);
    db.reading.delete(pullId(repo, number));
    const found = refusalOf(reasons, used ? 'label' : seen === null ? 'nothing' : 'push');
    db.sql.exec(
      `UPDATE issues SET title = COALESCE(?1, title),
         refusal = CASE WHEN ?2 IS NULL THEN NULL
           ELSE json_object('reason', json(?2), 'again_at', CASE ?3 WHEN 1 THEN look_at END, 'looked_at', ?10) END,
         epoch = COALESCE(?4, epoch), approval = COALESCE(?5, approval),
         head_commit = COALESCE(?6, head_commit), spent = MAX(spent, ?7) WHERE repo = ?8 AND number = ?9`,
      title,
      found && JSON.stringify(found.reason),
      found?.passes ? 1 : 0,
      used?.epoch ?? null,
      used?.approval ?? null,
      used?.head_commit ?? seen,
      used ? 1 : 0,
      repo,
      number,
      now,
    );
  });
}
