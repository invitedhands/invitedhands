import type { Changeset, WorkType } from '@invitedhands/protocol';
import type { ReviewAnswer } from '../contracts.ts';
import { isAgainst, onlyForMaintainer, type Remark } from './aside.ts';
import type { Answers } from './checklist.ts';

/** What a review comes to. That is not always what the reviewer called it. */

export interface Decided {
  verdict: ReviewAnswer['verdict'];
  /** Something in it speaks against the change. That counts from anyone, however little they have read. */
  objects: boolean;
  /** The remarks that nobody but the maintainer may read. */
  hidden: Remark[];
}

export function decide(
  { verdict: said, issue_reproduced }: Pick<ReviewAnswer, 'verdict' | 'issue_reproduced'>,
  remarks: readonly Remark[],
  { objects: denied, missing }: Pick<Answers, 'objects' | 'missing'>,
  change: { type: WorkType; changeset: Changeset },
): Decided {
  const against = remarks.some(isAgainst);
  const objects = denied || against || issue_reproduced === 'no';
  // A flaw that was there before is no reason against the change, and something small does not send it back. A "fail"
  // with nothing else is no approval either.
  const unfounded = said === 'fail' && !objects;
  const hidden = onlyForMaintainer(remarks, { ...change, objects });
  // An approval next to an objection contradicts itself, and the stricter half counts, as in the release gate. When the
  // reason is not in the statement, only its verdict can object.
  if (denied || against) return { verdict: 'fail', objects, hidden };
  const open = unfounded || (said === 'pass' && missing.length > 0);
  return { verdict: open ? 'inconclusive' : said, objects, hidden };
}
