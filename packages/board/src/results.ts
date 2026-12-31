import {
  ApiError,
  aboutOwnChecks,
  BOARD_REASONS,
  type CountedAttestation,
  fromProject,
  type GateCheck,
  type GateResult,
  isAboutSecurity,
  isOnlyWaiting,
  isSerious,
  objection,
  oneLine,
  type ResultList,
  say,
  shorten,
  type TaskEnvelope,
  type WentBack,
} from '@invitedhands/protocol';
import { HOUR } from './limits.ts';
import type { PrivateNoteRow } from './rows.ts';

/** The list of everything that waits for one maintainer: its order, its pages, and what it says about objections. */

/** The order of the list. Written into the database, so a number never changes its meaning. */
export const RANKS = { verified: 0, no_objection: 1, objections: 2, in_progress: 3, outdated: 4 } as const;
export const RESULTS = ['verified', 'no_objection', 'objections', 'in_progress', 'outdated'] as const;

/** Where an entry stands: the most useful kind first, inside each the one that has waited longest. */
export interface Place {
  rank: number;
  at: number;
  number: number;
}

export interface ResultEntry extends Place {
  kind: 'contribution' | 'check';
  title: string | null;
  head_commit: string | null;
  reason: string | null;
  notes: string[];
  /** Whether a volunteer ran the tests of the project, see `ResultListSchema`. */
  tests_run: boolean | null;
  /** Only for a change by our volunteers, whose evidence is found by it. */
  candidate: string | null;
}

export interface ResultPage {
  repository: { owner: string; name: string };
  open_pull_requests: { now: number; limit: number };
  entries: ResultEntry[];
  /** The newest objection to each goal as a whole, without a word of it. Only on the first page. */
  about_goals: Pick<PrivateNoteRow, 'goal' | 'part' | 'at'>[];
  /** Changes that went back after their reviews. Only on the first page. */
  went_back: WentBack[];
  /** Issues that somebody has begun. Only on the first page. */
  under_way: number[];
  /** Changes on which nobody works although checks are missing. Only on the first page. */
  open_checks: NonNullable<ResultList['open_checks']>;
  /** What the maintainer asked for and nobody can take now. Only on the first page. */
  refused: ResultList['refused'];
  /** Finished changes that nobody can send, because the project only wants previews. Only on the first page. */
  previews: { issue: number; title: string; notes: string[]; at: number }[];
  /** How many of these two did not fit. */
  left_out: { refused: number; previews: number };
  /** More open issues have a label than we read. Only on the first page. */
  more_open: boolean;
  /** Where the next page begins. */
  next: Place | null;
  /** Pull requests to look up at GitHub before this page is shown, or none when that was done lately. */
  ask: number[];
}

export const PAGE = 100;
export const PREVIEWS = 20;

/** Nobody has to know when exactly somebody's computer was on. This holds for the mark of a page as well. */
export const fullHour = (time: number): number => Math.floor(time / HOUR) * HOUR;

export const comparePlaces = (a: Place, b: Place): number =>
  a.rank - b.rank || a.at - b.at || a.number - b.number;

export const cursorOf = ({ rank, at, number }: Place): string => `${rank}.${at}.${number}`;

export function placeOf(cursor: string): Place {
  const match = /^([0-4])\.(\d{1,15})\.(\d{1,10})$/.exec(cursor);
  if (!match)
    throw new ApiError(
      'bad_request',
      say('request_not_accepted'),
      'This is not a page of the list. Start again without a cursor.',
    );
  return { rank: Number(match[1]), at: Number(match[2]), number: Number(match[3]) };
}

/** Titles and reasons were written by strangers. */
export const listText = (text: string): string => shorten(oneLine(text), 300);

/** What the automatic checks only suspect. Nothing was stopped for it, so a person should look. */
export const notesIn = (checks: GateCheck[]): string[] =>
  checks
    .filter((check) => check.status === 'note' && !isOnlyWaiting(check))
    .slice(0, 20)
    .map(({ detail }) => listText(detail));

/**
 * The same, with what the programs of the reviewers noticed and ordinary code cannot judge, such as documentation that
 * a tool of the project runs. A reviewer can overlook it, so the maintainer reads it in any case.
 */
export const notesFrom = (
  task: TaskEnvelope,
  checks: GateCheck[],
  opened: CountedAttestation[],
): string[] => {
  const standing = opened.filter(({ by }) => !by.revoked);
  const noticed = standing
    .flatMap(({ predicate }) => predicate.findings)
    .filter((finding) => finding.category === 'scope' && !isSerious(finding))
    .map(({ path, summary }) => listText(path === null ? summary : `${path}: ${summary}`));
  // The gate names only who agreed with the change. Here it is about who looked at it.
  const own = fromProject(task, standing).own.map(({ assigned_role: role, by, predicate }) => ({
    role,
    owner: by.owner,
    performed_by: predicate.performed_by,
  }));
  const who = aboutOwnChecks(own, task.pull_request?.author ?? '');
  const others = notesIn(checks.filter(({ id }) => id !== 'own_checks'));
  return [...new Set([...(who === null ? [] : [listText(who)]), ...others, ...noticed])].slice(0, 20);
};

export const PUSHED_OVER =
  'It got other commits or another target branch after it was checked. The result says nothing about that.';

/**
 * The first objection in one line. A list is read and passed on more easily than the evidence, so what a serious
 * security objection says is not in it, even when somebody else objected first.
 */
export function reasonFor(
  gate: GateResult,
  opened: (CountedAttestation & { hidden: boolean; aside: boolean })[],
): string | null {
  if (gate.decision === 'qualified') return null;
  const standing = opened.filter((item) => !item.by.revoked && !item.aside);
  if (standing.some((item) => item.hidden)) return BOARD_REASONS.private;
  const serious = standing.some(({ assigned_role, predicate }) => {
    const security = assigned_role === 'security' || predicate.role === 'security';
    return (
      predicate.findings.some(
        (finding) => isSerious(finding) && (security || isAboutSecurity(finding.category)),
      ) ||
      // A point of the checklist has no severity.
      (security && predicate.checklist?.some((entry) => entry.holds === 'no'))
    );
  });
  if (serious) return BOARD_REASONS.serious;
  const said = standing.flatMap(({ predicate }) => objection(predicate) ?? [])[0];
  const failed = gate.checks.find((check) => check.status === 'fail' && check.id !== 'no_objection');
  return listText(said ?? failed?.detail ?? BOARD_REASONS.unknown);
}
