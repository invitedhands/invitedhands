import { asPolicyResult } from '@invitedhands/interop';
import {
  type Changeset,
  type CountedAttestation,
  checkFreshness,
  evaluateGate,
  type Finding,
  finalReviewers,
  type GateCheck,
  type GateResult,
  isSerious,
  issueContentDigest,
  lookedLast,
  type OpenedAttestation,
  objection,
  openAttestation,
  type Participant,
  PLATFORM_LIMITS,
  type Policy,
  parsePolicy,
  type ReviewRole,
  sentencesOf,
  type TaskEnvelope,
  type TaskStatus,
  untested,
  waitsForFinal,
} from '@invitedhands/protocol';
import { type OpenIssue, type Project, refusals } from '../consent.ts';
import { isPlaceholder, scopeOf, withoutTheRest } from '../merged.ts';
import { notesFrom, reasonFor } from '../results.ts';
import {
  endOfRound,
  failedAsFindings,
  hasUnasked,
  listFor,
  NO_ROUNDS,
  openPoints,
  type Reviewed,
  type Rounds,
  wasNoDanger,
  whoFoundDanger,
} from '../rounds.ts';
import type { Caller, Decision, Material } from '../rows.ts';
import { type Board, failures } from './board.ts';
import {
  allReviews,
  aside,
  certify,
  countedReviews,
  unanswered,
  unreadableCheck,
  waited,
} from './certifying.ts';
import { toCheck } from './claiming.ts';
import { goesToPerson } from './people-first.ts';
import { readStates } from './projects.ts';
import { confirmations, findPullRequest } from './releasing.ts';

/** What the reviews together mean, and whether the work is still wanted. */

/**
 * `hidden`: the signed statement says more than the predicate here, and only the maintainer may read that. `aside`: the
 * objection of somebody new, which counts only when somebody we know objects to the same.
 */
type Opened = CountedAttestation & { hidden: boolean; aside: boolean; person: string };

export interface Judgement {
  task: TaskEnvelope;
  changeset: Changeset;
  gate: GateResult;
  opened: Opened[];
  /** Statements that were fine when they arrived and cannot be opened by this version. Never skipped in silence. */
  unreadable: Material['attestations'];
}

/** Whether everything the task was based on still holds. Throws when GitHub cannot be read. */
export async function lookAgain(
  board: Board,
  material: Material,
  forRelease = false,
): Promise<{ checks: GateCheck[]; now: Project | null }> {
  const task = JSON.parse(material.envelope) as TaskEnvelope;
  if (task.pull_request) return board.pulls.freshness(task, material.repository);
  const outline = material.outline ? (JSON.parse(material.outline) as Changeset) : null;
  const project = await board.projects.read({
    ...material.repository,
    issue: task.issue.number,
    // The one file of a plan does not exist in the project.
    blob_paths: task.type === 'plan' ? [] : (outline?.files.map((file) => file.path) ?? []),
  });
  const issue = project?.issue ?? null;
  const checks = checkFreshness({
    task,
    changeset: outline,
    repo: project?.repo ?? null,
    issue,
    issue_digest: issue && (await issueContentDigest(issue)),
    policy: project ? asPolicyResult(project.consent) : await parsePolicy(null),
    head_blobs: project?.blobs ?? {},
    own_pull_request: null,
    for_release: forRelease,
    labelled_at: material.labelled_at,
  });
  const refused = project ? sentencesOf(refusals(project)) : [];
  if (refused.length > 0) checks.push({ id: 'consent', status: 'fail', detail: refused.join('; ') });
  // Whoever takes a name that somebody gave up gets no work that was begun for the other project.
  if (project && ![null, project.project_id].includes(material.project_id))
    checks.push({ id: 'consent', status: 'fail', detail: 'another project has this name now' });
  return { checks, now: project };
}

/** The project as it is now, if everything still holds. Otherwise the task is cancelled. */
export async function stillWanted(board: Board, material: Material): Promise<OpenIssue | null> {
  const { checks, now } = await lookAgain(board, material);
  if (failures(checks).length === 0) return now as OpenIssue;
  await board.store.cancelTask(material.task.id, material.task.version, checks);
  return null;
}

export async function judge(board: Board, material: Material): Promise<Judgement> {
  const task = JSON.parse(material.envelope) as TaskEnvelope;
  const changeset = JSON.parse(material.changeset!) as Changeset;
  // From here on, everything can reach the author or the public.
  const scope = scopeOf(task, changeset);
  const statements = await Promise.all(
    material.attestations.map(async (item) => {
      const opened: OpenedAttestation | null = await openAttestation(
        JSON.parse(item.envelope),
        item.public_key,
      );
      if (!opened || opened.predicate.lease_id !== item.lease_id) return item;
      const predicate = withoutTheRest(opened.predicate, item.role, scope, item.withheld);
      const hidden = predicate !== opened.predicate;
      const { by, role: assigned_role, familiar, person } = item;
      return { ...opened, predicate, hidden, by, assigned_role, familiar, person };
    }),
  );
  const read = statements.flatMap((item) => ('predicate' in item ? [item] : []));
  const objecting = read.filter(({ predicate }) => objection(predicate) !== null);
  const author = (material.implementer_login ?? task.pull_request?.author ?? '').toLowerCase();
  const authors = new Set([author, ...material.writers.map(({ owner }) => owner)]);
  // With a check of their own, whoever wrote the change could set aside what somebody said against it.
  const onlyAuthor = (role: string): boolean => {
    const agreed = read.filter(
      (one) =>
        one.familiar !== 'new' && one.assigned_role === role && !objecting.includes(one) && !one.by.revoked,
    );
    return agreed.length > 0 && agreed.every(({ by }) => authors.has(by.owner.toLowerCase()));
  };
  // Otherwise one account after the other could stop every change. The gate then misses a review of this kind, so a
  // seat opens for somebody known, and whatever that one says decides.
  const opened = read.map(({ familiar, ...item }) => ({
    ...item,
    aside:
      familiar === 'new' &&
      objection(item.predicate) !== null &&
      !onlyAuthor(item.assigned_role) &&
      !objecting.some((one) => one.familiar !== 'new' && one.assigned_role === item.assigned_role),
  }));
  const unreadable = statements.flatMap((item) => ('predicate' in item ? [] : [item]));
  const counted = opened.filter(({ aside }) => !aside);
  return { task, changeset, opened, unreadable, gate: applyRules(board, material, task, changeset, counted) };
}

/** `left`: the role of each objection whose statement is gone. */
export function applyRules(
  board: Board,
  material: Material,
  task: TaskEnvelope,
  changeset: Changeset,
  attestations: CountedAttestation[],
  left = leftObjections(material),
): GateResult {
  return evaluateGate({
    task,
    task_digest: material.task.task_digest,
    candidate_digest: material.task.candidate_digest!,
    changeset,
    implementer: material.implementer ?? outsider(board, task),
    writers: material.writers.map(({ owner }) => owner),
    left_objections: left,
    attestations,
    approved_recipes: board.config.approved_recipes,
    ...(material.static_checks ? { static_checks: material.static_checks } : {}),
    now: board.now(),
  });
}

export const leftObjections = ({ task }: Material): ReviewRole[] => JSON.parse(task.left_objections);

/** Who made a pull request that existed before. They are no part of this network, so only their name counts. */
function outsider(board: Board, { pull_request: pull }: TaskEnvelope): Participant {
  return {
    device_id: 'outside',
    owner: pull?.author ?? '',
    standing: board.config.simulated ? 'simulated' : 'verified',
    revoked: false,
  };
}

export async function evaluate(board: Board, material: Material): Promise<void> {
  const { task } = material;
  const { checks: freshness, now: project } = await lookAgain(board, material);
  if (failures(freshness).length > 0) {
    await board.store.cancelTask(task.id, task.version, freshness);
    return;
  }
  const judgement = await judge(board, material);
  const { gate, opened } = judgement;
  const lost = judgement.unreadable.filter((item) => item.fills && !item.by.revoked);
  // An approval can be given again by somebody else. What an objection said cannot, so the work starts over.
  if (lost.some((item) => item.objects || item.role === 'implementer')) {
    await board.store.cancelTask(task.id, task.version, [...freshness, unreadableCheck(lost, 'fail')]);
    return;
  }
  if (lost.length > 0) {
    await board.store.repeatReviews(
      task.id,
      task.version,
      lost.map((item) => item.lease_id),
    );
    return;
  }
  const event = {
    qualified: 'gate_qualified',
    changes_requested: 'gate_changes_requested',
    rejected: 'gate_rejected',
    pending: null,
  } as const;
  const reviews = countedReviews(opened);
  if (waitsForOthers(material, gate, reviews, board.now())) {
    await board.store.applyDecision(task.id, task.version, HOLD);
    return;
  }
  const { policy } = judgement.task;
  // Before the last look, which nobody should waste on a version that goes back.
  const unasked = hasUnasked(material.rounds) && (gate.decision === 'qualified' || waitsForFinal(gate));
  const reports = !unasked && goesToMaintainer(material, gate);
  const round =
    unasked || (gate.decision === 'changes_requested' && !reports)
      ? endOfRound(
          material.rounds,
          reviews,
          policy,
          task.type === 'plan' ? null : judgement.changeset.files.map(({ path }) => path),
        )
      : null;
  const checks = [
    ...gate.checks,
    ...freshness,
    ...aside(material, opened),
    ...waited(material, opened),
    ...unanswered(material),
  ];
  const trusted = finalReviewers(
    judgement.task,
    material.implementer_login ?? '',
    material.writers.map(({ owner }) => owner),
  );
  const decision: Decision = {
    ...{ hold: false, round, danger: dangerIn(material, opened, reviews) },
    event: reports ? 'check_reported' : event[gate.decision],
    checks,
    missing: gate.decision === 'pending' ? missingReviews(gate, judgement.task, trusted) : [],
    looked_last: lookedLast(gate.reviewers, trusted),
    to_check: waitsForFinal(gate) ? JSON.stringify(toCheck(gate, opened)) : null,
    feedback: JSON.stringify(feedback(gate, reviews, round?.rounds ?? NO_ROUNDS)),
    confirmations: confirmations(project, task.type),
    simulated: gate.simulated,
    evidence: null,
    reason: reports ? reasonFor(gate, opened) : null,
    notes: reports ? notesFrom(judgement.task, checks, opened) : [],
    tests_run: testsRan(policy, opened),
  };
  // A board that works with real identities never vouches for a simulated result.
  if ((reports || gate.decision === 'qualified') && (!gate.simulated || board.config.simulated))
    decision.evidence = await certify(board, material, judgement, freshness);
  await board.store.applyDecision(task.id, task.version, decision);
}

/** Compares one open task with GitHub and moves it if something happened there. */
export async function recheck(board: Board, taskId: string): Promise<void> {
  const material = await board.store.material(taskId);
  if (!material) return;
  const { task } = material;
  if (task.state === 'submitted') {
    await readStates(board, material.repository, await board.store.openPullRequests(task.repo));
    return;
  }
  if (task.state === 'independent_review' && task.evaluate === 1) return evaluate(board, material);
  if (await findPullRequest(board, material)) return;
  const project = await stillWanted(board, material);
  if (!project || (await goesToPerson(board, material, project))) return;
  const asked = task.state === 'qualified' ? confirmations(project, task.type) : null;
  await board.store.markChecked(taskId, task.version, asked);
}

export async function taskStatus(board: Board, caller: Caller, taskId: string): Promise<TaskStatus> {
  const { status, check } = await board.store.taskStatus(caller, taskId);
  if (!check) return status;
  await board.quietly('recheck', () => recheck(board, taskId));
  return (await board.store.taskStatus(caller, taskId)).status;
}

/**
 * As a report, whatever it says. An existing pull request has no author here who could correct it. A plan goes back for
 * two corrections. After that the objections stand next to it.
 */
function goesToMaintainer({ task: { type }, rounds }: Material, gate: GateResult): boolean {
  if (type === 'plan')
    return (
      gate.decision === 'qualified' ||
      (gate.decision === 'changes_requested' && rounds.versions > PLATFORM_LIMITS.maxRevisions)
    );
  return type === 'pull_request' && gate.decision !== 'pending';
}

/** Nothing is decided yet, and nobody has to read all of this for it. */
const HOLD: Decision = {
  ...{ hold: true, round: null, danger: null, event: null, checks: [], missing: [], looked_last: [] },
  ...{ feedback: '[]', confirmations: [], simulated: false, evidence: null, reason: null, notes: [] },
  ...{ to_check: null, tests_run: null },
};

/**
 * Two people have to say it for whom chance decided, and one of them has to be somebody whose word counts by itself. Whoever
 * can choose a review could bring a friend and take the work from somebody honest. So while there are too few people for
 * a draw, it stops nobody. A plan is only read, and nobody wrote an existing pull request for us.
 */
function dangerIn(
  { task, rounds, attestations }: Material,
  opened: Judgement['opened'],
  counted: Reviewed[],
): Decision['danger'] {
  if (task.type === 'plan' || task.type === 'pull_request') return null;
  const drawn = new Set(
    attestations.filter(({ assigned }) => assigned === 'chance').map(({ lease_id }) => lease_id),
  );
  const byChance = allReviews(opened).filter(({ predicate }) => drawn.has(predicate.lease_id));
  if (whoFoundDanger(rounds, byChance).size > 1 && whoFoundDanger(rounds, counted).size > 0) return 'found';
  return wasNoDanger(rounds, counted) ? 'was_none' : null;
}

/**
 * Somebody objects, and others have not finished yet. Everybody looks first, so that the next version repairs all of it
 * at once. When the tests or an automatic check failed, their reviews would be about something that has to change anyway.
 */
function waitsForOthers(
  { task, open_seats, static_checks }: Material,
  gate: GateResult,
  reviews: Reviewed[],
  now: number,
): boolean {
  if (gate.decision !== 'changes_requested' || (task.decide_at !== null && task.decide_at <= now))
    return false;
  // Whoever asked for a check of an existing pull request wants people to look at it, whatever a pattern says.
  const known = new Set(task.type === 'pull_request' ? static_checks?.map(({ id }) => id) : []);
  known.add('no_objection');
  if (gate.checks.some(({ id, status }) => status === 'fail' && !known.has(id))) return false;
  const objecting = reviews.filter(({ predicate }) => objection(predicate) !== null);
  if (objecting.some(({ role }) => role === 'test_run')) return false;
  const last = objecting.some(({ role }) => role === 'final');
  return open_seats.some((role) => last || role !== 'final');
}

/** Null when the project has no tests, so that nobody misses them. */
const testsRan = (policy: Policy, opened: CountedAttestation[]): boolean | null =>
  untested(policy)
    ? null
    : opened.some(
        ({ by, assigned_role, predicate }) =>
          assigned_role === 'test_run' && !by.revoked && predicate.test_run !== null,
      );

/** What the next writer gets to read: failed checks that no point explains, the points, and small remarks. No names. */
function feedback(gate: GateResult, reviews: Reviewed[], rounds: Rounds): Finding[] {
  const findings = reviews.flatMap(({ predicate }) => predicate.findings);
  const hints = findings.filter(isPlaceholder);
  const explained = openPoints(rounds).length + hints.length > 0;
  const failed = gate.checks.filter(({ id }) => !(id === 'no_objection' && explained));
  const remarks = findings.filter((finding) => !isSerious(finding) && !isPlaceholder(finding));
  return listFor(failedAsFindings(failed), rounds, [...hints, ...remarks]);
}

/** The gate can ask for more than one review of a kind, for example when two test runs contradict each other. */
function missingReviews(
  gate: GateResult,
  task: TaskEnvelope,
  trusted: ReturnType<typeof finalReviewers>,
): ReviewRole[] {
  const { checks } = gate;
  if (waitsForFinal(gate)) {
    const wanted = Math.min(task.policy.quality.final_checks ?? 1, trusted.size);
    // At least one, because an objection that was set aside asks for another.
    return Array<ReviewRole>(Math.max(1, wanted - lookedLast(gate.reviewers, trusted).length)).fill('final');
  }
  const missing = new Set(checks.filter(({ status }) => status === 'missing').map(({ id }) => id));
  const roles: ReviewRole[] = [];
  if (missing.has('correctness_review')) roles.push('correctness');
  if (missing.has('security_review')) roles.push('security');
  if (missing.has('independent_test_run')) roles.push('test_run');
  return roles.length === 0 && missing.has('review_threshold') ? ['correctness'] : roles;
}
