import {
  type Finding,
  isSerious,
  type OpenedAttestation,
  type Predicate,
  type ReviewRole,
} from './attestation.ts';
import type { Changeset } from './changeset.ts';
import { PLATFORM_LIMITS } from './constants.ts';
import { aboutOwnChecks, ownPeople } from './own-checks.ts';
import { matchesAny } from './paths.ts';
import { mayHelp, securityReviewers, untested } from './policy.ts';
import { WRITTEN_BY_PROGRAMS } from './protected.ts';
import { statementsOf } from './statements.ts';
import { type GateCheck, staticChecks } from './static-checks.ts';
import type { TaskEnvelope } from './task.ts';
import {
  contradictions,
  disputed,
  newFailures,
  provesFix,
  suiteProblems,
  untestable,
} from './test-results.ts';

/**
 * The release gate. A pure function over verified facts: no I/O, no model output is interpreted, and every
 * absent fact counts against release. Reviewers can only make the outcome stricter.
 */

export interface Participant {
  device_id: string;
  /** Account login. Independence is judged by owner, not by device, and without regard to case. */
  owner: string;
  standing: 'verified' | 'simulated';
  revoked: boolean;
}

export interface CountedAttestation extends OpenedAttestation {
  by: Participant;
  /** The role the board assigned for this lease. A statement cannot promote itself to another role. */
  assigned_role: Predicate['role'];
}

export interface GateInput {
  task: TaskEnvelope;
  task_digest: string;
  candidate_digest: string;
  changeset: Changeset;
  implementer: Participant;
  /**
   * Accounts that wrote an earlier version of this change, also one that was given up. They count as its authors: none
   * of their reviews counts, and none of their last looks.
   */
  writers?: readonly string[];
  attestations: CountedAttestation[];
  /** Digests of the published standard setups that may be used. Work done any other way does not count. */
  approved_recipes: readonly string[];
  /** Result of `staticChecks` for exactly this policy, task type and changeset, if it is already known. */
  static_checks?: readonly GateCheck[];
  /** The role of each objection to this version whose author has left or is blocked. */
  left_objections?: readonly ReviewRole[];
  now: number;
}

export interface GateResult {
  decision: 'qualified' | 'pending' | 'changes_requested' | 'rejected';
  /** True when any fact came from a simulated identity or run. Such a result can never be released. */
  simulated: boolean;
  checks: GateCheck[];
  /** Non-blocking findings the maintainer should see. */
  residual_findings: Finding[];
  reviewers: {
    role: Predicate['role'];
    owner: string;
    provider: string;
    model: string;
    performed_by: Predicate['performed_by'];
    overlap: boolean;
    /** Somebody of the project did this. It is never the work of a volunteer, see `own-checks.ts`. */
    own?: true;
    /** They got it like a volunteer, before the project may finish the checks itself. */
    early?: true;
    /** The maintainer named this account for the security review. It is no stranger, whoever else it is. */
    named?: true;
  }[];
  /** The maintainer's statements and what the reviewers answered. Left out when the policy has none. */
  checklist?: { role: ReviewRole; statement: string; holds: 'yes' | 'no' | 'not_applicable'; note: string }[];
}

/** Clocks differ by some minutes. Whoever is further ahead could make a statement last longer than it may. */
export const CLOCK_AHEAD_MS = 5 * 60_000;
export const hasPossibleTimes = (
  { started_at, finished_at }: Pick<Predicate, 'started_at' | 'finished_at'>,
  now: number,
): boolean =>
  started_at <= finished_at &&
  finished_at <= now + CLOCK_AHEAD_MS &&
  now - finished_at <= PLATFORM_LIMITS.evidenceMaxAgeMs;

const foldOwner = (person: Participant): Participant => ({ ...person, owner: person.owner.toLowerCase() });

/**
 * The files of the whole that this security reviewer left out. Null when so much is missing that nobody can call it a
 * review of the whole: a file of the change itself, or more than half of the others that people write. An unknown name
 * is a mistake that could hide an unread file.
 */
function unreadIn({ part }: TaskEnvelope, changeset: Changeset, { unread }: Predicate): Set<string> | null {
  if (!part?.last) return new Set();
  if (!unread) return null;
  const own = new Set(changeset.files.map(({ path }) => path));
  const others = new Set(part.last.files.filter((path) => !own.has(path)));
  const left = new Set(unread);
  // With a few lists of packages among the others, nobody could ever read half of them.
  const written = (paths: ReadonlySet<string>): number =>
    [...paths].filter((path) => !matchesAny(WRITTEN_BY_PROGRAMS, path)).length;
  return unread.every((path) => others.has(path)) && written(left) * 2 <= written(others) ? left : null;
}

/** What this person has against the change, or null. Counted from anyone, however weak their approval would be. */
export function objection(predicate: Predicate): string | null {
  const serious = predicate.findings.find(isSerious);
  if (serious) return `${serious.severity}: ${serious.summary}`;
  if (predicate.verdict === 'fail') return 'rejected the change';
  if (predicate.issue_reproduced === 'no') return 'could not confirm the described problem';
  if (predicate.earlier?.some(({ state }) => state === 'not_solved'))
    return 'a problem that an earlier review found is not solved';
  const point = predicate.checklist?.findIndex((entry) => entry.holds === 'no') ?? -1;
  if (point >= 0)
    return `point ${point + 1} of the checklist does not hold: ${predicate.checklist![point]!.note}`;
  const run = predicate.test_run;
  // After a baseline that broke off, every old failure would look new. Such a run cannot approve anything either.
  if (!run?.baseline || run.baseline.timed_out || contradictions('', run.baseline).length > 0) return null;
  return newFailures(run)[0] ?? null;
}

/**
 * Who may have the last look at this change: the accounts the maintainer trusts, in small letters and without anybody
 * who wrote a version of it. Empty when the project wants none. They get no other review of a change there, so that they
 * are still free at the end, except when nobody else came, see `own-checks.ts` and `stepsIn`. A plan has no last look,
 * because the maintainer reads all of it.
 */
export function finalReviewers(
  task: Pick<TaskEnvelope, 'policy' | 'type' | 'pull_request'>,
  author: string,
  writers: readonly string[] = [],
): ReadonlySet<string> {
  if (task.type === 'plan') return new Set();
  const authors = [author, task.pull_request?.author ?? author, ...writers];
  const own = new Set(authors.map((name) => name.toLowerCase()));
  const names = (task.policy.quality.trusted_reviewers ?? []).map((name) => name.toLowerCase());
  return new Set(names.filter((name) => !own.has(name)));
}

/** Whether everything else has passed. Only then is it time for the last look, which nobody should waste. */
export const waitsForFinal = ({ decision, checks }: Pick<GateResult, 'decision' | 'checks'>): boolean =>
  decision === 'pending' && checks.every(({ id, status }) => status !== 'missing' || id === 'final_check');

/** Everything that the rules below look at, worked out once. */
interface Facts {
  task: TaskEnvelope;
  changeset: Changeset;
  implementer: Participant;
  /** The change was there before. Nobody here wrote it, so nothing about the author can be shown or is missing. */
  existing: boolean;
  /** Who wrote earlier versions of this change, in small letters. */
  writers: ReadonlySet<string>;
  /** A plan changes nothing by itself. Two people look for mistakes in it, and the maintainer reads all of it. */
  is_plan: boolean;
  /** Whoever the maintainer trusts looks last and nowhere else. Nobody has the last look at their own work. */
  trusted: ReadonlySet<string>;
  /** Nobody else does the security review. Null when any volunteer can. */
  named: ReadonlySet<string> | null;
  finals_needed: number;
  /** With one, this volunteer looks for safety, and the final check covers whether the change is right. */
  reviewers_needed: number;
  /** All statements about exactly this change, also those that cannot approve anything. */
  about: CountedAttestation[];
  objections: { by: CountedAttestation; reason: string }[];
  /** What the author signed. */
  own: CountedAttestation | undefined;
  isStandard: (item: CountedAttestation) => boolean;
  /** Made by somebody of the project, whatever time they write down. */
  isOwn: (item: CountedAttestation) => boolean;
  /** The same, when it had waited for volunteers for long enough. Only then the project may finish the checks itself. */
  isLate: (item: CountedAttestation) => boolean;
  /** By people who had nothing to do with writing it, or by those of the project after that time. */
  usable: CountedAttestation[];
  /** The role of each objection whose author has left or is blocked. */
  left: readonly ReviewRole[];
  approvals: Record<ReviewRole, CountedAttestation[]>;
}

function factsOf(input: GateInput): Facts {
  const { task, changeset, now } = input;
  const { policy } = task;
  const implementer = foldOwner(input.implementer);
  const attestations = input.attestations.map((item) => ({ ...item, by: foldOwner(item.by) }));
  const is_plan = task.type === 'plan';
  const writers = new Set((input.writers ?? []).map((name) => name.toLowerCase()));
  const trusted = finalReviewers(task, implementer.owner, [...writers]);
  const named = securityReviewers(policy, is_plan);
  const finals_needed = Math.min(policy.quality.final_checks ?? 1, trusted.size);
  const reviewers_needed = is_plan
    ? PLATFORM_LIMITS.minIndependentReviews
    : Math.max(
        policy.quality.independent_reviews,
        finals_needed > 0 ? 1 : PLATFORM_LIMITS.minIndependentReviews,
      );

  // An objection counts from anyone, the implementer included, whatever its age, clock, role or setup. Otherwise
  // waiting would turn a rejection into an approval.
  const about = attestations.filter((item) => item.candidate === input.candidate_digest);
  const objections = about.flatMap((by) => {
    const reason = objection(by.predicate);
    return reason === null ? [] : [{ by, reason }];
  });

  // An approval counts only when everything about it is right: candidate, task, policy, role, person and time.
  const bound = about.filter(
    ({ predicate, by, assigned_role }) =>
      !by.revoked &&
      predicate.task_digest === input.task_digest &&
      predicate.policy_digest === task.policy_digest &&
      predicate.baseline_commit === task.baseline.commit &&
      predicate.role === assigned_role &&
      hasPossibleTimes(predicate, now),
  );
  const isStandard = ({ predicate }: CountedAttestation): boolean =>
    predicate.recipe_digest !== null && input.approved_recipes.includes(predicate.recipe_digest);
  const own_people = ownPeople(task);
  const wroteIt = ({ by }: CountedAttestation): boolean =>
    by.owner === implementer.owner || writers.has(by.owner);
  // Whoever was named for a check does what the rules of the project ask for, and does not step in for a volunteer.
  const isOwn = (item: CountedAttestation): boolean =>
    !['implementer', 'final'].includes(item.assigned_role) &&
    own_people.has(item.by.owner) &&
    (item.assigned_role !== 'security' || !named?.has(item.by.owner) || wroteIt(item));
  // Null as well as missing: nobody of the project gets a check that volunteers did not take.
  const own_from = task.own_checks?.from ?? Number.POSITIVE_INFINITY;
  // By the end, because the clock of a computer can be some minutes behind the one that handed out the job.
  const isLate = (item: CountedAttestation): boolean =>
    isOwn(item) && item.predicate.finished_at + CLOCK_AHEAD_MS >= own_from;
  // Somebody objected who is blocked now or has left. Whoever wrote the change never decides what that is worth.
  const without = new Set<string>([
    ...(input.left_objections ?? []),
    ...objections.filter(({ by }) => by.by.revoked).map(({ by }) => by.assigned_role),
  ]);
  const usable = bound.filter(
    (item) =>
      isStandard(item) &&
      item.assigned_role !== 'implementer' &&
      (isLate(item)
        ? !(wroteIt(item) && without.has(item.assigned_role))
        : !wroteIt(item) && mayHelp(policy, item.by.owner) && item.by.device_id !== implementer.device_id),
  );
  const isApproval = (predicate: Predicate, role: ReviewRole): boolean =>
    predicate.verdict === 'pass' &&
    // Its own program says that the AI never saw all of the change.
    (!predicate.activity || predicate.activity.shown.parts === predicate.activity.shown.of) &&
    (role !== 'security' || unreadIn(task, changeset, predicate) !== null) &&
    // An approval that skips a point of the maintainer's checklist, or sets it aside without a reason, is not finished.
    (predicate.checklist?.length ?? 0) === statementsOf(task, role).length &&
    (predicate.checklist ?? []).every((entry) => entry.holds === 'yes' || entry.note.trim() !== '');
  // Whoever owns the project or asked for this can do one of the two reviews before that time, also when they have the
  // last look, see `lookedLast`. Then somebody who is not of the project has to have done the other one. The board gives
  // it to them only after two days. That is its word alone, because nothing here shows when it did. Not with `never`.
  const asked = new Set(
    task.own_checks?.from == null ? [] : task.own_checks.people.map((name) => name.toLowerCase()),
  );
  // Where people are named for the security review, the one of anybody else is no approval, so it opens nothing either.
  const byVolunteer = (role: ReviewRole): boolean =>
    !(role === 'security' && named) &&
    usable.some(
      (item) =>
        item.assigned_role === role && !own_people.has(item.by.owner) && isApproval(item.predicate, role),
    );
  const stepsIn = ({ by }: CountedAttestation, role: ReviewRole): boolean =>
    asked.has(by.owner) &&
    ((role === 'correctness' && byVolunteer('security')) ||
      (role === 'security' && byVolunteer('correctness')));
  const maySay = (item: CountedAttestation, role: ReviewRole): boolean =>
    role === 'security' && named
      ? named.has(item.by.owner)
      : (role === 'final') === trusted.has(item.by.owner) || isLate(item) || stepsIn(item, role);
  const approvalsAs = (role: ReviewRole): CountedAttestation[] =>
    usable.filter(
      (item) => item.assigned_role === role && maySay(item, role) && isApproval(item.predicate, role),
    );
  return {
    ...{ task, changeset, implementer, writers, is_plan, trusted, named, finals_needed, reviewers_needed },
    ...{ about, objections, isStandard, isOwn, isLate, usable },
    left: input.left_objections ?? [],
    existing: task.type === 'pull_request',
    own: bound.find(
      (item) => item.assigned_role === 'implementer' && item.by.device_id === implementer.device_id,
    ),
    approvals: {
      correctness: approvalsAs('correctness'),
      security: approvalsAs('security'),
      // Nobody is asked to run anything then, so whoever says they did adds nothing.
      test_run: untested(policy) ? [] : approvalsAs('test_run'),
      final: approvalsAs('final'),
    },
  };
}

const line = (id: string, status: GateCheck['status'], detail: string): GateCheck => ({ id, status, detail });
const people = (items: readonly CountedAttestation[]): number =>
  new Set(items.map(({ by }) => by.owner)).size;
/** Each account counts once. Only somebody of the project who finishes the rest can stand for more than one review. */
const reviewsIn = ({ isLate }: Facts, items: readonly CountedAttestation[]): number =>
  new Set(items.map((item) => (isLate(item) ? item.predicate.lease_id : item.by.owner))).size;

const byProject = ({ isOwn }: Facts, items: readonly CountedAttestation[]): string => {
  const count = items.filter(isOwn).length;
  if (count === 0) return '';
  return count === items.length ? ', by the project itself' : `, ${count} of them by the project itself`;
};

/** Removing a person does not refute what they said. Each such objection calls for one more review of that kind. */
function oneMoreFor({ objections, left }: Facts, role: ReviewRole): number {
  const revoked = objections
    .map(({ by }) => by)
    .filter((item) => item.by.revoked && (item.assigned_role === role || item.predicate.role === role));
  // Whoever is blocked stands in both, until their data is deleted.
  return Math.max(people(revoked), left.filter((one) => one === role).length);
}
const whyMore = (more: number): string =>
  more === 0 ? '' : `; ${more} more than usual, because somebody who objected has left or was blocked`;

function aboutAuthor({ task, changeset, implementer, existing, own, isStandard }: Facts): GateCheck[] {
  const checks = [
    changeset.baseline_commit === task.baseline.commit
      ? line('baseline_binding', 'pass', task.baseline.commit)
      : line('baseline_binding', 'fail', 'candidate targets a different baseline commit'),
  ];
  if (implementer.revoked)
    checks.push(
      line('implementer_not_blocked', 'fail', 'the operator blocked the computer that wrote this change'),
    );
  else if (!existing) checks.push(line('implementer_not_blocked', 'pass', implementer.owner));
  if (!existing && !mayHelp(task.policy, implementer.owner))
    checks.push(
      line('invited', 'fail', 'its author is not one of the people whom the maintainer lets work here'),
    );
  if (own)
    checks.push(
      line('implementer_statement', 'pass', 'signed by the implementing device'),
      isStandard(own)
        ? line('standard_setup', 'pass', own.predicate.recipe_digest!)
        : line('standard_setup', 'fail', 'the implementer did not use a published standard setup'),
    );
  else if (!existing)
    checks.push(line('implementer_statement', 'missing', 'no signed statement from the implementer'));
  return checks;
}

function aboutObjections({ objections }: Facts): GateCheck[] {
  const reasons = objections
    .filter(({ by }) => !by.by.revoked)
    .map(({ by, reason }) => `${by.assigned_role}: ${reason}`);
  return [
    reasons.length > 0
      ? line('no_objection', 'fail', reasons.slice(0, 3).join(' | '))
      : line('no_objection', 'pass', 'no objection stands'),
  ];
}

/**
 * Who reviews and who runs the tests. One person cannot fill two seats, unless the maintainer allows it for the tests, or
 * people of the project finish what nobody took.
 */
interface Seats {
  tests: CountedAttestation | null;
  /** The person who ran the tests also reviewed the change. */
  overlap: boolean;
}
function seatsOf({ task, reviewers_needed, approvals, isLate }: Facts): Seats | null {
  const { correctness, security, test_run } = approvals;
  const isFree = (one: CountedAttestation, other: CountedAttestation | null): boolean =>
    other === null || one.by.owner !== other.by.owner || isLate(one) || isLate(other);
  let best: Seats | null = null;
  for (const one of reviewers_needed === 1 ? [null] : correctness) {
    for (const other of security) {
      if (!isFree(other, one)) continue;
      const separate = test_run.find((run) => isFree(run, one) && isFree(run, other));
      const shared = task.policy.quality.allow_reviewer_test_overlap ? test_run[0] : undefined;
      const tests = separate ?? shared ?? null;
      if (!best || (!best.tests && tests)) best = { tests, overlap: !separate && tests !== null };
    }
  }
  return best;
}

function aboutReviews(facts: Facts, seats: Seats | null): GateCheck[] {
  const { reviewers_needed, approvals } = facts;
  const checks: GateCheck[] = [];
  for (const role of ['correctness', 'security'] as const) {
    const more = oneMoreFor(facts, role);
    const needed = (reviewers_needed === 1 && role === 'correctness' ? 0 : 1) + more;
    const passed = reviewsIn(facts, approvals[role]);
    if (needed > 0)
      checks.push(
        line(
          `${role}_review`,
          passed < needed ? 'missing' : 'pass',
          `${passed} of ${needed} passed${byProject(facts, approvals[role])}${role === 'security' && facts.named ? ', by those named for it' : ''}${whyMore(more)}`,
        ),
      );
  }
  checks.push(...aboutWhole(facts));
  const both = [...approvals.correctness, ...approvals.security];
  const reviews = reviewsIn(facts, both);
  checks.push(
    !seats || reviews < reviewers_needed
      ? line('review_threshold', 'missing', `${reviews} of ${reviewers_needed} distinct reviewers`)
      : line(
          'review_threshold',
          'pass',
          both.some(facts.isOwn)
            ? `${reviews} reviews by ${people(both)} ${people(both) === 1 ? 'account' : 'accounts'}${byProject(facts, both)}`
            : `${reviews} distinct reviewers`,
        ),
  );
  return checks;
}

/** After the last part of something big, a security reviewer reads all parts together. */
function aboutWhole({ task, changeset, approvals }: Facts): GateCheck[] {
  if (!task.part?.last) return [];
  const all = `all parts of goal ${task.part.goal} together`;
  const [first, ...others] = approvals.security.map(({ predicate }) => unreadIn(task, changeset, predicate)!);
  if (!first) return [line('whole_review', 'missing', `waits for a security review of ${all}`)];
  const left = [...first].filter((path) => others.every((unread) => unread.has(path)));
  const count = left.length + task.part.last.more;
  if (count === 0) return [line('whole_review', 'pass', `a security reviewer read ${all}`)];
  const names = left.length > 0 ? `: ${left.join(', ')}` : '';
  return [
    line(
      'whole_review',
      'note',
      `the security review of ${all} left out ${count} of the changed files${names}`,
    ),
  ];
}

function aboutTestRun(facts: Facts, seats: Seats | null): GateCheck {
  const { task, changeset, is_plan, own, approvals } = facts;
  const { policy } = task;
  const say = (status: GateCheck['status'], detail: string): GateCheck =>
    line('independent_test_run', status, detail);
  if (is_plan) return say('pass', 'there is nothing to run');
  if (!policy.quality.require_independent_test_run)
    return say('pass', 'not asked for: the policy leaves the tests to the project itself');
  if (untestable(policy, changeset))
    return say('fail', 'it changes code, and the policy names no way to test it');
  if (untested(policy))
    return say('pass', 'nothing was run: the policy names no tests, and only documentation files change');
  const dispute = approvals.test_run.some(
    ({ predicate }) => predicate.test_run && disputed(predicate.test_run, own?.predicate.test_run),
  );
  const more = oneMoreFor(facts, 'test_run');
  const needed = 1 + Math.max(more, dispute ? 1 : 0);
  const passed = reviewsIn(facts, approvals.test_run);
  if (passed < needed) {
    const why = dispute
      ? '; the author saw something pass before the change that is said to have failed'
      : whyMore(more);
    return say('missing', `${passed} of ${needed} test runs passed${why}`);
  }
  if (seats && !seats.tests)
    return say('missing', 'the test runner is also a reviewer, which the policy forbids');
  // Other programs read these names, and this one would say something that is not so.
  if (approvals.test_run.every(facts.isOwn))
    return line('own_test_run', 'pass', 'reproduced by the project itself, and not by a volunteer');
  return say('pass', seats?.overlap ? 'reproduced by a reviewer, as the policy allows' : 'reproduced');
}

/**
 * Whose last look counts, in small letters. Whoever is trusted and did one of the reviews, because nobody came, does not
 * have to look once more. After a review before that time they do. Running the tests is no look at the change. Neither is
 * a look for safety where nobody else saw whether the change is right, because the last look covers that. `trusted`: see
 * `finalReviewers`, so its author is never among them.
 */
export function lookedLast(
  reviewers: readonly Pick<GateResult['reviewers'][number], 'role' | 'owner' | 'own' | 'early'>[],
  trusted: ReadonlySet<string>,
): string[] {
  const both = reviewers.some(({ role }) => role === 'correctness');
  const looked = reviewers.filter(
    ({ role, own, early }) =>
      role === 'final' || (own && !early && (role === 'correctness' || (role === 'security' && both))),
  );
  return [...new Set(looked.map(({ owner }) => owner).filter((owner) => trusted.has(owner)))];
}

function aboutLastLook(facts: Facts, reviewers: GateResult['reviewers']): GateCheck[] {
  const { task, is_plan, trusted, finals_needed } = facts;
  if (!task.policy.quality.trusted_reviewers || is_plan) return [];
  if (trusted.size === 0)
    return [
      line(
        'final_check',
        'note',
        facts.writers.size > 0
          ? 'there is no final check, because everybody on your list of trusted reviewers wrote a version of this change'
          : 'there is no final check, because its author is the only one on your list of trusted reviewers',
      ),
    ];
  const more = oneMoreFor(facts, 'final');
  const needed = Math.min(finals_needed + more, trusted.size);
  const agreed = lookedLast(reviewers, trusted);
  return [
    agreed.length < needed
      ? line('final_check', 'missing', `${agreed.length} of ${needed} final checks passed${whyMore(more)}`)
      : line('final_check', 'pass', `the last look was for ${agreed.join(', ')}`),
  ];
}

function aboutTestResults({ task, is_plan, approvals: { test_run } }: Facts): GateCheck[] {
  if (test_run.length === 0 || is_plan) return [];
  const problems = test_run.flatMap(({ predicate }) => suiteProblems(predicate, task));
  const checks = [
    problems.length > 0
      ? line('test_results', 'fail', problems.slice(0, 4).join('; '))
      : line('test_results', 'pass', `profile ${task.policy.quality.test_profile}, no new failures`),
  ];
  if (task.type === 'bugfix')
    checks.push(
      test_run.some(({ predicate }) => predicate.test_run && provesFix(predicate.test_run))
        ? line('regression_proof', 'pass', 'a new test fails without the fix and passes with it')
        : line('regression_proof', 'fail', 'no new test fails on the baseline and passes with the change'),
    );
  return checks;
}

function decide(
  facts: Facts,
  fixed: readonly GateCheck[],
  checks: readonly GateCheck[],
): GateResult['decision'] {
  const failed = (of: readonly GateCheck[]): number => of.filter(({ status }) => status === 'fail').length;
  if (facts.implementer.revoked || (failed(fixed) > 0 && !facts.existing)) return 'rejected';
  const missing = checks.some(({ status }) => status === 'missing');
  // Who asks for a check of an existing pull request wants people to look at it, also when a pattern already matched.
  const waits = facts.existing && missing && failed(checks) === failed(fixed);
  if (failed(checks) > 0 && !waits) return 'changes_requested';
  return missing ? 'pending' : 'qualified';
}

export function evaluateGate(input: GateInput): GateResult {
  const { task } = input;
  const facts = factsOf(input);
  const seats = seatsOf(facts);
  const fixed = input.static_checks ?? staticChecks(task.policy, task.type, input.changeset);
  const { correctness, security, test_run, final } = facts.approvals;
  const passed = [...correctness, ...security, ...test_run, ...final];
  const reviewers = passed.map((item) => ({
    role: item.assigned_role,
    owner: item.by.owner,
    provider: item.predicate.agent.provider,
    model: item.predicate.agent.model,
    performed_by: item.predicate.performed_by,
    overlap: passed.some((other) => other !== item && other.by.owner === item.by.owner),
    ...(facts.isOwn(item) ? { own: true as const } : {}),
    ...(facts.isOwn(item) && !facts.isLate(item) ? { early: true as const } : {}),
    ...(item.assigned_role === 'security' && facts.named ? { named: true as const } : {}),
  }));
  const checks = [
    ...fixed,
    ...aboutAuthor(facts),
    ...aboutObjections(facts),
    ...aboutReviews(facts, seats),
    aboutTestRun(facts, seats),
    ...aboutLastLook(facts, reviewers),
    ...aboutTestResults(facts),
  ];
  const checklist = [...correctness, ...security, ...final].flatMap(({ assigned_role, predicate }) => {
    const role = assigned_role as ReviewRole;
    return statementsOf(task, role).map((statement, at) => ({
      role,
      statement,
      ...predicate.checklist![at]!,
    }));
  });
  const own = aboutOwnChecks(
    reviewers.filter((entry) => entry.own),
    facts.implementer.owner,
    undefined,
    [...facts.writers],
  );
  if (own !== null) checks.push(line('own_checks', 'note', own));
  const relied = [...(facts.own ? [facts.own] : []), ...facts.usable];
  return {
    decision: decide(facts, fixed, checks),
    simulated:
      facts.implementer.standing !== 'verified' ||
      relied.some((item) => item.by.standing !== 'verified' || item.predicate.mode !== 'live'),
    checks,
    residual_findings: facts.about.flatMap(({ predicate }) =>
      predicate.findings.filter((finding) => !isSerious(finding)),
    ),
    reviewers,
    ...(checklist.length > 0 ? { checklist } : {}),
  };
}
