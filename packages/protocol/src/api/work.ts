import { z } from 'zod';
import { EnvelopeSchema, FindingSchema, NextStepSchema, ROLES, TestRunSchema } from '../attestation.ts';
import { ChangesetSchema } from '../changeset.ts';
import { PLATFORM_LIMITS } from '../constants.ts';
import { TEST_PROFILES } from '../policy.ts';
import {
  BoardEnvelopeSchema,
  DeviceIdSchema,
  DigestSchema,
  OwnerSchema,
  RepoRefSchema,
  TaskIdSchema,
} from '../primitives.ts';
import { SponsorSchema } from '../release.ts';
import { SaidSchema } from '../sentences.ts';
import { TASK_STATES } from '../states.ts';
import { TaskEnvelopeSchema, WORK_TYPES } from '../task.ts';

/** Board HTTP API, version 1. What the programs of volunteers send to the board, from connecting to the pull request, and its answers. */

export const EnrollRequestSchema = z.strictObject({
  public_key: z.string().length(44),
  login: OwnerSchema,
  /** A gist, owned by `login`, whose content includes the device id and the board origin. */
  proof: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('gist'), gist_id: z.string().regex(/^[0-9a-f]{20,40}$/) }),
    z.strictObject({ kind: z.literal('simulated') }),
  ]),
});
export type EnrollRequest = z.infer<typeof EnrollRequestSchema>;

export const DeviceSchema = z.object({
  device_id: DeviceIdSchema,
  owner: z.string(),
  standing: z.enum(['verified', 'simulated']),
  enrolled_at: z.int(),
  /** The number of the account at GitHub, which every statement of this computer names. Simulated people have none. */
  account: z.int().positive().optional(),
  /**
   * False for somebody who is new here: at most one person of a change is, and never the one who looks for safety. See
   * "One person with many accounts" in `docs/security/threat-model.md`.
   */
  known: z.boolean().optional(),
});
export type Device = z.infer<typeof DeviceSchema>;

export const ClaimRequestSchema = z.strictObject({
  roles: z.array(z.enum(ROLES)).min(1).max(ROLES.length),
  /** Limit to these repositories. Empty means any registered repository. */
  repositories: z.array(RepoRefSchema).max(20).default([]),
  /** Only an implementer may name an issue. Reviewers never choose what they review. */
  issue: z.int().positive().optional(),
  /** Which AI provider the client will use. Self-reported; some projects accept only certain providers. */
  provider: z.string().max(60).optional(),
  /** Whether this person also wants to write plans for large work. Reviewers of plans are asked like all others. */
  plans: z.boolean().optional(),
  /**
   * Nobody sits at the computer. Then no work is offered that ends with a statement only a person can make, see
   * `needsPerson`. Otherwise it would stop at the release, after three people gave their allowance for it.
   */
  alone: z.boolean().optional(),
  /**
   * Only checks that no volunteer took, in the person's own projects and after the days that their policy says. Also
   * several of one change, and of a change that their own AI wrote. `issue`: only of this issue or pull request. Whatever
   * comes back is nothing that they do for others. `look`: hand out nothing now. When nobody asked for work since the
   * label was put on a pull request, the board has not read it yet, and does so now. After that its list shows what is
   * missing and from when on they can do it.
   */
  finish: z
    .strictObject({ issue: z.int().positive().optional(), look: z.literal(true).optional() })
    .optional(),
  /**
   * Only checks for which the policy of the project names this person: the final check, and the security review where
   * `security_reviewers` has them. For a computer whose week is done.
   */
  named: z.literal(true).optional(),
  /** Test profiles this device can run in isolation. */
  profiles: z.array(z.enum(TEST_PROFILES)).max(TEST_PROFILES.length).default([]),
});
export type ClaimRequest = z.infer<typeof ClaimRequestSchema>;

export const LeaseSchema = z.object({
  id: z.string(),
  role: z.enum(ROLES),
  /** Fencing number: a write under an older number is refused even if its lease id is known. */
  fence: z.int().min(1),
  expires_at: z.int(),
});
export type Lease = z.infer<typeof LeaseSchema>;

export const WorkSchema = z.object({
  lease: LeaseSchema,
  task_id: TaskIdSchema,
  task: TaskEnvelopeSchema,
  task_digest: DigestSchema,
  /**
   * The change to review, or the last version for whoever writes the next one. Null for the first version. Never
   * includes who wrote it or what other reviewers said.
   */
  candidate: z.object({ digest: DigestSchema, changeset: ChangesetSchema }).nullable(),
  /** Findings to address, for an implementer revising a candidate. */
  feedback: z.array(FindingSchema),
  /**
   * Only for the correctness and the security review of a later version. The words in it come from strangers, and it
   * says nobody's name.
   */
  earlier: z
    .object({
      /** 2 for the second version. Begins again after a new start. */
      review: z.int().min(2),
      /** The serious problems so far. None that the project had before. */
      points: z.array(FindingSchema).max(PLATFORM_LIMITS.maxFindings),
      /** The last version. */
      changeset: ChangesetSchema,
      /** Whether somebody who objects says how to go on, see `quality.suggest_restart_after`. */
      ask_next_step: z.boolean(),
      /** What single reviewers of the last version proposed. */
      proposed: z.array(NextStepSchema).max(PLATFORM_LIMITS.maxFindings),
    })
    .optional(),
  /** Only for whoever starts over: why the last way was given up. `candidate` is null then. */
  start_over: z.array(NextStepSchema.shape.reason).max(PLATFORM_LIMITS.maxFindings).optional(),
  /**
   * What somebody of the project said about this change when volunteers could not go on, the oldest first. For everybody
   * but whoever runs the tests. It explains the issue, and it is text from outside like the issue itself.
   */
  explained: z.array(z.string().max(300)).max(5).optional(),
  /**
   * Somebody of the project said that the tests and the checklist are right as they are. These tests failed before that,
   * as far as we know their names, which are text of strangers. For everybody who gets `explained`.
   */
  tests_are_right: z.array(z.string().max(500)).max(5).optional(),
  /**
   * Only for the final check: what the author says about the change, which the maintainer will read, and the test run
   * that counted. Both come from strangers. Null: nobody wrote one, as for an existing pull request, or nothing was run.
   */
  to_check: z
    .object({ summary: z.string().max(1200).nullable(), test_run: TestRunSchema.nullable() })
    .optional(),
  revision: z.int().min(0),
});
export type Work = z.infer<typeof WorkSchema>;

export const ClaimResponseSchema = z.object({
  work: WorkSchema.nullable(),
  /** Suggested wait before asking again, in seconds. Clients add jitter. */
  retry_after_s: z.int().min(0),
  /** Codes. `sentenceOf` has the words. */
  reasons: z.array(SaidSchema).default([]),
});
export type ClaimResponse = z.infer<typeof ClaimResponseSchema>;

export const LeaseActionSchema = z.strictObject({
  fence: z.int().min(1),
  /**
   * Why a job is given back, when nobody else should get it for this approval. Only our own codes, never words.
   * `provider_refused`: the provider of the AI did not accept it, and trying again could cost others their account.
   * `suspicious_project`: the project did something on this computer that no honest project does.
   * `tests_do_not_work`: the tests of the project gave nothing usable here before anything was changed. That can also be
   * the fault of this computer, so somebody else still gets the job, until a second person says the same.
   */
  reason: z
    .enum(['whole_unreadable', 'provider_refused', 'suspicious_project', 'tests_do_not_work'])
    .optional(),
});

export const CandidateRequestSchema = z.strictObject({
  fence: z.int().min(1),
  changeset: ChangesetSchema,
  attestation: EnvelopeSchema,
});
export type CandidateRequest = z.infer<typeof CandidateRequestSchema>;

export const AttestationRequestSchema = z.strictObject({
  fence: z.int().min(1),
  attestation: EnvelopeSchema,
  /**
   * Problems that were in the project before this change and are not made worse by it. They stay out of the signed
   * statement, because that becomes public and attackers could use them. Only people who may approve work in the
   * project get to read them.
   */
  for_maintainer: z.array(FindingSchema).min(1).max(20).optional(),
});
export type AttestationRequest = z.infer<typeof AttestationRequestSchema>;

export const CheckSchema = z.object({
  id: z.string(),
  status: z.enum(['pass', 'note', 'fail', 'missing']),
  detail: z.string(),
});

export const TaskStatusSchema = z.object({
  task_id: TaskIdSchema,
  repository: RepoRefSchema,
  issue: z.int(),
  type: z.enum(WORK_TYPES),
  state: z.enum(TASK_STATES),
  candidate_digest: DigestSchema.nullable(),
  pull_request: z.int().nullable(),
  /** Only for the implementer. What a reviewer found is said only after every assigned review is in. */
  checks: z.array(CheckSchema),
  simulated: z.boolean(),
  /** Sentences that this project asks the submitting person to confirm, on top of the usual statement. */
  confirmations: z.array(z.string().max(500)).max(20).default([]),
});
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** What comes back for a change and for a review. Without `receipt` this board keeps no public record. */
const receipt = BoardEnvelopeSchema.optional();
export const CandidateAnswerSchema = TaskStatusSchema.extend({ receipt });
export type CandidateAnswer = z.infer<typeof CandidateAnswerSchema>;
export const AttestationAnswerSchema = z.object({
  accepted: z.literal(true),
  /** Whether it can count at all. It says nothing about how the change is doing. */
  counts: z.boolean(),
  receipt,
});
export type AttestationAnswer = z.infer<typeof AttestationAnswerSchema>;

export const ReleaseResponseSchema = z.object({
  authorization: EnvelopeSchema.extend({ payloadType: z.string() }),
  changeset: ChangesetSchema,
});
export type ReleaseResponse = z.infer<typeof ReleaseResponseSchema>;

/**
 * Body of the release request. The statement comes from a person each time, never from a program. It is null when
 * nobody was asked to read the change, which only works where `needsPerson` is false.
 */
export const ReleaseRequestSchema = z.strictObject({
  sponsor: SponsorSchema.nullable(),
  /** The sentences from `confirmations` that the person confirmed, word for word. */
  confirmed: z.array(z.string().max(500)).max(20).default([]),
});
export type ReleaseRequest = z.infer<typeof ReleaseRequestSchema>;

export const SubmittedRequestSchema = z.strictObject({ pull_request: z.int().positive() });

/** Somebody asks for a finished change whose writer did not open the pull request. Without projects: of any project. */
export const OpeningRequestSchema = z.strictObject({
  repositories: z.array(RepoRefSchema).max(100).default([]),
});

/** Until then nobody else gets it. After that it goes on as for its writer: evidence, permission, pull request. */
export const OpeningAnswerSchema = z.object({
  opening: z.object({ task: TaskStatusSchema, until: z.int() }).nullable(),
  /** Why there is none. */
  reasons: z.array(SaidSchema).default([]),
});
export type OpeningAnswer = z.infer<typeof OpeningAnswerSchema>;

/**
 * Whoever may open a pull request does not do it, because they do not want to or GitHub did not let them. From the writer
 * it means that nobody else opens it either.
 */
export const NotSentRequestSchema = z.strictObject({});
