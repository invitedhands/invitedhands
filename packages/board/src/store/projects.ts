import type { PullState } from '@invitedhands/github';
import { ApiError, type ClaimRequest, type RepoEntry, repoKey, type Said, say } from '@invitedhands/protocol';
import { askerOf, shuffled } from '../assignment.ts';
import { DAY, LIMITS, MINUTE } from '../limits.ts';
import { listText, PUSHED_OVER, RANKS } from '../results.ts';
import {
  type Caller,
  numbersOf,
  OFFERS,
  type RepoFacts,
  type RepoRow,
  type ReportRow,
  type StandingList,
  type StandingPull,
  type Stranger,
  standingOf,
  summaryOf,
  type TaskRow,
} from '../rows.ts';
import { EVERY_PROJECT, PLACES, randomPlace, someProjects } from '../sample.ts';
import { isStillNew, personPlace } from './askers.ts';
import { audit, callerOf, claimTx, countUpstream, requireWork, spend } from './caller.ts';
import { type Db, insert, repoRow, update } from './db.ts';
import { waitsForVersion } from './going-back.ts';
import { rememberNames } from './named.ts';
import { issueRows, listedIssues, offerIn, repositoryRows, standingThisWeek } from './offers.ts';
import { endsOnlyTheirTurn } from './openings.ts';
import { isDue } from './own-checks.ts';
import {
  active,
  isAbandoned,
  type Kind,
  notAccepted,
  type Seats,
  WEEK,
  waitingForMaintainer,
  wantsStanding,
} from './rules.ts';
import { isOnlyForNamed, seatsOf } from './seats.ts';
import { cancel, endAll, moveTask, PARTICIPATION_TABLES, releaseOf, tasksOf, updateTask } from './tasks.ts';

/** Projects that ask for help, and what was read about them at GitHub. */

/**
 * The whole public list as JSON. It is always complete, because clients look for their own projects in it without
 * telling us which. The larger it is, the longer the same text is used again.
 */
export function repositoryList(db: Db): string {
  const now = db.clock();
  if (db.list && now < db.list.until) return db.list.text;
  const rows = db.all<RepoRow>(
    `SELECT * FROM repositories WHERE blocked = 0 AND (summary IS NULL OR accepting = 1
       OR json_extract(summary, '$.checks') IS NOT NULL OR json_array_length(summary, '$.types') > 0) ORDER BY key`,
  );
  const tasks = Map.groupBy(
    db.all<TaskRow>('SELECT * FROM tasks INDEXED BY tasks_open WHERE open = 1'),
    (task) => task.repo,
  );
  const seats = seatsOf(db, [...tasks.values()].flat(), now);
  const spent = Map.groupBy(
    db.all<{ repo: string; number: number }>(
      [
        ['r.issues', 'listed.value'],
        ['r.pulls', 'listed.value'],
        [`r.standing, '$.pulls'`, `listed.value ->> 'number'`],
      ]
        .map(
          ([list, number]) =>
            `SELECT i.repo, i.number FROM repositories r CROSS JOIN json_each(${list}) listed
             CROSS JOIN issues i ON i.repo = r.key AND i.number = ${number} WHERE i.spent = 1`,
        )
        .join(' UNION ALL '),
    ),
    (issue) => issue.repo,
  );
  const started = new Map(
    db
      .all<{ repo: string; n: number }>(
        'SELECT repo, COUNT(*) AS n FROM standing_checks WHERE started_at > ? GROUP BY repo',
        now - WEEK,
      )
      .map(({ repo, n }) => [repo, n]),
  );
  const entries = rows.map((row) =>
    entryOf(
      row,
      tasks.get(row.key) ?? [],
      seats,
      (spent.get(row.key) ?? []).map(({ number }) => number),
      started.get(row.key) ?? 0,
      now,
    ),
  );
  // Roughly what was read: tasks through an index, reviews and leases of those that wait, and what is listed.
  const listed = entries.length + rows.reduce((sum, row) => sum + row.issues.split(',').length, 0);
  const read = 2 * [...tasks.values()].flat().length + 4 * seats.size + 2 * listed;
  const text = JSON.stringify({ repositories: entries });
  const until = read < LIMITS.listAlwaysNew ? 0 : now + (read / LIMITS.listRowsPerDay) * DAY;
  db.list = { text, until };
  return text;
}

function entryFor(db: Db, row: RepoRow, now: number): RepoEntry {
  const tasks = tasksOf(db, row.key, now);
  const listed = listedIssues(db, row);
  return entryOf(
    row,
    tasks,
    seatsOf(db, tasks, now),
    [...listed.values()].filter((issue) => issue.spent === 1).map((issue) => issue.number),
    standingThisWeek(db, row.key, now),
    now,
  );
}

/** Checks that this device may cause a GitHub read, and answers from the store when it is recent enough. */
export function prepareRegistration(db: Db, who: Caller | Stranger, key: string): RepoEntry | null {
  return db.tx((now) => {
    const device = 'device_id' in who ? callerOf(db, who, now) : null;
    requireWork(db);
    const row = repoRow(db, key);
    if (row?.blocked === 1) throw notAccepted(row);
    if (row && now - row.checked_at < LIMITS.listRefreshMs) return entryFor(db, row, now);
    if (device) countUpstream(db, device.owner, now);
    else countStranger(db, (who as Stranger).address, key, now);
    return null;
  });
}

/** Limits of their own, so that nobody without an account can use up what the others need. */
function countStranger(db: Db, address: string, key: string, now: number): void {
  const known = db.refused.get(key);
  if (known && known.until > now) throw new ApiError('unprocessable', known.said, known.detail);
  if (!db.registering.fits('everybody', now, 1))
    throw new ApiError('rate_limited', say('too_many_new_projects'));
  if (!db.registeringFrom.take(address, now)) throw new ApiError('rate_limited', say('wait_ten_minutes'));
  db.registering.take('everybody', now);
}

/** The same question gets the same answer for a moment, without another look at GitHub. */
export function refuseRegistration(db: Db, key: string, said: Said, detail: string): void {
  db.refused.set(key, { until: db.clock() + LIMITS.registerAgainMs, said, detail });
}

export function saveRepository(db: Db, who: Caller | 'stranger', facts: RepoFacts): RepoEntry {
  return db.tx((now) => {
    const caller = who === 'stranger' ? null : who;
    const device = caller ? callerOf(db, caller, now) : null;
    const row = repoRow(db, repoKey(facts));
    if (row?.blocked === 1) throw notAccepted(row);
    if (caller) spend(db, caller);
    // Maintainers often label their issues right after registering, so the first claim reads the list again.
    const saved = write(db, facts, row, now, now);
    if (!row) audit(db, now, device?.device_id ?? null, 'repository_registered');
    return entryFor(db, saved, now);
  });
}

/** A list was read again, for somebody who asked for any work. If the project was stopped meanwhile, that stays. */
export function refreshRepository(db: Db, facts: RepoFacts, caller?: Caller): void {
  claimTx(db, caller, (now) => {
    const row = repoRow(db, repoKey(facts));
    if (row?.blocked === 0) write(db, facts, row, now, now + LIMITS.listRefreshMs);
  });
}

/**
 * Another project has this name now. Whoever renames their account gives the name away, and a stranger can take it. What
 * reviewers wrote for the maintainer alone was about the project that is somewhere else now, and so is everything noted
 * about its issues. Pull requests that are open there are closed here, because we cannot ask about them under this name.
 * `project_id`: of the one before. Records about people stay, under a name that no project can have.
 */
function forget(db: Db, key: string, project_id: number, now: number): void {
  endAll(db, key, now);
  // Only submitted work is still open now.
  const submitted = db.all<TaskRow>(
    'SELECT * FROM tasks INDEXED BY tasks_open WHERE repo = ? AND open = 1',
    key,
  );
  for (const task of submitted) moveTask(db, task, 'pull_request_closed', now);
  db.sql.exec('DELETE FROM private_notes WHERE repo = ?', key);
  db.sql.exec('DELETE FROM named_lists WHERE repo = ?', key);
  const tables = ['issues', 'spoken_for', 'gave_way', 'standing_checks', 'joined', 'reports', 'releases'];
  for (const table of tables) db.sql.exec(`DELETE FROM ${table} WHERE repo = ?`, key);
  // Who gave something back there keeps their own count, and none of it stops the project that has the name now.
  const retired = `${key}#${project_id}`;
  db.sql.exec('UPDATE OR REPLACE given_back SET settled = 1, repo = ? WHERE repo = ?', retired, key);
  for (const table of PARTICIPATION_TABLES)
    db.sql.exec(`UPDATE ${table} SET repo = ? WHERE repo = ?`, retired, key);
  // A plan of the new project for the same issue number has parts of its own.
  db.sql.exec('UPDATE tasks SET part_of = NULL WHERE repo = ? AND part_of IS NOT NULL', key);
}

function write(db: Db, facts: RepoFacts, row: RepoRow | null, now: number, refresh_at: number): RepoRow {
  const key = repoKey(facts);
  const project_id = facts.project_id ?? row?.project_id ?? null;
  // A row without a number was saved before one could be read. That is still the same project.
  const moved = row !== null && row.project_id !== null && row.project_id !== project_id;
  if (moved) forget(db, key, row.project_id!, now);
  // Nothing about who asked, who helped or what was listed belongs to the project that has the name now.
  const before = moved ? null : row;
  const next: RepoRow = {
    key,
    owner: facts.owner,
    name: facts.name,
    accepting: facts.accepting ? 1 : 0,
    blocked: 0,
    summary: facts.summary ? JSON.stringify(facts.summary) : null,
    issues: JSON.stringify(facts.issues),
    pulls: JSON.stringify(facts.pulls),
    plans: JSON.stringify(facts.plans),
    checked_at: now,
    refresh_at,
    quiet_until: 0,
    failures: 0,
    offers: before?.offers ?? OFFERS.nothing,
    place: before?.place ?? personPlace(db, askerOf({ repo: key, asked_by: null })) + PLACES,
    spot: before?.spot ?? randomPlace(),
    asked_by: before?.asked_by ?? null,
    asked_by_account: before?.asked_by_account ?? null,
    since: before?.since ?? now,
    helpers: before?.helpers ?? '[]',
    states_at: before?.states_at ?? 0,
    stopped_at: null,
    standing: JSON.stringify(standingList(db, key, before, facts.standing, now)),
    project_id,
    owner_account: facts.owner_account ?? before?.owner_account ?? null,
  };
  const anew = [
    'offers',
    'place',
    'spot',
    'asked_by',
    'asked_by_account',
    'since',
    'helpers',
    'states_at',
    'stopped_at',
  ];
  insert(
    db,
    'repositories',
    next,
    // Whatever else stands there has its own time to change.
    update(
      'key',
      'owner',
      'name',
      'accepting',
      'summary',
      'issues',
      'pulls',
      'plans',
      'standing',
      'checked_at',
      'refresh_at',
      'quiet_until',
      'failures',
      'project_id',
      'owner_account',
      ...(moved ? anew : []),
    ),
  );
  if (facts.named) rememberNames(db, key, facts.named, now);
  db.reading.delete(key);
  if (next.place >= PLACES && !isStillNew(next, now)) {
    Object.assign(next, { place: next.place - PLACES, helpers: '[]' });
    db.sql.exec(
      'UPDATE repositories SET place = ?, helpers = ? WHERE key = ?',
      next.place,
      next.helpers,
      key,
    );
  }
  offerIn(db, next, now);
  return next;
}

/**
 * Hands out repositories whose lists are old. Taking one postpones it for everybody else. `pulls`: our pull requests
 * there, when it is time to ask what became of them. `standing_from`: where to go on reading the others.
 */
export function takeStaleRepositories(
  db: Db,
  keys: string[],
  implementer: boolean,
  caller?: Caller,
): { owner: string; name: string; pulls: number[]; standing_from: number | null }[] {
  return claimTx(db, caller, (now) => {
    const due = staleRepositories(db, keys, implementer, now, LIMITS.refreshesPerClaim);
    for (const [id, { since }] of db.reading) if (now - since >= MINUTE) db.reading.delete(id);
    return due.map((row) => {
      db.sql.exec(
        'UPDATE repositories SET refresh_at = ? WHERE key = ? AND refresh_at = ?',
        now + LIMITS.listRefreshMs,
        row.key,
        row.refresh_at,
      );
      db.reading.set(row.key, { repo: row.key, pulls: wantsChecks(row), list: true, since: now });
      const { next } = standingOf(row);
      return { owner: row.owner, name: row.name, pulls: undecided(db, row, now), standing_from: next };
    });
  });
}

/** Puts one page of the list on GitHub together with what is known from other pages. */
function standingList(
  db: Db,
  repo: string,
  row: RepoRow | null,
  page: RepoFacts['standing'],
  now: number,
): StandingList {
  if (!page) return { next: null, pulls: [] };
  const before = row ? standingOf(row).pulls : [];
  // One that this page had to show and does not is closed, or somebody works on it again.
  const elsewhere = before.filter(
    ({ created_at }) => created_at < page.from || (page.next !== null && created_at > page.next),
  );
  const earlier = new Map(before.map((pull) => [pull.number, pull]));
  const read = page.pulls.map((pull): StandingPull => {
    const old = earlier.get(pull.number);
    const pushed = old !== undefined && old.head_commit !== pull.head_commit;
    return { ...pull, pushed_at: pushed ? now : old?.pushed_at };
  });
  const all = new Map([...elsewhere, ...read].map((pull) => [pull.number, pull]));
  const known = issueRows(db, repo, [...all.keys()]);
  const pulls = [...all.values()]
    .filter((pull) => wantsStanding(pull, known.get(pull.number), now))
    .sort((a, b) => a.created_at - b.created_at)
    .slice(0, LIMITS.standingKept);
  // With enough to do there is no hurry to read the rest.
  return { next: pulls.length < LIMITS.standingKept ? page.next : null, pulls };
}

/** Our pull requests in this project that are open as far as we know. */
function submittedTasks(db: Db, repo: string): { pull_request: number; submitted_at: number }[] {
  return db.all(
    `SELECT pull_request, submitted_at FROM tasks INDEXED BY tasks_open WHERE repo = ? AND open = 1 AND state = 'submitted'`,
    repo,
  );
}

export function openPullRequests(db: Db, repo: string): number[] {
  return submittedTasks(db, repo).map((task) => task.pull_request);
}

/** The same, unless GitHub was asked about them lately. */
function undecided(db: Db, row: RepoRow, now: number): number[] {
  const open = submittedTasks(db, row.key);
  const { least, most } = LIMITS.statesEveryMs;
  const newest = Math.max(...open.map((task) => task.submitted_at));
  const often = Math.min(most, Math.max(least, (now - newest) / 10));
  return now - Math.max(row.states_at, newest) < often ? [] : open.map((task) => task.pull_request);
}

/**
 * What GitHub says about the pull requests with these `numbers`. One that it does not know in a project it does know
 * cannot be open. Without `states` the project cannot be seen, which says nothing about its pull requests. Nothing that
 * came in after `asked_at` is touched, because the answer may be older.
 */
export function recordStates(
  db: Db,
  repo: string,
  { numbers, asked_at }: { numbers: number[]; asked_at: number },
  states: PullState[] | null,
  caller?: Caller,
): void {
  claimTx(db, caller, (now) => {
    const tasks = tasksOf(db, repo, now);
    const mine = tasks.filter((task) => task.state === 'submitted');
    if (states) {
      const pulls = new Map(numbers.map((number) => [number, states.find((pull) => pull.number === number)]));
      for (const task of tasks) if (!isNewCheck(task, asked_at)) recordState(db, task, pulls, now);
      updateReports(db, repo, pulls, asked_at);
    }
    if (!states || mine.every((task) => numbers.includes(task.pull_request!)))
      db.sql.exec('UPDATE repositories SET states_at = ? WHERE key = ?', now, repo);
  });
}

/** A check that began after GitHub was asked is about a commit that the answer may not know yet. So is its result. */
const isNewCheck = (task: TaskRow, asked_at: number): boolean =>
  task.type === 'pull_request' && task.created_at >= asked_at;

function recordState(db: Db, task: TaskRow, pulls: Map<number, PullState | undefined>, now: number): void {
  const own = task.state === 'submitted';
  const number = own ? task.pull_request : task.type === 'pull_request' ? task.issue : null;
  if (number === null || !pulls.has(number)) return;
  const pull = pulls.get(number);
  if (own && pull?.state !== 'open') {
    if (pull?.closed_by_opener && pull.account !== null && endsOnlyTheirTurn(db, task, pull.account, now))
      return;
    moveTask(db, task, `pull_request_${pull?.state ?? 'closed'}`, now, null, { checked_at: now });
    return;
  }
  const same = pull?.state === 'open' && pull.head_commit === task.head_commit;
  if (!own) {
    // Nobody should go on with a check of something that is gone.
    const detail = pull?.state === 'open' ? `the newest commit is ${pull.head_commit} now` : 'it is not open';
    if (!same) cancel(db, task, [{ id: 'consent_current', status: 'fail', detail }], now);
    return;
  }
  const moved = pull!.base_ref !== (releaseOf(db, task)?.base_branch ?? pull!.base_ref);
  const pushed = (task.head_commit === null || same) && !moved ? 0 : 1;
  const title = listText(pull!.title);
  // The rest of the time one note for the whole project is enough.
  if (task.checked_at === 0 || pushed !== task.pushed || title !== task.title)
    updateTask(db, task, { checked_at: now, pushed, title });
}

/** Finished checks: those of closed pull requests leave the list. */
function updateReports(
  db: Db,
  repo: string,
  pulls: Map<number, PullState | undefined>,
  asked_at: number,
): void {
  const listed = db.all<ReportRow>(
    `SELECT * FROM reports
     WHERE repo = ? AND pull IN (SELECT value FROM json_each(?)) AND listed = 1
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = reports.task_id AND created_at >= ?)`,
    repo,
    JSON.stringify([...pulls.keys()]),
    asked_at,
  );
  for (const report of listed) {
    const pull = pulls.get(report.pull);
    const open = pull?.state === 'open';
    const pushed = open && (pull.head_commit !== report.head_commit || pull.base_ref !== report.base_branch);
    const next = {
      listed: open ? 1 : 0,
      rank: pushed ? RANKS.outdated : report.rank,
      title: open ? listText(pull.title) : report.title,
      reason: pushed ? PUSHED_OVER : report.reason,
    };
    const names = Object.keys(next) as (keyof typeof next)[];
    if (names.every((name) => next[name] === report[name])) continue;
    db.sql.exec(
      `UPDATE reports SET ${names.map((name) => `${name} = ?`).join(', ')}
       WHERE repo = ? AND pull = ? AND head_commit = ?`,
      ...names.map((name) => next[name]),
      repo,
      report.pull,
      report.head_commit,
    );
  }
}

/** Somebody else is reading right now, so asking again soon is worth it. */
export function retryAfter(
  db: Db,
  keys: string[],
  request: Pick<ClaimRequest, 'roles'>,
  now: number,
): number {
  const implementer = request.roles.includes('implementer');
  const reviewer = request.roles.some((role) => role !== 'implementer');
  const reading = [...db.reading.values()].some(
    ({ repo, pulls, list, since }) =>
      now - since < MINUTE &&
      (keys.length === 0 || keys.includes(repo)) &&
      ((list && implementer) || (pulls && reviewer)),
  );
  return reading ? LIMITS.retryWhileReadingS : LIMITS.retryAfterS;
}

/**
 * Somebody who only reviews needs the lists of projects that want checks. The others are read for them once a day, to
 * notice when a project starts to want checks. The same goes for projects that ask nobody for help.
 */
export function staleRepositories(
  db: Db,
  keys: string[],
  implementer: boolean,
  now: number,
  count: number,
): RepoRow[] {
  if (keys.length === 0)
    return someProjects(
      db.sql,
      'all',
      EVERY_PROJECT,
      count,
      `r.refresh_at <= ? AND (
         ? AND (r.accepting = 1 OR r.summary IS NULL OR json_array_length(r.summary, '$.types') > 0)
         OR json_extract(r.summary, '$.checks') IS NOT NULL OR r.checked_at <= ?)`,
      now,
      implementer ? 1 : 0,
      now - DAY,
    );
  const due = repositoryRows(db, keys).filter(
    (row) => row.refresh_at <= now && (implementer || wantsChecks(row) || row.checked_at <= now - DAY),
  );
  return shuffled(due).slice(0, count);
}

/** GitHub could not be read: leave the repository alone for a while, longer after every failure. */
export function backOff(db: Db, key: string, retryAfterS: number, caller?: Caller): void {
  claimTx(db, caller, (now) => {
    const row = repoRow(db, key);
    for (const [id, { repo }] of db.reading) if (repo === key) db.reading.delete(id);
    if (!row || row.quiet_until > now) return;
    const wait = Math.min(
      LIMITS.maxBackoffMs,
      Math.max(retryAfterS * 1000, LIMITS.listRefreshMs * 2 ** Math.min(row.failures, 10)),
    );
    db.sql.exec(
      'UPDATE repositories SET failures = failures + 1, quiet_until = ?, refresh_at = ? WHERE key = ?',
      now + wait,
      now + wait,
      key,
    );
  });
}

/**
 * `spent`: numbers of issues and pull requests on the lists that were used up. `started`: how many checks without a
 * label began in this project within a week.
 */
function entryOf(
  row: RepoRow,
  tasks: TaskRow[],
  seats: Map<string, Seats>,
  spent: number[],
  started: number,
  now: number,
): RepoEntry {
  const summary = summaryOf(row);
  const accepting = row.accepting === 1 && summary !== null;
  const slots = (max: number | undefined, kind: Kind): number =>
    Math.max(0, (max ?? 0) - active(tasks, kind));
  const taken = new Set([...tasks.filter((task) => !isAbandoned(task)).map((task) => task.issue), ...spent]);
  const waiting = (numbers: number[]): number => numbers.filter((n) => !taken.has(n)).length;
  const labelled = numbersOf(row.pulls);
  const standing = standingOf(row)
    .pulls.map((pull) => pull.number)
    .filter((number) => !labelled.includes(number));
  const thisWeek = Math.max(0, (summary?.checks?.max_per_week ?? 0) - started);
  const checks = waiting(labelled) + Math.min(thisWeek, waiting(standing));
  const open = { reviews: 0, named: 0, due: 0 };
  for (const task of tasks) {
    const { free = [], last = false, busy = false, secured = false } = seats.get(task.id) ?? {};
    for (const { role } of free) open[isOnlyForNamed(role, { secured }) ? 'named' : 'reviews'] += 1;
    if (!last && !busy && free.length > 0 && task.type !== 'plan' && isDue(task, now)) open.due += 1;
  }
  // Also those that somebody has now: computers in the background only ask, and we only read again, where work waits.
  const issues = summary?.types.length ? waiting(numbersOf(row.issues)) : 0;
  // These have their place already, so no limit for new work holds them up.
  const versions = tasks.filter((task) => waitsForVersion(task, now)).length;
  const full = summary?.max_open != null && waitingForMaintainer(tasks).length >= summary.max_open;
  return {
    owner: row.owner,
    name: row.name,
    ...(row.project_id !== null && { number: row.project_id }),
    accepting,
    types: summary?.types ?? [],
    test_profile: summary?.test_profile ?? null,
    submission_mode: summary?.submission_mode ?? null,
    invitation: summary?.invitation ?? null,
    suggested_share_percent: summary?.suggested_share_percent ?? null,
    condition: summary?.condition ?? null,
    implementations_wanted: accepting
      ? versions + (full ? 0 : Math.min(slots(summary.max_active, 'change'), issues))
      : 0,
    reviews_wanted: open.reviews,
    checks_wanted: Math.min(slots(summary?.checks?.max_active, 'pull_request'), checks),
    own_commands: summary?.own_commands ?? false,
    by_invitation: summary?.only != null,
    checked_at: row.checked_at,
    // Only people whom the maintainer named can take these, so nobody else is told to come for them.
    final_checks_wanted: open.named,
    own_checks_due: open.due,
  };
}

function wantsChecks(row: RepoRow): boolean {
  return (summaryOf(row)?.checks ?? null) !== null;
}
