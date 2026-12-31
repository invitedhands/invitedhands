import type { ClaimRequest, TestProfile } from '@invitedhands/protocol';
import { askerOf, drawnFrom, shuffled } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import type { ClaimPlan, DeviceRow, ParticipationRow, TaskRow } from '../rows.ts';
import { PLACES, type Pool, waitingTasks } from '../sample.ts';
import { countUpstream } from './caller.ts';
import type { Db } from './db.ts';
import { assignedTo, drawDue, drawnFor, isDrawn, takePart } from './draw.ts';
import { whoStepsIn } from './own-checks.ts';
import {
  idsOf,
  type OfferedReview,
  onlyTests,
  type ReviewOption,
  type Reviews,
  requestsFor,
  type Search,
  type Seats,
} from './rules.ts';
import { reviewOptions, seatsOf } from './seats.ts';

/** Which review somebody who asks gets. */

/** Reviews that this person may have now. */
export function reviewsOpenTo(
  db: Db,
  request: ClaimRequest,
  { keys, person, enough, now }: Omit<Search, 'pool'> & { person: DeviceRow },
  history: ParticipationRow[],
  except: readonly string[],
): Reviews {
  const by_lot = isDrawn(db);
  const asking = { ...person, request, history };
  if (by_lot) {
    const isNew = takePart(db, person, request, now);
    const some = isNew ? firstOf(waitingPages(db, keys, onlyTests(request))) : [];
    drawDue(db, keys, isNew ? { person: asking, tasks: some } : null, now);
  }
  const rows = by_lot ? drawnFor(db, person.owner) : null;
  const reviews: Reviews = { offered: [], seats: new Map(), by_lot };
  // Whoever is named for something named the project as well, so there everything that waits can be for them.
  const pages =
    rows && keys.length === 0 ? [waitingOf(db, rows)] : waitingPages(db, keys, onlyTests(request));
  for (const page of pages) {
    const tasks = page.filter((task) => !enough.has(askerOf(task)) && !except.includes(task.id));
    for (const [task, found] of seatsOf(db, tasks, now)) reviews.seats.set(task, found);
    const options = reviewOptions(db, asking, { tasks, seats: reviews.seats }, now);
    const settled = settledOf(db, options);
    for (const option of options) {
      const how = assignedTo(option, rows, now);
      const pool = settled.has(option.task.repo) ? 'settled' : 'new';
      if (how) reviews.offered.push({ ...option, how, pool });
    }
  }
  return reviews;
}

/** Without those of new projects. Where nobody is drawn there are too few projects for that. */
export const inPool = (reviews: Reviews, pool: Pool): Reviews =>
  pool === 'settled' && reviews.by_lot
    ? { ...reviews, offered: reviews.offered.filter((option) => option.pool === 'settled') }
    : reviews;

export function planReview(
  db: Db,
  device: DeviceRow,
  { offered, seats }: Reviews,
  history: ParticipationRow[],
  now: number,
): ClaimPlan | null {
  if (offered.length === 0) return null;
  // What only a few people can do comes first, except for whoever gave this one back.
  const rare = offered.filter((option) => option.only && !wasOffered(option, history));
  const some = rare.length > 0 ? rare : withAnotherAi(offered);
  const choice = some.filter((option) => !isForNew(option, some, seats));
  const { task, seat, role, how, steps_in } = drawnFrom(choice, (option) => option.task);
  const facts_stale = now - task.checked_at > LIMITS.reviewFactsMs;
  if (facts_stale) countUpstream(db, device.owner, now, requestsFor(task));
  const asks = steps_in ? whoStepsIn(db, task, device, now) : null;
  return { kind: 'review', task_id: task.id, seat, role, facts_stale, assigned: how, asks };
}

/** The changes of these draws. `seatsOf` leaves out those that do not wait now. */
const waitingOf = (db: Db, rows: readonly { task_id: string }[]): TaskRow[] =>
  rows.length === 0
    ? []
    : db.all<TaskRow>(
        'SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?))',
        idsOf(rows.map(({ task_id }) => task_id)),
      );

/** Waiting tasks of these projects, or of any project. */
function* waitingPages(db: Db, keys: string[], profiles: TestProfile[] | null): Generator<TaskRow[]> {
  if (keys.length === 0) yield* waitingTasks(db.sql, profiles);
  for (const key of shuffled(keys))
    yield db.all<TaskRow>(
      `SELECT * FROM tasks INDEXED BY tasks_open
       WHERE repo = ? AND open = 1 AND state = 'independent_review' AND evaluate = 0`,
      key,
    );
}

function firstOf(pages: Iterable<TaskRow[]>): TaskRow[] {
  const tasks: TaskRow[] = [];
  for (const page of pages) {
    tasks.push(...page);
    if (tasks.length >= LIMITS.reviewsPerPage) break;
  }
  return tasks;
}

/** The projects of these reviews that are not new, see `LIMITS.newProjects`. */
function settledOf(db: Db, options: ReviewOption[]): Set<string> {
  if (options.length === 0) return new Set();
  const rows = db.all<{ key: string }>(
    `SELECT key FROM repositories WHERE key IN (SELECT value FROM json_each(?)) AND place < ${PLACES}`,
    idsOf([...new Set(options.map(({ task }) => task.repo))]),
  );
  return new Set(rows.map(({ key }) => key));
}

/**
 * Somebody whom we know could do the security review of the same change, which nobody new ever gets. So they take that
 * one and leave this for somebody new, or the change would wait for a second person whom we know.
 */
const isForNew = (
  { task, role }: ReviewOption,
  options: readonly ReviewOption[],
  seats: ReadonlyMap<string, Seats>,
): boolean =>
  role === 'correctness' &&
  seats.get(task.id)?.newcomer === false &&
  options.some((other) => other.task === task && other.role === 'security');

/**
 * Changes whose other review comes from another AI, if there are any. Few people can run tests, and nobody is led away
 * from that.
 */
function withAnotherAi(options: OfferedReview[]): OfferedReview[] {
  const mixed = options.filter(({ mixes }) => mixes);
  return mixed.length === 0 || options.some(({ role }) => role === 'test_run') ? options : mixed;
}

function wasOffered({ task, role }: ReviewOption, history: ParticipationRow[]): boolean {
  return history.some(
    (row) => row.task_id === task.id && row.revision === task.revision && row.role === role,
  );
}
