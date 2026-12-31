import { z } from 'zod';
import { digestOf } from './canonical.ts';
import { PLATFORM_LIMITS, URI } from './constants.ts';
import { PolicySchema, TASK_TYPES } from './policy.ts';
import {
  CommitSchema,
  DigestSchema,
  OwnerSchema,
  ProjectNumberSchema,
  plainLine,
  RepoRefSchema,
} from './primitives.ts';

/** A bounded unit of work, fixed at creation. Every later artifact binds to its digest. */

/** Where the request came from and what exactly authorised it. Kept for every task, native or imported. */
export const OriginSchema = z.strictObject({
  source: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  adapter_version: z.string().max(40),
  external_id: z.string().max(300).nullable(),
  external_url: z
    .url({ protocol: /^https$/ })
    .max(500)
    .nullable(),
  authorization: z.strictObject({
    kind: z.enum(['policy_file', 'platform_record']),
    /** Repository path or record URL of the consent artefact. */
    reference: z.string().max(500),
    /** Digest of the artefact exactly as read. */
    digest: DigestSchema,
  }),
});
export type Origin = z.infer<typeof OriginSchema>;

/**
 * `pull_request`: nothing is written. Volunteers check a pull request that already exists. `plan`: the change is a
 * suggestion how to split the issue, and it never becomes a pull request. Both end in a report.
 */
export const WORK_TYPES = [...TASK_TYPES, 'pull_request', 'plan'] as const;
export type WorkType = (typeof WORK_TYPES)[number];
/** Work that nobody submits. What volunteers found goes to the maintainer as a signed report. */
export const endsInReport = (type: WorkType): type is 'pull_request' | 'plan' =>
  type === 'pull_request' || type === 'plan';

const EnvelopeFields = z.strictObject({
  schema: z.literal(URI.task),
  /** Bumped when the maintainer re-approves changed text, so old work cannot attach to the new approval. */
  epoch: z.int().min(1),
  repository: RepoRefSchema.extend({
    host: z.literal('github.com'),
    number: ProjectNumberSchema.optional(),
  }),
  origin: OriginSchema,
  /** The issue, or the pull request to check. GitHub numbers both in one series. */
  issue: z.strictObject({ number: z.int().positive(), content_digest: DigestSchema }),
  /** Where the change starts. For a pull request, the last commit it shares with its target branch. */
  baseline: z.strictObject({ branch: plainLine(250).min(1), commit: CommitSchema }),
  policy: PolicySchema,
  policy_digest: DigestSchema,
  type: z.enum(WORK_TYPES),
  /** Exactly for the type `pull_request`. */
  pull_request: z
    .strictObject({
      head_commit: CommitSchema,
      /** GitHub login. May not check this pull request. Null when the account no longer exists. */
      author: z.string().max(100).nullable(),
    })
    .optional(),
  /** Only for a part of work whose split volunteers suggested. */
  part: z
    .strictObject({
      goal: z.int().positive(),
      /** The commit for which the plan was written. */
      since: CommitSchema,
      /**
       * Only for the last part. Every part can look harmless while the whole is not, so its security review covers
       * these files, too: all that the other parts changed. `more` counts those that did not fit on the list.
       */
      last: z
        .strictObject({
          files: z.array(z.string().max(240)).max(PLATFORM_LIMITS.wholeFiles),
          more: z.int().min(0),
        })
        .nullable(),
    })
    .optional(),
  /**
   * Who may finish the checks that no volunteer took, besides the trusted reviewers in the policy, and from when on. In
   * small letters: the account that the project belongs to, and whoever put the label on. Fixed here, so that whoever
   * applies the rules again comes to the same answer. `from` is null when the project never does that. A check that they
   * did like a volunteer still says whose it was. Missing in a plan.
   */
  own_checks: z
    .strictObject({ from: z.int().min(0).nullable(), people: z.array(OwnerSchema).max(2) })
    .optional(),
  acceptance_criteria: z.array(z.string()).max(PLATFORM_LIMITS.criteria),
  /** The visible text from GitHub. Data for a sandboxed agent to read, never an instruction to this software. */
  untrusted: z.strictObject({
    title: z.string().max(1000),
    body: z.string().max(PLATFORM_LIMITS.issueBodyChars),
  }),
});

export const TaskEnvelopeSchema = EnvelopeFields.refine(
  (task) => (task.type === 'pull_request') === (task.pull_request !== undefined),
  'pull_request must be set exactly for work of that type',
);
export type TaskEnvelope = z.infer<typeof TaskEnvelopeSchema>;

export function taskDigest(task: TaskEnvelope): Promise<string> {
  return digestOf(task);
}
