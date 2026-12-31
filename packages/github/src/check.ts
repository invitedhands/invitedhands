import { isCompleteCode, verificationCodes } from '@invitedhands/protocol/certificate';
import { CheckAsks, type PullCheckOptions, type PullTarget } from './check-asks.ts';
import { readCertified } from './check-certified.ts';
import { findReport } from './check-report.ts';
import { CheckError, type PullCheckResult, result } from './check-result.ts';
import { isPossibleRepo } from './parts.ts';

export type { PullCheckOptions } from './check-asks.ts';
export type { PullCheckResult, PullCheckStatus } from './check-result.ts';

/**
 * Answers one question for a maintainer: is this pull request exactly what was verified? Read-only, needs no
 * account, and runs anywhere `fetch` exists. Who reviewed it and which rules the project has is asked at GitHub, so
 * whoever has the pinned key of the board cannot make up a review or loosen a rule either. The text of the pull
 * request only supplies the code to look up.
 */

export function parsePullRequestUrl(text: string): PullTarget | null {
  const link = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/([1-9]\d{0,9})(?:[/?#].*)?$/;
  const [, owner = '', name = '', number] = link.exec(text.trim()) ?? [];
  return isPossibleRepo({ owner, name }) ? { owner, name, number: Number(number) } : null;
}

export async function checkPullRequestUrl(url: string, options: PullCheckOptions): Promise<PullCheckResult> {
  const target = parsePullRequestUrl(url);
  if (!target) return result('unknown', ['this is not a link to a GitHub pull request']);
  const asks = new CheckAsks(target, options);
  try {
    const pull = await asks.pull();
    const head = pull.head.sha;
    const [code, second] = verificationCodes(pull.body ?? '');
    if (code === undefined) return await findReport(asks, pull);
    if (second) return result('altered', ['the description has more than one verification code'], head);
    if (!isCompleteCode(code)) {
      const damaged = 'the code is damaged: a character is missing, was added or was replaced';
      return result('forged', [damaged], head);
    }
    return await readCertified(asks, pull, code);
  } catch (error) {
    const reason = error instanceof CheckError ? error.message : 'GitHub answered in an unexpected way';
    return result('unknown', [reason]);
  }
}
