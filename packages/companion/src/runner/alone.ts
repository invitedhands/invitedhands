import { PRODUCT, type TestProfile } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { AgentAdapter, AuthStatus, SandboxProbe } from '../contracts.ts';
import type { AbandonCode } from './job.ts';

/** The rules for work while nobody is at the computer. They say why something cannot be, or null when it can. */

/** Writing and reviewing run nothing of a project, so a person's word and an assistant that can do it are enough. */
export function whyNotAlone(config: Config, adapter: AgentAdapter | null): string | null {
  if (!config.schedule.enabled || config.consent.unattended === null) return 'You have not turned it on.';
  if (adapter && !['verified', 'untested_live'].includes(adapter.support.unattended))
    return adapter.support.limits;
  return null;
}

const PAID = {
  now_each: 'You said yes to jobs on your plan. With the login of now, each job costs money.',
  now_plan: 'You said yes to jobs without a plan. With the login of now, they would use your plan.',
  unknown: 'Your saved permission does not say whether jobs use your plan or an API key.',
};

/** Asked right before a job, because somebody can sign in with another account at any time. */
export function whyNotWithLogin(
  config: Config,
  { support: { unattended_logins, limits } }: AgentAdapter,
  { method }: AuthStatus,
): string | null {
  // An assistant that names no login may use none without a person.
  if (!unattended_logins?.includes(method)) return limits;
  const { with_plan } = config.consent;
  const askAgain = `To decide again, tell your assistant "do it in the background", or type: ${PRODUCT.bin} schedule on`;
  if (typeof with_plan === 'boolean' && with_plan !== (method === 'plan'))
    return `${with_plan ? PAID.now_each : PAID.now_plan} ${askAgain}`;
  if (
    config.consent.unattended !== null &&
    typeof with_plan !== 'boolean' &&
    (method === 'plan' || method === 'api_key')
  )
    return `${PAID.unknown} ${askAgain}`;
  return method === 'api_key' && config.budget.max_estimated_usd_per_job === null
    ? 'An API key costs money for each job, so it needs an amount that one job may cost at most.'
    : null;
}

/**
 * Code that a stranger may have written runs here. While somebody watches, a container is enough. Otherwise it needs a
 * kernel of its own, and an image of ours: an image that a project chose could be made to break out. The virtual
 * machine of Docker Desktop does not count, because the person's folders are shared with it.
 */
export function whyNoTestsAlone(profile: TestProfile, { strength }: SandboxProbe): string | null {
  if (!['microvm', 'user_space_kernel'].includes(strength))
    return 'The test container shares its kernel with this computer. Without you, tests need gVisor, or a virtual machine that shares no folders with this computer.';
  return profile === 'custom'
    ? 'The project brings its own image for tests. Those run only while you are here.'
    : null;
}

/** What the work in the background does after a job that ended without a result. Never the same job again. */
export type Afterwards =
  /** Nothing more starts until the person has read the reason. */
  | 'ask'
  /** Nothing more starts today: it would end the same way. */
  | 'wait'
  /** This was about one job, so another one can follow. */
  | 'go_on';

export const AFTERWARDS: Readonly<Record<AbandonCode, Afterwards>> = {
  not_allowed: 'ask',
  update_required: 'ask',
  agent_unavailable: 'ask',
  signed_out: 'ask',
  agent_broke_rules: 'ask',
  suspicious_project: 'ask',
  disk_full: 'ask',
  internal_error: 'ask',
  provider_refused: 'ask',
  cancelled: 'ask',
  quota_exhausted: 'wait',
  sandbox_unavailable: 'wait',
  source_unavailable: 'wait',
  invalid_work: 'go_on',
  no_time_left: 'go_on',
  agent_limit_reached: 'go_on',
  agent_failed: 'go_on',
  timed_out: 'go_on',
  tests_unavailable: 'go_on',
  tests_do_not_work: 'go_on',
  whole_unreadable: 'go_on',
  gave_up: 'go_on',
  no_change: 'go_on',
  unsafe_change: 'go_on',
  checks_failed: 'go_on',
  self_check_failed: 'go_on',
};
