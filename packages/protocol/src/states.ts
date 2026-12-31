/** Task lifecycle. Every state change in the board goes through `nextState`. */

export const TASK_STATES = [
  'eligible',
  'implementing',
  'validation_pending',
  'independent_review',
  'changes_requested',
  'qualified',
  'release_authorized',
  'submitted',
  'merged',
  'closed',
  'checked',
  'rejected',
  'expired',
  'cancelled',
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export type TaskEvent =
  | 'implementation_claimed'
  | 'implementation_abandoned'
  | 'version_abandoned'
  | 'candidate_registered'
  | 'pull_request_accepted'
  | 'static_checks_passed'
  | 'static_checks_failed'
  | 'version_refused'
  | 'gate_qualified'
  | 'check_reported'
  | 'gate_changes_requested'
  | 'gate_rejected'
  | 'review_lost'
  | 'started_over'
  | 'release_authorized'
  | 'release_lapsed'
  | 'pull_request_confirmed'
  | 'pull_request_merged'
  | 'pull_request_closed'
  | 'closed_by_opener'
  | 'consent_withdrawn'
  | 'superseded'
  | 'deadline_passed';

const TRANSITIONS: Record<TaskState, Partial<Record<TaskEvent, TaskState>>> = {
  eligible: {
    implementation_claimed: 'implementing',
    pull_request_accepted: 'independent_review',
  },
  implementing: {
    candidate_registered: 'validation_pending',
    implementation_abandoned: 'eligible',
    // The version before it is still there, and somebody else can go on with it.
    version_abandoned: 'changes_requested',
    started_over: 'changes_requested',
  },
  validation_pending: {
    static_checks_passed: 'independent_review',
    static_checks_failed: 'rejected',
    // A later version that the automatic checks refuse never takes the place of the one before it.
    version_refused: 'changes_requested',
  },
  independent_review: {
    gate_qualified: 'qualified',
    gate_changes_requested: 'changes_requested',
    gate_rejected: 'rejected',
    check_reported: 'checked',
    started_over: 'changes_requested',
  },
  // Whoever is there writes the next version. After `started_over` it begins from the project's own code.
  changes_requested: {
    implementation_claimed: 'implementing',
    started_over: 'changes_requested',
  },
  qualified: {
    release_authorized: 'release_authorized',
    started_over: 'changes_requested',
    // Somebody whose review counted was blocked or has left. The change did nothing wrong and gets another one.
    review_lost: 'independent_review',
  },
  release_authorized: {
    pull_request_confirmed: 'submitted',
    release_lapsed: 'qualified',
  },
  submitted: {
    pull_request_merged: 'merged',
    pull_request_closed: 'closed',
    // Somebody opened it for the writer and closed it again. That is no answer of the project, so another one opens it.
    closed_by_opener: 'qualified',
  },
  merged: {},
  closed: {},
  checked: {},
  rejected: {},
  expired: {},
  cancelled: {},
};

export const TERMINAL_STATES: ReadonlySet<TaskState> = new Set([
  'merged',
  'closed',
  'checked',
  'rejected',
  'expired',
  'cancelled',
]);

/** States that hold one of a repository's limited active slots. */
export const ACTIVE_STATES: ReadonlySet<TaskState> = new Set([
  'implementing',
  'validation_pending',
  'independent_review',
  'changes_requested',
  'qualified',
  'release_authorized',
]);

export class TransitionError extends Error {}

export function nextState(state: TaskState, event: TaskEvent): TaskState {
  // Withdrawal and expiry apply to any work that has not reached the maintainer.
  if (!TERMINAL_STATES.has(state) && state !== 'submitted') {
    if (event === 'consent_withdrawn' || event === 'superseded') return 'cancelled';
    if (event === 'deadline_passed') return 'expired';
  }
  const next = TRANSITIONS[state][event];
  if (!next) throw new TransitionError(`event ${event} is not allowed in state ${state}`);
  return next;
}
