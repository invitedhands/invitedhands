import type { Certificate, CheckReport } from '@invitedhands/protocol/certificate';
import { type Confirmation, NONE_OWN } from './confirm.ts';
import type { Remark } from './report-words.ts';

export type PullCheckStatus =
  /** Byte for byte what was verified. */
  | 'genuine'
  /** Carries a real code, but the content, author or place differs. */
  | 'altered'
  /**
   * Carries a code that the board never issued, or one with an invalid signature. Or its reviews are not by the
   * accounts that are named for them.
   */
  | 'forged'
  /**
   * The code is real, but GitHub does not show who signed the reviews, or the project has other rules than those that
   * were followed. Never treat this as genuine.
   */
  | 'unconfirmed'
  /** Was verified once, but the board withdrew it. */
  | 'withdrawn'
  /** Carries no code, but others reviewed exactly this commit, and no objection stands. */
  | 'checked'
  /** The same, but somebody objected. */
  | 'objections'
  /** Neither a code nor a report. Says nothing about the quality of the change. */
  | 'no_code'
  /** Could not be checked right now. Never treat this as genuine. */
  | 'unknown';

export interface PullCheckResult {
  status: PullCheckStatus;
  summary: string;
  problems: string[];
  /** What reviewers have against it, in a report. Strangers wrote it, see `Remark`. */
  objections: Remark[];
  /** Smaller things that they noticed. They stop nothing. */
  remarks: Remark[];
  /** Which reviews there were and how the tests went, for a report with objections. */
  done: string[];
  /** Facts that are no objection, such as a change to a file that runs by itself. */
  notes: string[];
  /** Who signed for this change, as GitHub shows it: one line for the maintainer. */
  signers: string | null;
  /** How the AI reviewers worked, as their own programs counted. One line, and never a proof. */
  reported: string | null;
  /** The commit that was checked. A later push needs a new check. */
  head_commit: string | null;
  certificate: Certificate | null;
  /** Set for `checked` and `objections`. */
  report: CheckReport | null;
}

export const SUMMARY: Record<PullCheckStatus, string> = {
  genuine: 'Genuine. This is exactly the change that was independently verified.',
  altered: 'Altered. This differs from the change that was verified. Treat it as unverified.',
  forged: 'Not genuine. This verification code was never issued. Treat the pull request as unverified.',
  unconfirmed:
    'Not confirmed. GitHub does not show who reviewed this change, which can happen when somebody leaves. Ask for a new check, or read the change yourself.',
  withdrawn: 'Withdrawn. The verification no longer stands. Treat the pull request as unverified.',
  checked: 'Checked. Independent accounts reviewed exactly this commit, and no objection stands.',
  // Only when nobody who signed is against it, see `whatTheySaid`.
  objections: 'Objections. The check of exactly this commit found problems.',
  no_code: 'No verification code and no report. This says nothing about the quality of the change.',
  unknown: 'Could not be checked right now. Do not assume it is genuine.',
};

/** Why something could not be found out. The sentence is shown. */
export class CheckError extends Error {}

type More = Omit<PullCheckResult, 'status' | 'problems' | 'head_commit'>;

export const result = (
  status: PullCheckStatus,
  problems: string[] = [],
  head_commit: string | null = null,
  more: Partial<More> = {},
): PullCheckResult => ({
  ...{ status, summary: SUMMARY[status], problems, notes: [], signers: null, reported: null },
  ...{ objections: [], remarks: [], done: [] },
  ...{ head_commit, certificate: null, report: null },
  ...more,
});

export const DOES_NOT_FIT =
  'Does not fit. Do not rely on this. The reviews and what GitHub shows contradict each other.';
export const OTHER_RULES = 'the rules that were followed are not the ones in the files of this project';
export const LOOK_YOURSELF =
  'The project may have changed its rules, or this check is older than the service. Ask for a new check, or read the change yourself.';
export const SIMULATION =
  'This is a simulation. The accounts in it are pretend, so GitHub was not asked about them.';

export const misfit = (problem: string): Confirmation => ({
  result: 'misfit',
  problems: [problem],
  signers: null,
  reported: null,
  author: null,
  tested: false,
  own: NONE_OWN,
});
export const ABOUT_OTHER = misfit('the reviews are about something else');
