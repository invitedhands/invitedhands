import { z } from 'zod';
import { ChecklistAnswerSchema, EnvelopeSchema, FindingSchema, PredicateSchema } from '../attestation.ts';
import { digestOf } from '../canonical.ts';
import { ChangesetSchema } from '../changeset.ts';
import { laterFields, withLater } from '../later.ts';
import { CommitSchema, DigestSchema, OwnerSchema, RepoRefSchema } from '../primitives.ts';
import { TaskEnvelopeSchema } from '../task.ts';
import { CheckSchema } from './work.ts';

/** Board HTTP API, version 1. The evidence behind a finished change, which everybody can read and check again, and the preview of one. */

/**
 * Where anybody can read at GitHub that an account and a key belong together: a small text that this account wrote.
 * It goes by the number of the account and the exact version of the text, because names change hands and texts change.
 */
export const AccountProofSchema = z.strictObject({
  account: z.int().positive(),
  gist: z.string().regex(/^[0-9a-f]{20,40}$/),
  version: CommitSchema,
});
export type AccountProof = z.infer<typeof AccountProofSchema>;

/** An answer of the project about a change that went back, see `AnswerRequest`. The evidence has them for everybody. */
export const SaidByProjectSchema = z.object({
  /** Null when this account has deleted its data. */
  by: OwnerSchema.nullable(),
  /** Null when it was "the tests and the checklist are right as they are". */
  words: z.string().max(300).nullable(),
  /** Then these are the tests, as far as we know their names. */
  tests: z.array(z.string().max(500)).max(5),
});
export type SaidByProject = z.infer<typeof SaidByProjectSchema>;

const EvidenceCheckSchema = z.strictObject(CheckSchema.shape);
/** The evidence as this version knows it. To read some, use `EvidenceSchema`. */
export const EvidenceFieldsSchema = z.strictObject({
  schema: z.literal('urn:invitedhands:evidence:v1'),
  task: TaskEnvelopeSchema,
  task_digest: DigestSchema,
  candidate_digest: DigestSchema,
  changeset: ChangesetSchema,
  gate: z.strictObject({
    decision: z.enum(['qualified', 'pending', 'changes_requested', 'rejected']),
    simulated: z.boolean(),
    checks: z.array(EvidenceCheckSchema),
    residual_findings: z.array(FindingSchema),
    /** The maintainer's statements with the answers, when the policy has a checklist. */
    checklist: z
      .array(
        ChecklistAnswerSchema.safeExtend({
          role: z.enum(['correctness', 'security', 'final']),
          statement: z.string(),
        }),
      )
      .optional(),
  }),
  attestations: z.array(
    z.strictObject({
      envelope: EnvelopeSchema,
      public_key: z.string(),
      owner: z.string(),
      standing: z.enum(['verified', 'simulated']),
      assigned_role: PredicateSchema.shape.role,
      /** Missing for simulated people, and then nothing at GitHub can confirm who signed. */
      proof: AccountProofSchema.optional(),
    }),
  ),
  freshness: z.array(EvidenceCheckSchema),
  /** Only when the change went back before: what happened until this version. As the board says it, like `freshness`. */
  earlier: z
    .strictObject({
      versions: z.int().positive(),
      /** Who wrote them. `part`: something of theirs can still be in this version. Nobody who has deleted their data. */
      writers: z.array(z.strictObject({ owner: OwnerSchema, part: z.boolean() })).max(100),
      /**
       * Serious problems that all reviewers of the next version called none. `review`: whose. `said`: words of a
       * stranger, or null when only the maintainer may read them: about safety, or another file than those of the change.
       */
      never_right: z
        .array(z.strictObject({ review: z.int().positive(), said: z.string().max(1000).nullable() }))
        .max(100),
      /** What writers and reviewers read in the name of the project, the oldest first. */
      said: z.array(SaidByProjectSchema).max(30).optional(),
    })
    .optional(),
  /** Signed by the board: the certificate of a change, or the report about an existing pull request. */
  certificate: EnvelopeSchema.extend({ payloadType: z.string() }),
  decided_at: z.int(),
});
export type Evidence = z.infer<typeof EvidenceFieldsSchema>;
/**
 * Everything a maintainer needs to check a result without trusting the board's summary. Fields that came later stay in
 * it, or its fingerprint would be another one.
 */
export const EvidenceSchema = withLater(EvidenceFieldsSchema, [
  '',
  'gate',
  'attestations',
  'freshness',
  'earlier',
]);

/** What in the evidence came with a later version of the board. Nobody here checked it. */
export const laterInEvidence = (evidence: Evidence): string[] => laterFields(EvidenceFieldsSchema, evidence);

/**
 * One finished change for a project that only wants previews. It says neither who worked on it nor under which code it
 * is stored, and nobody signed it: nobody may take it for a change that can be sent.
 */
export const PreviewSchema = z.object({
  schema: z.literal('urn:invitedhands:preview:v1'),
  repository: RepoRefSchema,
  issue: z.int().positive(),
  /** From the issue, so a stranger may have written it. */
  title: z.string().max(300),
  changeset: ChangesetSchema,
  /** What the author and the reviewers said, or rather their assistants. */
  statements: z
    .array(PredicateSchema.pick({ role: true, verdict: true, summary: true, findings: true }))
    .max(50),
  /** What the automatic checks only suspect. All others passed, or it would not be finished. */
  notes: z.array(z.string().max(300)).max(20),
  decided_at: z.int(),
});
export type Preview = z.infer<typeof PreviewSchema>;

/** What the certificate, the permission and the pull request name: everything in the file but the certificate. */
export async function evidenceDigest(evidence: Evidence): Promise<string> {
  const { certificate: _, ...bundle } = evidence;
  return digestOf(bundle);
}
