import { ApiError, type ClaimRequest, say, type TestProfile } from '@invitedhands/protocol';
import { type Asked, askerOf, inRandomTurn, inTurn, shuffled } from '../assignment.ts';
import { LIMITS } from '../limits.ts';
import {
  type ContributorFacts,
  type DeviceRow,
  type ImplementationOption,
  type IssueRow,
  knownIssue,
  numbersOf,
  OFFERS,
  type ParticipationRow,
  type PullOption,
  type ReleaseRow,
  type RepoRow,
  type RepoSummary,
  type StandingPull,
  standingOf,
  summaryOf,
  type TaskRow,
} from '../rows.ts';
import { offering, someProjects } from '../sample.ts';
import type { Db } from './db.ts';
import { isTheirs } from './known.ts';
import { isClosedTo, isNamedSomewhere } from './named.ts';
import {
  active,
  askerOfProject,
  idsOf,
  includes,
  isAbandoned,
  isAside,
  isForOthers,
  type Offer,
  onlyTests,
  type Search,
  triedBefore,
  WEEK,
  waitingForMaintainer,
  wantsStanding,
} from './rules.ts';
import { tasksOf } from './tasks.ts';

/** New work that could be started, project by project. */

interface Known {
  known: { spent: boolean } | null;
  taken?: boolean;
}

/** What is known about the issues and pull requests that the project offers now. */
export function listedIssues(db: Db, row: RepoRow): Map<number, IssueRow> {
  const { pulls } = standingOf(row);
  const labelled = [row.issues, row.plans, row.pulls].flatMap(numbersOf);
  return issueRows(db, row.key, [...labelled, ...pulls.map((pull) => pull.number)]);
}

export function issueRows(db: Db, repo: string, numbers: number[]): Map<number, IssueRow> {
  if (numbers.length === 0) return new Map();
  const known = db.all<IssueRow>(
    'SELECT * FROM issues WHERE repo = ? AND number IN (SELECT value FROM json_each(?))',
    repo,
    JSON.stringify(numbers),
  );
  return new Map(known.map((issue) => [issue.number, issue]));
}

/**
 * Checks without a label start with the pull request that waited longest. Limits for each project and each author keep
 * a stranger with many pull requests from using up the time of the volunteers.
 */
function standingOptions(
  db: Db,
  row: RepoRow,
  known: Map<number, IssueRow>,
  tasks: TaskRow[],
  now: number,
  only?: number,
): StandingPull[] {
  const { pulls } = standingOf(row);
  const { checks } = summaryOf(row)!;
  if (pulls.length === 0 || standingThisWeek(db, row.key, now) >= checks!.max_per_week) return [];
  const found: StandingPull[] = [];
  for (const pull of pulls) {
    const issue = known.get(pull.number);
    const possible =
      (only ?? pull.number) === pull.number &&
      wantsStanding(pull, issue, now) &&
      (pull.pushed_at ?? 0) <= now - LIMITS.standingQuietMs &&
      (issue?.look_at ?? 0) <= now &&
      !tasks.some((task) => task.issue === pull.number);
    if (possible && mayHaveStanding(db, pull.author, now)) found.push(pull);
    if (found.length >= LIMITS.pullReadsPerClaim) break;
  }
  return found;
}

export function standingThisWeek(db: Db, repo: string, now: number): number {
  return db.one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM standing_checks WHERE repo = ? AND started_at > ?',
    repo,
    now - WEEK,
  )!.n;
}

/** Counts all projects together, or somebody could open one pull request in each. */
export function mayHaveStanding(db: Db, author: string, now: number): boolean {
  const started = db.all<{ started_at: number; open: number | null }>(
    `SELECT s.started_at, t.open FROM standing_checks s LEFT JOIN tasks t ON t.id = s.task_id
     WHERE s.author = ?`,
    author,
  );
  const { atOnce, perWeek } = LIMITS.standingPerAuthor;
  return (
    started.filter((check) => check.open === 1).length < atOnce &&
    started.filter((check) => check.started_at > now - WEEK).length < perWeek
  );
}

export function repositoryRows(db: Db, keys: string[]): RepoRow[] {
  return db.all<RepoRow>(
    'SELECT * FROM repositories WHERE key IN (SELECT value FROM json_each(?)) AND blocked = 0',
    idsOf(keys),
  );
}

/** For projects whose rules depend on who contributes and how often. */
export function contributor(db: Db, deviceId: string, repo: string, except = ''): ContributorFacts {
  const now = db.clock();
  const device = db.one<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', deviceId);
  if (!device) throw new ApiError('unauthenticated', say('not_connected'));
  // Whoever opened it counts, because it is their name at GitHub.
  const rows = db.all<Pick<ReleaseRow, 'issued_at' | 'submitted_at'>>(
    `SELECT issued_at, submitted_at FROM releases
     WHERE owner = ? AND repo = ? AND task_id <> ? AND (submitted_at IS NOT NULL OR expires_at > ?)`,
    device.owner,
    repo,
    except,
    now,
  );
  return { login: device.login, pull_requests: rows.map((row) => row.submitted_at ?? row.issued_at) };
}

/**
 * Projects that may have something, in random order: the ones that were asked for, or a few of all. Whoever wants to
 * work where only some people may has to ask for that project, see `reviewOptions`.
 */
function projectsFor(
  db: Db,
  { keys, pool, person, enough, now }: Search,
  offers: number[],
  profiles: TestProfile[] | null,
): RepoRow[] {
  const isFine = (row: RepoRow): boolean => !enough.has(askerOfProject(row));
  if (keys.length > 0)
    return inRandomTurn(repositoryRows(db, keys), askerOfProject).filter(
      (row) => row.quiet_until <= now && row.summary !== null && !isClosedTo(db, row, person) && isFine(row),
    );
  const some = (without: string[]): RepoRow[] =>
    someProjects(
      db.sql,
      pool,
      offers,
      LIMITS.projectsPerClaim,
      `r.quiet_until <= ? AND json_extract(r.summary, '$.only') IS NULL AND (? IS NULL
         OR json_extract(r.summary, '$.test_profile') IN (SELECT value FROM json_each(?)))
         AND substr(r.key, 1, instr(r.key, '/') - 1) NOT IN (SELECT value FROM json_each(?))`,
      now,
      profiles && 1,
      JSON.stringify(profiles),
      JSON.stringify(without),
    ).filter(isFine);
  const enoughToday = db.started.above(LIMITS.perProjectOwner, now);
  const others = some(enoughToday);
  return others.length > 0 || enoughToday.length === 0 ? others : some([]);
}

/** What anybody could start in this project. Notes it, so that claims for any project skip those with nothing. */
export function offerIn(db: Db, row: RepoRow, now: number): Offer {
  const offer: Offer = { issues: [], pulls: [], plans: [], full: false };
  const summary = summaryOf(row);
  const tasks = summary ? tasksOf(db, row.key, now) : [];
  const known = summary ? listedIssues(db, row) : new Map<number, IssueRow>();
  const { key: repo, owner, name, asked_by, asked_by_account } = row;
  if (summary?.checks) offer.pulls = pullsIn(db, row, tasks, known, now);
  if (summary && row.accepting === 1) {
    const taken = new Set(tasks.filter((task) => !isAbandoned(task)).map((task) => task.issue));
    const free = (list: string): ImplementationOption[] =>
      numbersOf(list)
        .filter((issue) => !taken.has(issue) && !isAside(known.get(issue), now))
        .map((issue) => ({
          ...{ repo, owner, name, issue, asked_by, asked_by_account, known: knownIssue(known.get(issue)) },
          taken: summary.taken?.includes(issue) ?? false,
        }));
    if (summary.types.length > 0) offer.issues = free(row.issues);
    if (offer.issues.length > 0) offer.full = fullness(db, repo, summary, tasks, now);
    if (offer.full) offer.issues = [];
    if (summary.plans && active(tasks, 'plan') < summary.plans.max_active) offer.plans = free(row.plans);
  }
  const offers =
    (offer.issues.length > 0 ? OFFERS.issues : 0) +
    (offer.pulls.length > 0 ? OFFERS.pulls : 0) +
    (offer.plans.length > 0 ? OFFERS.plans : 0) +
    (summary?.condition ? OFFERS.by_licence : 0);
  db.sql.exec(
    'UPDATE repositories SET offers = ?1 WHERE key = ?2 AND blocked = 0 AND offers <> ?1',
    offers,
    repo,
  );
  return offer;
}

/** Pull requests that somebody could have a look at now. `only`: this one, also when others without a label come first. */
function pullsIn(
  db: Db,
  row: RepoRow,
  tasks: TaskRow[],
  known: Map<number, IssueRow>,
  now: number,
  only?: number,
): PullOption[] {
  if (checksAreFull(row, tasks)) return [];
  const { key: repo, owner, name, asked_by } = row;
  const labels = new Set(numbersOf(row.pulls));
  const standing = new Map(
    standingOptions(db, row, known, tasks, now, only).map((pull) => [
      pull.number,
      { ...pull, since: Math.max(pull.created_at, pull.pushed_at ?? 0, row.since) },
    ]),
  );
  return [...new Set([...labels, ...standing.keys()])].flatMap((number) => {
    const pull = known.get(number);
    if ((only ?? number) !== number || (pull && pull.look_at > now)) return [];
    if (tasks.some((task) => task.issue === number)) return [];
    return [
      {
        ...{ repo, owner, name, number, asked_by, labelled: labels.has(number) },
        known: pull ? { ...knownIssue(pull)!, head_commit: pull.head_commit } : null,
        standing: standing.get(number) ?? null,
      },
    ];
  });
}

const checksAreFull = (row: RepoRow, tasks: TaskRow[]): boolean =>
  active(tasks, 'pull_request') >= (summaryOf(row)?.checks?.max_active ?? 0);

/**
 * What somebody of the project may want to check themselves although nobody has read it. The label says that the project
 * wants this one. Whose turn it is among those without a label is nothing that a stranger decides. `full`: there are so
 * many checks already that this one has to wait.
 */
export function pullsToFinish(
  db: Db,
  person: Pick<DeviceRow, 'login' | 'owner'>,
  keys: string[],
  only: number | undefined,
  now: number,
): { options: PullOption[]; full: boolean } {
  const options: PullOption[] = [];
  let full = false;
  for (const row of repositoryRows(db, keys)) {
    if (row.quiet_until > now || row.summary === null) continue;
    const tasks = tasksOf(db, row.key, now);
    const theirs = isTheirs(db, row, person) || isNamedSomewhere(db, [row.key], person);
    const found = pullsIn(db, row, tasks, listedIssues(db, row), now, only);
    options.push(...found.filter(({ labelled }) => labelled || theirs));
    full ||=
      only !== undefined &&
      [...numbersOf(row.pulls), ...standingOf(row).pulls.map(({ number }) => number)].includes(only) &&
      !tasks.some(({ issue }) => issue === only) &&
      checksAreFull(row, tasks);
  }
  // Labels that were used up before cost a look at GitHub that mostly finds nothing.
  options.sort((a, b) => Number(!isUnused(a)) - Number(!isUnused(b)));
  return { options: options.slice(0, LIMITS.pullReadsPerClaim), full };
}

/** Whether nothing new may start in this project now. */
export function fullness(
  db: Db,
  repo: string,
  limits: Pick<RepoSummary, 'max_active' | 'weekly_cap' | 'max_open'>,
  tasks: TaskRow[],
  now: number,
): boolean {
  if (active(tasks, 'change') >= limits.max_active) return true;
  const waiting = waitingForMaintainer(tasks);
  if (limits.max_open !== null && waiting.length >= limits.max_open) return true;
  // Pull requests that were opened, may be opened right now, or are ready and wait for their turn.
  const ready = tasks.filter((task) => task.state === 'qualified').length;
  return limits.weekly_cap !== null && releasesThisWeek(db, repo, now) + ready >= limits.weekly_cap;
}

/** Pull requests that wait for a check this device could take part in. */
export function pullOptions(
  db: Db,
  search: Search,
  request: Pick<ClaimRequest, 'roles' | 'profiles'>,
  offerOf: (row: RepoRow) => Offer,
): PullOption[] {
  const profiles = onlyTests(request);
  const found: PullOption[] = [];
  for (const row of projectsFor(db, search, offering(OFFERS.pulls), profiles)) {
    const { test_profile } = summaryOf(row)!;
    if (!profiles || includes(profiles, test_profile)) found.push(...shuffled(offerOf(row).pulls));
    if (found.filter((option) => !option.known?.spent).length >= LIMITS.choices) break;
  }
  // Labels first, then the ones that waited longest, and labels that were used up before only when there is time.
  const labelled = found.filter((option) => option.labelled);
  const others = found.filter((option) => !option.labelled);
  const oldestFirst = (theirs: PullOption[]) =>
    theirs.sort((a, b) => a.standing!.created_at - b.standing!.created_at);
  return [
    ...inTurn(labelled.filter(isUnused), askerOf),
    ...inTurn(others, askerOf, oldestFirst),
    ...inTurn(
      labelled.filter((option) => !isUnused(option)),
      askerOf,
    ),
  ].slice(0, LIMITS.pullReadsPerClaim);
}

export function implementationOptions(
  db: Db,
  search: Search,
  history: ParticipationRow[],
  request: Pick<ClaimRequest, 'plans' | 'alone'>,
  offerOf: (row: RepoRow) => Offer,
): { options: ImplementationOption[]; full: boolean; absent: boolean } {
  const { person } = search;
  const untried = ({ repo, issue, known, asked_by, asked_by_account }: ImplementationOption): boolean =>
    !known ||
    (!triedBefore(history, repo, issue, known.epoch) &&
      (search.known ||
        !isForOthers(known, search.now) ||
        isTheirs(db, { key: repo, asked_by, asked_by_account }, person)));
  let full = false;
  let absent = false;
  const found: ImplementationOption[] = [];
  for (const row of projectsFor(db, search, offering(OFFERS.issues), null)) {
    if (row.accepting === 0) continue;
    const offer = offerOf(row);
    full ||= offer.full;
    const possible = offer.issues.filter(untried);
    if (request.alone && summaryOf(row)!.needs_person) {
      absent ||= possible.length > 0;
      continue;
    }
    // A few of each project, so that one with many issues does not get everybody.
    found.push(
      ...newFirst(possible).slice(0, search.keys.length > 0 ? LIMITS.choices : LIMITS.issueReadsPerClaim),
    );
    if (found.filter(isUnused).length >= LIMITS.choices) break;
  }
  if (!request.plans) return { options: newFirst(found), full, absent };
  // Few people agree to write plans, so one of those comes first. For them any device will do, because nothing is run.
  const plans = projectsFor(db, search, offering(OFFERS.plans), null).flatMap((row) =>
    row.accepting === 1 ? offerOf(row).plans.filter(untried) : [],
  );
  const [first, ...others] = newFirst(plans);
  const options =
    first && !first.known?.spent
      ? [first, ...newFirst([...found, ...others])]
      : newFirst([...found, ...plans]);
  return { options, full, absent };
}

export function releasesThisWeek(db: Db, repo: string, now: number, except = ''): number {
  return db.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM releases WHERE repo = ? AND task_id <> ?
       AND CASE WHEN submitted_at IS NULL THEN expires_at > ? ELSE submitted_at > ? END`,
    repo,
    except,
    now,
    now - LIMITS.submissionWindowMs,
  )!.n;
}

/**
 * Used ones come last: they need a GitHub read just to see whether the maintainer approved them again. Before them come
 * the ones that somebody else seems to be working on.
 */
function newFirst<T extends Asked & Known>(options: T[]): T[] {
  const used = options.filter(({ known }) => known?.spent);
  const taken = options.filter((option) => !isUnused(option) && !option.known?.spent);
  return [options.filter(isUnused), taken, used].flatMap((some) => inTurn(some, askerOf, shuffled));
}

const isUnused = ({ known, taken }: Known): boolean => known?.spent !== true && taken !== true;
