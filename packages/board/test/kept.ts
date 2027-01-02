import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LONGEST_CLAIM_MS } from '@invitedhands/protocol';
import type { SqlDriver } from '../src/driver.ts';
import { DAY, LIMITS, RETENTION } from '../src/limits.ts';

/** What the board keeps, compared with the page that tells people about it. */

const PAGE = 'docs/guides/what-the-board-keeps.md';

interface Kept {
  /** Every column that this row of the page is about, as `table: column column`. After a `/`: one field in it. */
  columns: string[];
  /** The times that the row has to name. */
  times?: number[];
}

const HANDED_IN = [RETENTION.discardedMs, RETENTION.submittedMs];

/** By the words in bold type with which the row begins. */
export const KEPT: Record<string, Kept> = {
  'Your computer.': {
    columns: [
      'devices: device_id public_key owner login standing enrolled_at revoked_at gist gist_version seen',
    ],
    times: [RETENTION.idleMs],
  },
  'Since when you are known here.': { columns: ['known: owner since'] },
  'Where you helped while you were new.': {
    columns: ['helped: owner place at repo'],
    times: [RETENTION.helpedMs],
  },
  'Projects you asked to work for.': { columns: ['joined: repo owner at'], times: [LONGEST_CLAIM_MS] },
  'That you asked for a review.': { columns: ['asked: owner at known spot request'], times: [DAY] },
  'Reviews that were drawn for you.': { columns: ['drawn: task_id seat owner at how'] },
  'What your computer did.': {
    columns: ['audit: device_id at n event task_id'],
    times: [RETENTION.auditMs],
  },
  'Blocked accounts.': { columns: ['blocked_owners: owner login blocked_at'] },
  'Dangerous versions.': { columns: ['caught: owner task_id revision at'], times: [LIMITS.keptOut.withinMs] },
  'No work for a while.': {
    columns: ['kept_out: owner login since until times'],
    times: [LIMITS.keptOut.firstMs, LIMITS.keptOut.againMs, RETENTION.keptOutMs],
  },
  'Nothing to write for a while.': {
    columns: ['left_in_review: owner until'],
    times: [LIMITS.leftInReviewMs],
  },

  'The job you have now.': {
    columns: [
      'leases: task_id seat id role device_id owner fence granted_at expires_at assigned provider familiar',
    ],
  },
  'Which jobs you had.': {
    columns: [
      'participation: owner task_id revision role repo issue epoch granted_at outcome ended_at author type apart',
      'participation_before: owner task_id revision role repo issue epoch granted_at outcome ended_at type apart n',
    ],
    times: [LIMITS.sameAuthorMs, RETENTION.planPeopleMs],
  },
  'Changes that you wrote.': {
    columns: ['candidates: task_id revision digest registered_at changeset outline static_checks moved'],
    times: HANDED_IN,
  },
  'Your signed reviews.': {
    columns: [
      'attestations: task_id lease_id revision seat role device_id owner fills objects withheld assigned provider',
      'attestations: received_at envelope nonce familiar',
    ],
    times: HANDED_IN,
  },
  'The job itself.': {
    columns: [
      'tasks: id repo issue epoch type state open version fence revision implementer_device implementer_owner',
      'tasks: task_digest candidate_digest reviews extra_reviews set_aside left_objections unanswered overlap profile',
      'tasks: tests_first evaluate checked_at simulated evidence_digest pull_request created_at submitted_at closed_at',
      'tasks: head_commit seats_since open_since draw_at title pushed by_licence part_of built_by author_is newcomer_left own_from',
      'tasks: stepped_at decide_at asked_at only_writer',
      'documents: task_id checks feedback confirmations envelope to_check',
    ],
    times: HANDED_IN,
  },
  'Changes that went back.': { columns: ['rounds: task_id body', 'tasks: writers left_out'] },
  'The permission to open a pull request.': {
    columns: [
      'releases: repo task_id branch base_branch issued_at expires_at submitted_at envelope owner device_id',
    ],
  },
  'Whose turn it was to open a pull request for somebody else.': {
    columns: ['openings: task_id owner device_id at until closed_at passed_on returned'],
    times: [LIMITS.openings.closedMs],
  },
  'Why you gave a job back.': {
    columns: ['given_back: repo number owner epoch at reason author about_project settled seen'],
    times: [RETENTION.givenBackMs],
  },
  'What you told only the maintainer.': {
    columns: ['private_notes: repo goal at device_id part objects said read_at'],
    times: [RETENTION.privateNotesMs],
  },
  'Public evidence.': {
    columns: ['evidence: candidate_digest task_id repo decided_at open whole withdrawn body writer'],
    times: [RETENTION.submittedMs],
  },
  'Who opened a pull request for somebody else.': {
    columns: ['evidence: body/opened_by opener'],
    times: [RETENTION.submittedMs],
  },
  'The public record.': {
    columns: [
      'record_entries: day leaf',
      'record_late: leaf at',
      'record_lines: number day digest envelope groups secret',
    ],
  },

  'Names in the file of a project.': {
    columns: [
      'named: repo login account present looked_at',
      'named_lists: repo people',
      'tasks: trusted security_by invited',
      'repositories: summary',
    ],
  },
  'Who put the label on.': {
    columns: ['repositories: asked_by asked_by_account', 'tasks: asked_by asked_by_account'],
  },
  'Who helped a new project first.': { columns: ['repositories: helpers'] },

  'Who wants to do an issue themselves.': {
    columns: ['spoken_for: repo number login since'],
    times: [LONGEST_CLAIM_MS],
  },
  'Whose comment ended the work of an assistant.': {
    columns: ['gave_way: repo number person at'],
    times: [LONGEST_CLAIM_MS],
  },
  'Whose pull request is checked.': {
    columns: [
      'tasks: author author_owner',
      'participation: author',
      'participation_before: author',
      'standing_checks: author started_at repo task_id',
    ],
    times: [RETENTION.submittedMs, LIMITS.taskLifetimeMs],
  },

  'Projects.': {
    columns: [
      'repositories: key owner name accepting blocked summary issues pulls checked_at refresh_at quiet_until failures',
      'repositories: offers place states_at standing plans stopped_at spot since project_id owner_account',
    ],
  },
  'Issues.': {
    columns: [
      'issues: repo number epoch approval abandoned spent head_commit look_at title refusal plan_task plan_since',
      'issues: plan_digest plan_outdated plan_checked_at dropped_at put_aside',
    ],
  },
  'Reports about pull requests.': {
    columns: [
      'reports: repo pull head_commit task_id candidate_digest listed rank decided_at base_branch title reason notes',
      'reports: tests_run',
    ],
    times: [RETENTION.submittedMs],
  },
  'Projects that we found by their label.': {
    columns: ['looked_for: key owner policy looks until'],
    times: [LIMITS.finding.forgetMs],
  },
  'Files that took too long to read.': {
    columns: ['unread_policies: digest started_at'],
    times: [LIMITS.slowPolicyAgainMs],
  },
  'Numbers of requests.': {
    columns: ['webhook_deliveries: id received_at', 'nonces: created nonce request'],
    times: [RETENTION.webhookMs],
  },
  'Switches and times of the board.': { columns: ['settings: key value', 'schema_version: version'] },
};

export const columnsOf = ({ columns }: Kept): string[] =>
  columns.flatMap((line) => {
    const [table, names] = line.split(': ') as [string, string];
    return names.split(' ').map((name) => `${table}.${name}`);
  });

export interface PageRow {
  label: string;
  what: string;
  until: string;
  /** What stays when somebody deletes their data. */
  deleted: string;
}

export function rowsOfPage(): PageRow[] {
  const text = readFileSync(new URL(`../../../${PAGE}`, import.meta.url), 'utf8');
  return text.split('\n').flatMap((line) => {
    const [, what, , until, deleted] = line.split('|').map((cell) => cell.trim());
    const label = /^\*\*(.+?)\*\*/.exec(what ?? '')?.[1];
    return line.startsWith('|') && label ? [{ label, what: what!, until: until!, deleted: deleted! }] : [];
  });
}

/** Columns in which the page says that something of a person stays after they have deleted their data. */
let staying: Set<string> | null = null;
function mayStay(): Set<string> {
  staying ??= new Set(
    rowsOfPage()
      .filter(({ deleted }) => deleted.startsWith('Stays'))
      .flatMap(({ label }) => (KEPT[label] ? columnsOf(KEPT[label]) : [])),
  );
  return staying;
}

/** Everything that leads to one person: their computer, its key, the account, its name, and the gist. */
export type Traces = string[];

export const tracesOf = (sql: SqlDriver, deviceId: string): Traces =>
  sql
    .exec('SELECT device_id, public_key, owner, login, gist FROM devices WHERE device_id = ?', deviceId)
    .flatMap((row) => Object.values(row).flatMap((value) => (value === null ? [] : [String(value)])));

export const tablesOf = (sql: SqlDriver): string[] =>
  sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => String(name));

/** The policy of a project, wherever it is copied to. Its names are public, and the page says that they stay. */
const OF_PROJECT = new Set(['policy', 'own_checks']);

/** Whoever opened the pull request of somebody else, in what the board signs. Its row on the page is another one. */
const OPENER = 'opened_by';

/** Signed texts are opened, because nobody sees at a glance what is in them. */
function readable(text: string): { text: string; opener: string } {
  let opener = '';
  const open = (key: string, value: unknown): unknown => {
    if (OF_PROJECT.has(key)) return undefined;
    if (key === OPENER) opener = JSON.stringify(value);
    if (key === OPENER) return undefined;
    return key === 'payload' ? JSON.parse(Buffer.from(String(value), 'base64').toString()) : value;
  };
  try {
    return { text: JSON.stringify(JSON.parse(text), open), opener };
  } catch {
    return { text, opener: '' };
  }
}

/** The columns that lead to this person. The name of a project does not count, although an owner's name is in it. */
export function columnsWith(sql: SqlDriver, traces: Traces): string[] {
  if (traces.length === 0) return [];
  const any = traces.map((one) => one.replace(/[^\w]/g, '\\$&')).join('|');
  const pattern = new RegExp(`(?<![\\w-])(?:${any})(?![\\w/-])`, 'i');
  const found = new Set<string>();
  for (const table of tablesOf(sql))
    for (const row of sql.exec(`SELECT * FROM ${table}`))
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== 'string') continue;
        const { text, opener } = readable(value);
        if (pattern.test(text)) found.add(`${table}.${column}`);
        else if (pattern.test(opener)) found.add(`${table}.${column}/${OPENER}`);
      }
  return [...found].sort();
}

/** Called after everything that somebody deletes in any test. */
export function onlyWhatThePageSays(sql: SqlDriver, traces: Traces): void {
  // Another computer of the same account is still there, so what belongs to the account is as well.
  const present = new Set(
    sql.exec('SELECT owner, login FROM devices').flatMap((row) => Object.values(row).map(String)),
  );
  const gone = traces.filter((one) => !present.has(one));
  const left = columnsWith(sql, gone).filter((column) => !mayStay().has(column));
  assert.deepEqual(left, [], `somebody deleted their data, and ${PAGE} does not say that this stays`);
}
