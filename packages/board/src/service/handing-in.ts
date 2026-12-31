import { touches } from '@invitedhands/interop';
import {
  ApiError,
  type AttestationAnswer,
  AttestationRequestSchema,
  type CandidateAnswer,
  CandidateRequestSchema,
  type Changeset,
  CLOCK_AHEAD_MS,
  canonicalJson,
  endsInReport,
  type Finding,
  type GateCheck,
  hasPossibleTimes,
  isSerious,
  type Lease,
  LeaseActionSchema,
  type OpenedAttestation,
  objection,
  openNewAttestation,
  PLATFORM_LIMITS,
  type Predicate,
  plannedCommands,
  type ReviewRole,
  say,
  sha256,
  statementsOf,
  staticChecks,
  type TaskEnvelope,
  toldIn,
  utf8,
  wasToldMore,
} from '@invitedhands/protocol';
import { changesetText, outlineText } from '../changeset.ts';
import {
  forMaintainer,
  givesAway,
  oneLineOf,
  publicFlaw,
  rejectsWithoutReason,
  type Scope,
  scopeOf,
} from '../merged.ts';
import { fullHour } from '../results.ts';
import { surelyShown } from '../rounds.ts';
import type { Caller, LeaseContext, PrivateNoteRow } from '../rows.ts';
import { type Board, parse } from './board.ts';
import { requireSame } from './claiming.ts';
import { recheck } from './deciding.ts';
import { arrivalOf, receiptFor, requireKnownLine } from './recording.ts';

/** What somebody hands in: a change or a review. */

/** Something that only the maintainer may know. `part`: the part whose review it was, when it is about a whole goal. */
export interface PrivateNote {
  number: number;
  part: number | null;
  /** False for a remark next to an approval. */
  objects: boolean;
  at: number;
  /** When somebody with a say in the project read it first. */
  read_at: number | null;
  said: string[];
}

export async function renew(board: Board, caller: Caller, leaseId: string, body: unknown): Promise<Lease> {
  const { fence } = parse(LeaseActionSchema, body);
  const { lease, look } = await board.store.renewLease(caller, leaseId, fence);
  if (look === null) return lease;
  await board.quietly('recheck', () => recheck(board, look));
  // Says why, when the job has just ended.
  return (await board.store.renewLease(caller, leaseId, fence)).lease;
}

export async function releaseLease(
  board: Board,
  caller: Caller,
  leaseId: string,
  body: unknown,
): Promise<{ released: true }> {
  const { fence, reason = null } = parse(LeaseActionSchema, body);
  await board.store.releaseLease(caller, leaseId, fence, reason);
  return { released: true };
}

function isStandard(board: Board, predicate: Predicate): boolean {
  return predicate.recipe_digest !== null && board.config.approved_recipes.includes(predicate.recipe_digest);
}

/** Otherwise a reviewer could follow words of the project, and nobody who reads the evidence would know. */
async function hidesWords(
  told: readonly string[] = [],
  { said, granted_at }: Pick<LeaseContext, 'said' | 'granted_at'>,
): Promise<boolean> {
  const shown = await toldIn(surelyShown({ said }, granted_at ?? 0));
  return shown.some((one) => !told.includes(one));
}

/** A statement is stored only when it is about exactly the work this lease was granted for. */
async function openBound(
  board: Board,
  envelope: unknown,
  context: LeaseContext,
  leaseId: string,
  candidate: string,
): Promise<Predicate> {
  const opened = await openNewAttestation(envelope, context.public_key);
  if (!opened)
    throw new ApiError(
      'unprocessable',
      say('statement_refused'),
      'It is malformed or not signed by this computer.',
    );
  const problem = bindingProblem(opened, context, leaseId, candidate, board.now());
  if (problem) throw new ApiError('unprocessable', say('statement_refused'), `It ${problem}.`);
  if (context.delivered) return opened.predicate;
  await requireKnownLine(board, opened.predicate.record);
  // Otherwise one reviewer could make the evidence of a good change look wrong to everybody who checks it.
  if (await wasToldMore(opened.predicate.told, context.said))
    throw new ApiError('unprocessable', say('statement_refused'), 'It names words that this job never had.');
  // Whoever runs the tests is never shown such words.
  if (context.role !== 'test_run' && (await hidesWords(opened.predicate.told, context)))
    throw new ApiError(
      'unprocessable',
      say('statement_refused'),
      'It does not name the words of the project that this job had. Bring the program up to date.',
    );
  return opened.predicate;
}

export async function candidate(
  board: Board,
  caller: Caller,
  leaseId: string,
  body: unknown,
): Promise<CandidateAnswer> {
  const request = parse(CandidateRequestSchema, body);
  const changeset = changesetText(request.changeset);
  const bytes = utf8.encode(changeset);
  if (bytes.length > PLATFORM_LIMITS.candidateBytes) throw new ApiError('too_large', say('too_large'));
  const digest = await sha256(bytes);
  const context = await board.store.leaseContext(caller, leaseId, request.fence);
  const attestation = canonicalJson(request.attestation);
  if (context.delivered) {
    requireSame(context, attestation);
    const { status } = await board.store.taskStatus(caller, context.task_id);
    return { ...status, ...(await receiptFor(board, request.attestation, context.delivered)) };
  }
  if (context.role !== 'implementer') throw new ApiError('forbidden', say('other_kind_of_job'));
  const predicate = await openBound(board, request.attestation, context, leaseId, digest);
  // The gate would refuse it anyway. Saying so now saves three other people their work.
  if (!isStandard(board, predicate)) throw new ApiError('unprocessable', say('setup_not_known'));
  const own = objection(predicate);
  if (own) throw new ApiError('unprocessable', say('against_itself'), `(${own})`);
  const task = JSON.parse(context.envelope) as TaskEnvelope;
  requireReal(board, task, predicate);
  const flaw = publicFlaw(predicate, scopeOf(task, request.changeset));
  if (flaw) throw new ApiError('unprocessable', say('names_a_flaw_elsewhere'), `Your own statement ${flaw}.`);
  const based = request.changeset.baseline_commit === task.baseline.commit;
  const binding: GateCheck = {
    id: 'baseline_binding',
    status: based ? 'pass' : 'fail',
    detail: based ? task.baseline.commit : 'candidate targets a different baseline commit',
  };
  const arrival = await arrivalOf(board, request.attestation);
  const { status, received_at } = await board.store.registerCandidate(caller, {
    lease: { id: leaseId, fence: request.fence },
    candidate: {
      digest,
      changeset,
      outline: outlineText(request.changeset),
      attestation,
      tested: testRunProblem(predicate, task) === null,
      policy: task.policy,
    },
    checks: { fixed: staticChecks(task.policy, task.type, request.changeset), other: [binding] },
    arrival,
  });
  const arrived = { nonce: arrival?.nonce ?? null, received_at };
  return { ...status, ...(await receiptFor(board, request.attestation, arrived)) };
}

/** It would leave a change without a release. Here it would leave the maintainer without the report. */
function requireReal(board: Board, { type }: TaskEnvelope, { mode }: Predicate): void {
  if (endsInReport(type) && mode === 'simulated' && !board.config.simulated)
    throw new ApiError('unprocessable', say('only_simulated'));
}

/** Without a place nobody can tell whether it was there before, and the reviewer's program would object. */
const WHERE_IS_IT =
  'A serious remark for the maintainer names no file. Name the file that it is about, or object to this change.';

/** The answer depends only on the statement itself. It never says how the candidate is doing. */
export async function attest(
  board: Board,
  caller: Caller,
  leaseId: string,
  body: unknown,
): Promise<AttestationAnswer> {
  const request = parse(AttestationRequestSchema, body);
  const { for_maintainer: remarks = [] } = request;
  const context = await board.store.leaseContext(caller, leaseId, request.fence, remarks.length > 0);
  const envelope = canonicalJson(request.attestation);
  if (context.role === 'implementer') throw new ApiError('forbidden', say('other_kind_of_job'));
  if (context.delivered) requireSame(context, envelope);
  const candidate = context.candidate_digest;
  if (!candidate) throw new ApiError('gone', say('job_gone'));
  const predicate = await openBound(board, request.attestation, context, leaseId, candidate);
  const counts = predicate.verdict !== 'inconclusive' && isStandard(board, predicate);
  if (context.delivered)
    return { accepted: true, counts, ...(await receiptFor(board, request.attestation, context.delivered)) };
  if (context.change === null) throw new ApiError('gone', say('job_gone'));
  const task = JSON.parse(context.envelope) as TaskEnvelope;
  requireReal(board, task, predicate);
  const problem = predicate.verdict === 'pass' ? approvalProblem(predicate, context, task) : null;
  if (problem) throw new ApiError('unprocessable', say('approval_incomplete'), problem);
  const change = JSON.parse(context.change) as Changeset;
  const scope = scopeOf(task, change);
  const flaw = publicFlaw(predicate, scope) ?? givesAway(predicate, remarks);
  if (flaw) throw new ApiError('unprocessable', say('names_a_flaw_elsewhere'), `The review ${flaw}.`);
  // The gate has to see what the change itself does wrong. The rest of that question only the reviewer can answer.
  if (remarks.some((remark) => touches(change, remark)))
    throw new ApiError('unprocessable', say('remark_is_about_the_change'));
  const objects = objection(predicate) !== null;
  if (!objects && remarks.some((remark) => remark.path === null && isSerious(remark)))
    throw new ApiError('unprocessable', say('approval_incomplete'), WHERE_IS_IT);
  const withheld = remarks.length > 0 && rejectsWithoutReason(predicate);
  const arrival = await arrivalOf(board, request.attestation);
  const report = {
    candidate_digest: candidate,
    envelope,
    counts,
    objects,
    withheld,
    for_maintainer: notesFor(board, task, context.role, predicate, scope, { remarks, withheld }),
    simulated: predicate.mode === 'simulated',
  };
  const { evaluate, received_at } = await board.store.recordAttestation(
    caller,
    leaseId,
    request.fence,
    report,
    arrival,
  );
  // The statement is stored. If the decision cannot be made now, maintenance makes it later.
  if (evaluate) await board.quietly('evaluate', () => recheck(board, evaluate));
  const arrived = { nonce: arrival?.nonce ?? null, received_at };
  return { accepted: true, counts, ...(await receiptFor(board, request.attestation, arrived)) };
}

/** Made-up words are nothing to disturb a real maintainer with. */
function notesFor(
  board: Board,
  { part, issue }: TaskEnvelope,
  role: ReviewRole,
  predicate: Predicate,
  scope: Scope,
  { remarks, withheld }: { remarks: Finding[]; withheld: boolean },
): Pick<PrivateNoteRow, 'goal' | 'objects' | 'said'> | null {
  if (predicate.mode === 'simulated' && !board.config.simulated) return null;
  const objected = forMaintainer(predicate, role, scope, withheld);
  const said = [...objected, ...remarks.map(oneLineOf)];
  if (said.length === 0) return null;
  return {
    goal: part?.last ? part.goal : issue.number,
    objects: withheld || objected.length > 0 ? 1 : 0,
    said: JSON.stringify(said),
  };
}

function bindingProblem(
  opened: OpenedAttestation,
  context: LeaseContext,
  leaseId: string,
  candidate: string,
  now: number,
): string | null {
  const { predicate } = opened;
  const task = JSON.parse(context.envelope) as TaskEnvelope;
  if (predicate.role !== context.role) return 'claims a different role than the one assigned';
  if (predicate.lease_id !== leaseId) return 'belongs to a different lease';
  if (opened.candidate !== candidate) return 'is about a different change';
  // Otherwise anybody could put this work under another account later. Simulated people have no account.
  if ((predicate.account ?? null) !== context.account)
    return predicate.account === undefined
      ? 'does not name the account of this computer. Bring the program up to date, and connect this computer again'
      : 'names a different account than the one of this computer';
  if (predicate.task_digest !== context.task_digest) return 'is about a different task';
  if (predicate.policy_digest !== task.policy_digest) return 'is about a different policy';
  if (predicate.baseline_commit !== task.baseline.commit) return 'is about a different baseline';
  // The gate ignores statements with impossible times. Refusing them here tells the device about its clock.
  if (!hasPossibleTimes(predicate, now)) return 'has impossible times';
  // The time decides whether the project did it instead of a volunteer, so nobody writes down an older one. Our program
  // writes down only the hour.
  if (context.granted_at !== null && predicate.finished_at + CLOCK_AHEAD_MS < fullHour(context.granted_at))
    return 'was finished before this job was given out. The clock of this computer may be wrong';
  return null;
}

/**
 * The gate would ignore an unfinished approval, or blame the change for a run that proves nothing. Either way the seat
 * would be taken, so such an approval is not accepted.
 */
function approvalProblem(
  predicate: Predicate,
  { role, open_points }: Pick<LeaseContext, 'role' | 'open_points'>,
  task: TaskEnvelope,
): string | null {
  // Nobody looks whether everybody may read it. Our program never sends it with an approval.
  if (predicate.next_step) return 'An approval does not say how the work goes on. Leave out next_step.';
  if (role === 'test_run') {
    const problem = testRunProblem(predicate, task);
    return problem && `The test results ${problem}.`;
  }
  if (role === 'security' && task.part?.last && !predicate.unread)
    return 'The security review of the last part of a goal covers all parts. It has to name the files that were not read.';
  if ((predicate.earlier?.length ?? 0) !== open_points)
    return `The review has to say something about each of the ${open_points} problems that earlier reviews of this change found.`;
  const statements = statementsOf(task, role);
  return (predicate.checklist?.length ?? 0) === statements.length
    ? null
    : `The review has to answer each of the ${statements.length} points in the checklist of this project.`;
}

function testRunProblem(predicate: Predicate, { policy }: TaskEnvelope): string | null {
  const profile = policy.quality.test_profile;
  const run = predicate.test_run;
  if (!run) return 'are missing';
  if (run.profile !== profile) return `come from the profile ${run.profile}; this policy needs ${profile}`;
  if (!run.baseline) return 'do not include the unchanged baseline';
  const commands = (run.commands ?? []).map(({ kind, run: command }) => ({ kind, run: command }));
  if (canonicalJson(commands) !== canonicalJson(plannedCommands(policy)))
    return 'do not come from exactly the commands in the policy';
  const loose = run.sandbox.kind === 'none' || run.sandbox.strength === 'none';
  if (predicate.mode === 'live' && (run.sandbox.kind === 'simulated' || loose))
    return 'were made without isolation';
  return null;
}
