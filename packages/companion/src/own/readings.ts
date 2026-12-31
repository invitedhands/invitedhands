import type { Policy } from '@invitedhands/protocol';
import type { HowOftenRead, OwnResult, Reading } from './types.ts';

/** How often a finished change is read, and what the report says about that. */

type Asked = Reading['asked'];
type Read = Pick<
  Extract<OwnResult, { outcome: 'written' | 'checked' }>,
  'readings' | 'how_often_read' | 'look_first' | 'look_first_is_complete' | 'tests_run_in'
>;

/** Not when the list only may miss something: for most projects it does, and a second reading costs a third more. */
const matters = (
  { look_first, tests_run_in }: Pick<Read, 'look_first' | 'tests_run_in'>,
  { policy, from_stranger }: { policy: Policy; from_stranger: boolean },
): boolean =>
  from_stranger || policy.about?.risk === 'high' || look_first.length > 0 || tests_run_in.length > 0;

export const readingsFor = (
  setting: HowOftenRead,
  change: Pick<Read, 'look_first' | 'tests_run_in'>,
  about: { policy: Policy; from_stranger: boolean },
): Asked[] =>
  setting === 'always_twice' || (setting === 'when_it_matters' && matters(change, about))
    ? ['right_and_safe', 'safe']
    : ['right_and_safe'];

export const isAccepted = (readings: readonly Reading[], wanted: readonly Asked[]): boolean =>
  wanted.every((asked) => readings.some((one) => one.asked === asked && one.says === 'no_objection'));

/** One sentence for the report, whole. */
export function aboutTheReadings(result: Read): string {
  const { readings, how_often_read, look_first_is_complete } = result;
  const times = readings.length === 1 ? 'once' : 'twice, the second time only for whether it is safe';
  const chosen = how_often_read === 'always_once' ? ', because you chose one reading for every change' : '';
  const missing = look_first_is_complete
    ? ''
    : ' The list of what to look at first may miss something: a workflow with secrets starts something that this program cannot follow.';
  return `Your AI read this change ${times}${chosen}.${missing}`;
}
