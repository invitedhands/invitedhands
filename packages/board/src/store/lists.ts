import {
  ACTIVE_STATES,
  endsInReport,
  type GateCheck,
  type ResultList,
  type Said,
  say,
  sentenceOf,
  type WentBack,
} from '@invitedhands/protocol';
import { DAY, GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import {
  comparePlaces,
  cursorOf,
  fullHour,
  listText,
  notesIn,
  PAGE,
  type Place,
  PREVIEWS,
  PUSHED_OVER,
  RANKS,
  type ResultEntry,
  type ResultPage,
} from '../results.ts';
import { wentBack } from '../rounds.ts';
import {
  type Asker,
  type Caller,
  type IssueRow,
  numbersOf,
  type PeopleHere,
  type PrivateNoteRow,
  type RepoRow,
  type ReportRow,
  type StoredRefusal,
  standingOf,
  summaryOf,
  type TaskRow,
} from '../rows.ts';
import { callerOf, countUpstream } from './caller.ts';
import { type Db, repoRow } from './db.ts';
import { namesThatDoNotCount } from './named.ts';
import { listedIssues } from './offers.ts';
import { mayReadToOpen } from './openings.ts';
import { allRounds, endsWithoutAnswer } from './rounds.ts';
import {
  checked,
  type Gone,
  hasWaited,
  idsOf,
  isAbandoned,
  isReading,
  notAccepted,
  type Seats,
} from './rules.ts';
import { isForKnown, seatsOf } from './seats.ts';
import { issueRow, openTaskOf, releaseOf, taskById, tasksOf } from './tasks.ts';

/** What the maintainer and everybody else can read. */

const IS_PREVIEW = `e.withdrawn IS NULL AND e.whole = 1
  AND json_extract(d.envelope, '$.policy.submission.mode') = 'preview'`;

const CERTIFIED: ReadonlySet<string> = new Set([
  'qualified',
  'release_authorized',
  'submitted',
  'merged',
  'closed',
]);

export interface PrivateAnswer extends Asker {
  found: PrivateNoteRow[];
  /** Unread ones that did not fit. They come first as soon as somebody has read these. */
  more: number;
  /** Null when everybody may help there. */
  people: PeopleHere | null;
  /** Names in the policy that do not count, because nobody has them, or not the account that had them at first. */
  names: { login: string; account: 'none' | 'another' }[];
}

const numbersIn = ({ issues, pulls }: RepoRow): number[] => [issues, pulls].flatMap(numbersOf);

/** How many of the people on the list of a project have added it. A number and no names: they may not want to be asked. */
function peopleOf(db: Db, row: RepoRow): PeopleHere | null {
  const only = summaryOf(row)?.only;
  if (!only) return null;
  const { joined } = db.one<{ joined: number }>(
    `SELECT COUNT(DISTINCT j.owner) AS joined FROM joined j JOIN devices d ON d.owner = j.owner
     WHERE j.repo = ? AND d.revoked_at IS NULL AND LOWER(d.login) IN (SELECT value FROM json_each(?))`,
    row.key,
    JSON.stringify(only),
  )!;
  return { listed: only.length, joined };
}

/**
 * What reviewers left for the maintainer alone, the newest first, and who asks. Null when there is nothing. A stopped or
 * blocked project hides nothing from them. The service still has to find out at GitHub whether this person may read it.
 */
export function privateNotes(db: Db, caller: Caller, repo: string): PrivateAnswer | null {
  return db.tx((now) => {
    const { owner, login } = callerOf(db, caller, now);
    const row = repoRow(db, repo);
    // The oldest that nobody has read come first, because they are deleted first.
    const found = db.all<PrivateNoteRow>(
      `SELECT * FROM private_notes WHERE repo = ?
       ORDER BY read_at IS NOT NULL, CASE WHEN read_at IS NULL THEN at ELSE -at END LIMIT ?`,
      repo,
      PAGE,
    );
    const { unread } = db.one<{ unread: number }>(
      'SELECT COUNT(*) AS unread FROM private_notes WHERE repo = ? AND read_at IS NULL',
      repo,
    )!;
    const people = row && peopleOf(db, row);
    const names = namesThatDoNotCount(db, repo);
    if (!row || (found.length === 0 && !people && names.length === 0)) return null;
    countUpstream(db, owner, now, GITHUB_REQUESTS.say);
    // Whoever put a label on may read it, so the wanted ones are looked at as well.
    const about = [...found.map((note) => note.goal), ...numbersIn(row)];
    return {
      found: found.sort((a, b) => b.at - a.at),
      more: Math.max(0, unread - PAGE),
      people,
      names,
      about: [...new Set(about)],
      by: { owner, login },
      project_id: row.project_id,
    };
  });
}

/** Somebody with a say in the project has read these, and only these. */
export function noteRead(
  db: Db,
  repo: string,
  notes: Pick<PrivateNoteRow, 'goal' | 'at' | 'device_id' | 'read_at'>[],
): void {
  const fresh = notes.filter(({ read_at }) => read_at === null);
  if (fresh.length === 0) return;
  db.sql.exec(
    `UPDATE private_notes SET read_at = ? WHERE repo = ? AND read_at IS NULL AND (goal, at, device_id) IN
       (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?))`,
    db.clock(),
    repo,
    JSON.stringify(fresh.map(({ goal, at, device_id }) => [goal, at, device_id])),
  );
}

/** The report about one commit of a pull request, or what is known about why there is none. */
export function report(
  db: Db,
  repo: string,
  number: number,
  commit: string,
): { body: string } | Gone | { none: Said } {
  const found = db.one<{ withdrawn: string | null; body: string }>(
    `SELECT e.withdrawn, e.body FROM reports r
     JOIN evidence e ON e.candidate_digest = r.candidate_digest AND e.task_id = r.task_id
     WHERE r.repo = ? AND r.pull = ? AND r.head_commit = ?`,
    repo,
    number,
    commit,
  );
  if (found)
    return found.withdrawn === null
      ? { body: found.body }
      : { withdrawn: say('result_withdrawn'), why: found.withdrawn };
  const known = JSON.parse(issueRow(db, repo, number)?.refusal ?? 'null') as StoredRefusal | null;
  const reading = known?.noted && isReading(known.again_at!, db.clock());
  return { none: known && !reading ? known.reason : say('no_report') };
}

/**
 * One page of what waits for the maintainer of this project, after `after`. Null when the project is not registered.
 * `mayAsk`: whether the caller could look at GitHub first.
 */
export function results(db: Db, repo: string, after: Place | null, mayAsk: boolean): ResultPage | null {
  return db.tx((now) => {
    const row = repoRow(db, repo);
    if (row && row.stopped_at !== null) throw notAccepted(row);
    if (!row || row.blocked === 1) return null;
    const tasks = tasksOf(db, repo, now);
    const mine = tasks.filter((task) => task.state === 'submitted');
    const seats = seatsOf(db, tasks, now);
    const missing = lastOnes(tasks, seats);
    const from = after ?? { rank: -1, at: 0, number: 0 };
    const reports = db.all<ReportRow>(
      `SELECT * FROM reports INDEXED BY reports_list
       WHERE repo = ? AND listed = 1 AND (rank, decided_at, pull) > (?, ?, ?)
       ORDER BY rank, decided_at, pull LIMIT ?`,
      repo,
      from.rank,
      from.at,
      from.number,
      PAGE + 1,
    );
    const found = [
      ...contributionsOf(db, repo, mine),
      ...tasks
        .filter((task) => task.type === 'pull_request' && ACTIVE_STATES.has(task.state))
        .map((task) => inProgress(task, wantedIn(task, missing.get(task), now))),
    ].filter((entry) => comparePlaces(entry, from) > 0);
    const all = [...found, ...reports.map(checked)].sort(comparePlaces);
    const entries = all.slice(0, PAGE);
    const summary = summaryOf(row);
    const numbers = [...mine.map((task) => task.pull_request!), ...entries.map((entry) => entry.number)];
    const known = after ? new Map<number, IssueRow>() : listedIssues(db, row);
    const refused = after ? [] : unavailableIn(db, row, tasks, known, missing, now);
    const previews = after ? [] : previewsIn(db, tasks);
    return {
      repository: { owner: row.owner, name: row.name },
      open_pull_requests: { now: mine.length, limit: summary?.max_open ?? 0 },
      entries,
      // Once is enough, and here nobody can miss it.
      about_goals: after
        ? []
        : db.all(
            `SELECT goal, part, MAX(at) AS at FROM private_notes
             WHERE repo = ? AND part <> goal AND objects = 1 GROUP BY goal ORDER BY at DESC LIMIT ?`,
            repo,
            PAGE,
          ),
      went_back: after ? [] : wentBackIn(db, tasks, known),
      under_way: after ? [] : underWayIn(tasks),
      open_checks: after ? [] : openChecksIn(tasks, known, seatsOf(db, tasks, now, false)),
      refused: refused.slice(0, PAGE),
      previews: previews.slice(0, PREVIEWS),
      left_out: {
        refused: Math.max(0, refused.length - PAGE),
        previews: Math.max(0, previews.length - PREVIEWS),
      },
      more_open: !after && summary?.more_open === true,
      next: all.length > PAGE ? entries.at(-1)! : null,
      ask: mayAsk && mayAskGitHub(db, repo, after, now) ? [...new Set(numbers)].slice(0, PAGE) : [],
    };
  });
}

/** Whom a change waits for, when not everybody will do. `known`: nobody who is new here. */
type Rare = 'test_run' | 'final' | 'security' | 'known';

/** Work that only waits for somebody who can run the tests, has the last look, was named for it, or is known here. */
function lastOnes(tasks: TaskRow[], seats: Map<string, Seats>): Map<TaskRow, Rare> {
  return new Map(
    tasks.flatMap((task): [TaskRow, Rare][] => {
      const { free = [], secured = false } = seats.get(task.id) ?? {};
      const [first, ...others] = free;
      if (secured && first && free.every(({ role }) => role === 'security')) return [[task, 'security']];
      if (
        (first?.role === 'test_run' || first?.role === 'final') &&
        others.every(({ role }) => role === first.role)
      )
        return [[task, first.role]];
      return isForKnown(seats.get(task.id)) ? [[task, 'known']] : [];
    }),
  );
}

/**
 * What the maintainer asked for and nobody can take now, as it was when a volunteer last asked for it. What they have
 * to do something about comes first.
 */
function unavailableIn(
  db: Db,
  row: RepoRow,
  tasks: TaskRow[],
  known: ReadonlyMap<number, IssueRow>,
  missing: Map<TaskRow, Rare>,
  now: number,
): ResultList['refused'] {
  const { pulls } = standingOf(row);
  const kinds = new Set([...numbersOf(row.pulls), ...pulls.map(({ number }) => number)]);
  const busy = new Set(tasks.filter((task) => !isAbandoned(task)).map(({ issue }) => issue));
  const found = [...known.values()].flatMap(({ number, title, refusal, approval, plan_task, put_aside }) => {
    // With a plan there, the label has done its work. What was put aside stands under `went_back`, and says more there.
    if (refusal === null || put_aside !== null || (plan_task !== null && approval.startsWith('plan ')))
      return [];
    const { reason, again_at, noted, looked_at = null } = JSON.parse(refusal) as StoredRefusal;
    if (busy.has(number)) return [];
    if (noted && isReading(again_at!, now)) return [];
    const kind = kinds.has(number) ? ('pull_request' as const) : ('issue' as const);
    return { kind, number, title, reason, again_at: again_at && Math.max(again_at, now), looked_at };
  });
  const failing = db
    .all<{ number: number }>(
      `SELECT DISTINCT g.number FROM given_back g JOIN issues i ON i.repo = g.repo AND i.number = g.number
     WHERE g.repo = ? AND g.epoch = i.epoch AND i.spent = 0 AND g.reason = 'tests_do_not_work'`,
      row.key,
    )
    .map(({ number }) => number);
  for (const number of failing) {
    if (found.some((entry) => entry.number === number)) continue;
    const kind = kinds.has(number) ? ('pull_request' as const) : ('issue' as const);
    const title = known.get(number)?.title ?? null;
    found.push({ kind, number, title, reason: say('tests_did_not_work'), again_at: null, looked_at: null });
  }
  for (const [task, role] of missing) {
    // Only the maintainer can do something about the last look. What others can do stands under `open_checks`.
    if (task.type === 'pull_request' || role !== 'final') continue;
    const title = known.get(task.issue)?.title ?? null;
    const reason = say('waits_for_final_check');
    found.push({ kind: 'issue', number: task.issue, title, reason, again_at: null, looked_at: null });
  }
  if (summaryOf(row)?.types.length === 0)
    for (const number of numbersOf(row.issues))
      found.push({
        kind: 'issue',
        number,
        title: known.get(number)?.title ?? null,
        reason: say('work_not_asked'),
        again_at: null,
        looked_at: row.checked_at,
      });
  return found.sort((a, b) => (a.again_at ?? 0) - (b.again_at ?? 0) || a.number - b.number);
}

/** Only the numbers, also when nobody works on it at this moment: when somebody's computer was on is not for a list. */
const underWayIn = (tasks: TaskRow[]): number[] =>
  tasks
    .filter(({ type }) => type !== 'plan' && type !== 'pull_request')
    .filter((task) => !isAbandoned(task) && task.state !== 'submitted')
    .map(({ issue }) => issue)
    .sort((a, b) => a - b)
    .slice(0, PAGE);

const STAGES: readonly WentBack['state'][] = ['asks_project', 'put_aside', 'writing', 'reviewing'];

/** Changes that came back from their reviews: first those that wait for a word from the project, or got none in time. */
function wentBackIn(db: Db, tasks: TaskRow[], known: ReadonlyMap<number, IssueRow>): WentBack[] {
  const going = tasks.filter(
    ({ type, state }) =>
      type !== 'plan' && ['changes_requested', 'implementing', 'independent_review'].includes(state),
  );
  const rounds = allRounds(db, going);
  const open = going.flatMap((task): WentBack[] => {
    const found = rounds.get(task.id);
    if (!found) return [];
    const writing = task.state === 'independent_review' ? 'reviewing' : 'writing';
    return [
      wentBack(found, {
        issue: task.issue,
        title: known.get(task.issue)?.title ?? null,
        state: task.asked_at === null ? writing : 'asks_project',
        since: task.stepped_at,
        put_aside_at: endsWithoutAnswer(task),
      }),
    ];
  });
  // Until somebody approves the issue again, or takes the label away.
  const aside = [...known.values()].flatMap(({ put_aside }) =>
    put_aside === null ? [] : [JSON.parse(put_aside) as WentBack],
  );
  return [...open, ...aside]
    .sort(
      (a, b) => STAGES.indexOf(a.state) - STAGES.indexOf(b.state) || a.since - b.since || a.issue - b.issue,
    )
    .slice(0, PAGE);
}

/**
 * Changes on which nobody works right now although checks are missing, the longest wait first. The people of the project
 * can do them after some days, and before that they see how long it takes. Plans are read by volunteers only.
 */
function openChecksIn(
  tasks: TaskRow[],
  known: ReadonlyMap<number, IssueRow>,
  seats: Map<string, Seats>,
): NonNullable<ResultList['open_checks']> {
  return tasks
    .flatMap((task) => {
      const { open = [], busy = true, last = false, secured = false } = seats.get(task.id) ?? {};
      if (task.type === 'plan' || busy || last || open.length === 0) return [];
      const named = secured && open.some(({ role }) => role === 'security');
      return [
        {
          kind: task.type === 'pull_request' ? ('pull_request' as const) : ('issue' as const),
          number: task.issue,
          title: task.title ?? known.get(task.issue)?.title ?? null,
          missing: open.map(({ role }) => role),
          since: fullHour(waitsSince(task)),
          yours_from: task.own_from,
          ...(named && { named: true as const }),
        },
      ];
    })
    .sort((a, b) => a.since - b.since || a.number - b.number)
    .slice(0, PAGE);
}

/** Of a pull request that nobody read for days, the whole time. Later only since the last seat was free again. */
const waitsSince = ({ seats_since, created_at, open_since }: TaskRow): number =>
  open_since !== null && seats_since === created_at ? open_since : seats_since;

/** Anybody can ask for a page, so each is compared with GitHub only now and then, and not too many of them. */
function mayAskGitHub(db: Db, repo: string, after: Place | null, now: number): boolean {
  const page = `${repo} ${after ? cursorOf(after) : ''}`;
  if (now - (db.pages.get(page) ?? 0) < LIMITS.statesEveryMs.least) return false;
  if (!db.publicUpstream.take('everybody', now)) return false;
  db.pages.set(page, now);
  return true;
}

/** What is finished in a project that only wants previews. Without this nobody would ever see it. */
function previewsIn(db: Db, tasks: TaskRow[]): ResultPage['previews'] {
  const ready = tasks.filter((task) => task.state === 'qualified');
  if (ready.length === 0) return [];
  return db
    .all<{ issue: number; title: string; checks: string; at: number }>(
      `SELECT t.issue, json_extract(d.envelope, '$.untrusted.title') AS title, d.checks, e.decided_at AS at
     FROM json_each(?) CROSS JOIN tasks t ON t.id = value CROSS JOIN documents d ON d.task_id = t.id
       CROSS JOIN evidence e ON e.candidate_digest = t.candidate_digest AND e.task_id = t.id
     WHERE ${IS_PREVIEW} ORDER BY at DESC, t.issue`,
      idsOf(ready.map((task) => task.id)),
    )
    .map(({ issue, title, checks, at }) => {
      const notes = notesIn(JSON.parse(checks) as GateCheck[]);
      return { issue, title: listText(title), notes, at };
    });
}

/** The evidence of one of them. It names people and has a code, so whoever asks gets only a part of it. */
export function preview(db: Db, repo: string, issue: number): string | null {
  return db.tx(() => {
    const task = openTaskOf(db, repo, issue);
    if (task?.state !== 'qualified') return null;
    const found = db.one<{ body: string }>(
      `SELECT e.body FROM evidence e CROSS JOIN documents d ON d.task_id = e.task_id
       WHERE e.candidate_digest = ? AND e.task_id = ? AND ${IS_PREVIEW}`,
      task.candidate_digest,
      task.id,
    );
    return found?.body ?? null;
  });
}

function contributionsOf(db: Db, repo: string, tasks: TaskRow[]): ResultEntry[] {
  if (tasks.length === 0) return [];
  const evidence = db.all<{ task_id: string; decided_at: number; withdrawn: string | null }>(
    `SELECT task_id, decided_at, withdrawn FROM evidence
     WHERE candidate_digest IN (SELECT value FROM json_each(?)) AND repo = ?`,
    idsOf(tasks.map((task) => task.candidate_digest!)),
    repo,
  );
  const checks = new Map(
    db
      .all<{ task_id: string; checks: string }>(
        'SELECT task_id, checks FROM documents WHERE task_id IN (SELECT value FROM json_each(?))',
        idsOf(tasks.map((task) => task.id)),
      )
      .map((row) => [row.task_id, JSON.parse(row.checks) as GateCheck[]]),
  );
  return tasks.map((task) => {
    const found = evidence.find((row) => row.task_id === task.id);
    const withdrawn = found?.withdrawn ?? null;
    const outdated = task.pushed === 1;
    return {
      kind: 'contribution',
      rank: withdrawn !== null ? RANKS.objections : outdated ? RANKS.outdated : RANKS.verified,
      at: fullHour(found?.decided_at ?? task.submitted_at!),
      number: task.pull_request!,
      title: task.title,
      head_commit: task.head_commit,
      reason: withdrawn ?? (outdated ? PUSHED_OVER : null),
      notes: notesIn(checks.get(task.id) ?? []),
      // The gate asked for it, unless the maintainer leaves the tests to the project.
      tests_run:
        withdrawn !== null || outdated || task.profile === 'docs-only' ? null : task.profile !== null,
      candidate: task.candidate_digest,
    };
  });
}

/**
 * What a verification code stands for: the full bundle, or the reason why it no longer stands for anything. The
 * same change can have been checked in a copy of the repository too, and a reviewer could even finish that copy
 * first. So whoever knows the repository should name it; otherwise the first decision counts. `reader` is the
 * device that asks, if it signed its request.
 */
export function evidence(
  db: Db,
  candidate: string,
  repo: string | null,
  reader: string | null,
): { body: string } | Gone | null {
  const rows = db
    .all<{ task_id: string; open: number; withdrawn: string | null; body: string }>(
      `SELECT task_id, open, withdrawn, body FROM evidence
     WHERE candidate_digest = ?1 AND (?2 IS NULL OR repo = ?2) ORDER BY decided_at`,
      candidate,
      repo,
    )
    .map((row) => ({ ...row, task: taskById(db, row.task_id) }))
    .filter(
      ({ open, task }) =>
        open === 1 ||
        // A report is found by its issue or pull request.
        (task &&
          !endsInReport(task.type) &&
          (releaseOf(db, task) ||
            (reader && (task.implementer_device === reader || mayReadToOpen(db, task.id, reader))))),
    );
  // The task of a merged pull request is deleted at some point. Its certificate stays.
  const counts = rows.find((row) => row.withdrawn === null && (!row.task || CERTIFIED.has(row.task.state)));
  if (counts) return { body: counts.body };
  const [first] = rows;
  if (!first) return null;
  return first.withdrawn === null
    ? { withdrawn: say('work_stopped'), why: '' }
    : { withdrawn: say('result_withdrawn'), why: first.withdrawn };
}

const inProgress = (
  { created_at, issue, title, head_commit }: TaskRow,
  reason: string | null,
): ResultEntry => ({
  kind: 'check',
  rank: RANKS.in_progress,
  at: fullHour(created_at),
  number: issue,
  title,
  head_commit,
  reason,
  notes: [],
  tests_run: null,
  candidate: null,
});

/** What the check of a pull request waits for, when only this is missing. */
function wantedIn(task: TaskRow, missing: Rare | undefined, now: number): string | null {
  if (missing === 'final')
    return 'Others checked it. It waits for the final check by somebody on your list of trusted reviewers.';
  if (missing === 'security')
    return 'It waits for the security review by somebody whom your policy names for it. Nobody else can do that one.';
  // Few volunteers can run foreign code, so after a day the maintainer should know what else is possible.
  if (missing === 'test_run')
    return now - task.seats_since > DAY
      ? sentenceOf(say('waits_long_for_tests'))
      : 'It waits for a volunteer who can run your tests.';
  return missing === 'known' && hasWaited(task, now) ? sentenceOf(say('waits_for_known_reviewer')) : null;
}
