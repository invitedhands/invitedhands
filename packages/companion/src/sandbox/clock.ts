import type { SuiteOptions } from '../contracts.ts';
import { SandboxError } from './errors.ts';

/**
 * Two limits apply to a run. Only the maintainer's says something about the project: a test that needs longer is too
 * slow. The volunteer's says nothing about it, so running into that one ends the job without a result.
 */
export interface Clock {
  /** What is left of the maintainer's limit for all tests and checks together. Infinite when there is none. */
  left_ms: number;
  /** When the volunteer's own limit ends. */
  readonly deadline: number;
}

export const startClock = ({ wall_clock_ms, plan }: SuiteOptions): Clock => ({
  left_ms: plan?.command_ms ?? Number.POSITIVE_INFINITY,
  deadline: Date.now() + wall_clock_ms,
});

export const notEnoughTime = (): SandboxError =>
  new SandboxError('no_time', 'there was not enough time left for all tests and checks of the project');

/** How long the next step may take, and whether the volunteer's limit would be what ends it. */
export function nextLimit(clock: Clock): { wall_clock_ms: number; own: boolean } {
  const own_ms = clock.deadline - Date.now();
  if (own_ms < 1000) throw notEnoughTime();
  return { wall_clock_ms: Math.min(clock.left_ms, own_ms), own: own_ms < clock.left_ms };
}
