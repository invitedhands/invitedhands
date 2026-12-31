import { say } from '@invitedhands/protocol';
import { GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import { type KnownGoal, numbersOf, type TaskRow, writersOf } from '../rows.ts';
import { type Db, repoRow } from './db.ts';
import { type Gone, isAbandoned } from './rules.ts';
import { issueRow, tasksOf } from './tasks.ts';

/** Plans for large work and their parts. */

/** What we know about the parts of a goal. Null unless volunteers suggested how to split it. */
export function goal(db: Db, repo: string, number: number): KnownGoal | null {
  const since = issueRow(db, repo, number)?.plan_since ?? null;
  if (since === null) return null;
  const tasks = db.all<TaskRow>(
    'SELECT * FROM tasks INDEXED BY tasks_parts WHERE repo = ? AND part_of = ?',
    repo,
    number,
  );
  const handedIn = tasks.filter((task) => task.submitted_at !== null);
  const begun = tasks.filter((task) => task.open === 1 && !isAbandoned(task)).map((task) => task.issue);
  const merged = tasks.filter((task) => task.state === 'merged').map((task) => task.issue);
  return {
    since,
    begun,
    done: merged.filter((issue) => !begun.includes(issue)),
    pulls: handedIn.map((task) => task.pull_request!),
    builders: [
      ...new Set(
        handedIn.flatMap((task) => [
          ...(task.implementer_owner === null ? [] : [task.implementer_owner]),
          ...writersOf(task).flatMap(({ owner, part }) => (part ? [owner] : [])),
        ]),
      ),
    ],
  };
}

/**
 * The newest plan for an issue, or how far it is. `none`: nobody asked for one as far as we know, and with `look` it
 * is worth reading the list of the project again. With `compare` it is worth looking whether the issue still has the
 * text that this plan was written for.
 */
export function planFor(
  db: Db,
  repo: string,
  number: number,
  mayLook: boolean,
):
  | { state: 'waiting' | 'in_work' }
  | { body: string; written_for: string; outdated: boolean; compare: boolean }
  | Gone
  | { none: true; look: boolean } {
  return db.tx((now) => {
    const row = repoRow(db, repo);
    if (!row || row.blocked === 1) return { none: true, look: false };
    const task = tasksOf(db, repo, now).find((open) => open.issue === number && open.type === 'plan');
    if (task && !isAbandoned(task)) return { state: 'in_work' };
    const issue = issueRow(db, repo, number);
    const plan = db.one<{ withdrawn: string | null; body: string }>(
      `SELECT e.withdrawn, e.body FROM tasks t
       JOIN evidence e ON e.candidate_digest = t.candidate_digest AND e.task_id = t.id WHERE t.id = ?`,
      issue?.plan_task ?? null,
    );
    if (plan && plan.withdrawn !== null) return { withdrawn: say('result_withdrawn'), why: plan.withdrawn };
    if (plan && issue)
      return {
        body: plan.body,
        written_for: issue.plan_digest!,
        outdated: issue.plan_outdated === 1,
        compare:
          mayLook &&
          issue.plan_checked_at <= now - LIMITS.listRefreshMs &&
          db.publicUpstream.take('everybody', now),
      };
    if (issue?.spent === 1 && issue.approval.startsWith('plan '))
      return { withdrawn: say('no_plan_left'), why: '' };
    if (numbersOf(row.plans).includes(number)) return { state: 'waiting' };
    const look =
      mayLook && row.refresh_at <= now && db.publicUpstream.take('everybody', now, GITHUB_REQUESTS.lists);
    return { none: true, look };
  });
}

/** Anybody can ask for a plan, so its issue is read only now and then. A newer plan may have come in meanwhile. */
export function notePlan(
  db: Db,
  repo: string,
  number: number,
  { written_for, outdated }: { written_for: string; outdated: boolean },
): void {
  db.sql.exec(
    `UPDATE issues SET plan_outdated = ?, plan_checked_at = ?
     WHERE repo = ? AND number = ? AND plan_digest = ?`,
    outdated ? 1 : 0,
    db.clock(),
    repo,
    number,
    written_for,
  );
}
