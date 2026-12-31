import { z } from 'zod';
import { canonicalJson } from './canonical.ts';
import { PLATFORM_LIMITS, URI } from './constants.ts';
import { type DeviceKey, type Envelope, signEnvelope } from './keys.ts';
import { withLater } from './later.ts';
import { TEST_PROFILES } from './policy.ts';
import { CommitSchema, DigestSchema, plainLine, RecordRefSchema } from './primitives.ts';
import { redactSecrets } from './secrets.ts';
import { isNewerForm, openSigned } from './signed.ts';

/** Signed statements about one exact candidate, as in-toto Statements in DSSE envelopes. */

/** `final`: the last look, only by somebody the maintainer trusts, and only after everything else has passed. */
const REVIEW_ROLES = ['correctness', 'security', 'test_run', 'final'] as const;
export const ROLES = ['implementer', ...REVIEW_ROLES] as const;
export type Role = (typeof ROLES)[number];
export type ReviewRole = (typeof REVIEW_ROLES)[number];

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
type Severity = (typeof SEVERITIES)[number];
/** A finding of this kind stops a change. The others are told to the maintainer. */
export const isSerious = ({ severity }: { severity: Severity }): boolean =>
  severity === 'critical' || severity === 'high';
/** For `sort`: the worst comes first. */
export const bySeverity = (a: { severity: Severity }, b: { severity: Severity }): number =>
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);

const shortText = (max: number) =>
  z
    .string()
    // Evidence becomes public. A reviewer may quote a leaked credential to report it: the finding stays, the
    // credential does not. A signed statement that still holds one is not in this form, and so counts as absent.
    .overwrite(redactSecrets)
    .max(max)
    .refine((text) => text.isWellFormed() && !text.includes('\0'), 'invalid text');

/** What somebody could use against the people who run the project. The other categories are ordinary mistakes. */
const SECURITY_CATEGORIES = [
  'injection',
  'authorization',
  'data_exposure',
  'dependency',
  'filesystem_or_network',
] as const;
export const FindingSchema = z.strictObject({
  severity: z.enum(SEVERITIES),
  category: z.enum([
    'correctness',
    'edge_case',
    'compatibility',
    'scope',
    'tests',
    ...SECURITY_CATEGORIES,
    'licensing',
    'maintainability',
    'other',
  ]),
  path: z.string().max(240).nullable(),
  line: z.int().min(1).nullable(),
  summary: shortText(600),
});
export type Finding = z.infer<typeof FindingSchema>;
export const isAboutSecurity = (category: Finding['category']): boolean =>
  (SECURITY_CATEGORIES as readonly string[]).includes(category);

export const SuiteResultSchema = z.strictObject({
  exit_code: z.int(),
  timed_out: z.boolean(),
  passed: z.int().min(0),
  failed: z.int().min(0),
  skipped: z.int().min(0),
  /** Long enough for a whole command, because the profile `custom` counts those. */
  failed_tests: z.array(shortText(500)).max(100),
  output_digest: DigestSchema,
});
export type SuiteResult = z.infer<typeof SuiteResultSchema>;

const outcome = z.enum(['pass', 'fail', 'timeout']);
/** One command of the maintainer, run on the same three versions of the project as the tests. */
const CommandResultSchema = z.strictObject({
  kind: z.enum(['test', 'check']),
  run: plainLine(500),
  baseline: outcome,
  tests_only: outcome.nullable(),
  candidate: outcome,
});
export type CommandResult = z.infer<typeof CommandResultSchema>;

export const TestRunSchema = z.strictObject({
  profile: z.enum(TEST_PROFILES),
  sandbox: z.strictObject({
    kind: z.enum(['docker', 'podman', 'none', 'simulated']),
    /** How strong the boundary is, as measured by the runner. */
    strength: z.enum(['microvm', 'user_space_kernel', 'rootless_container', 'container', 'none']),
    /** What the tests themselves could reach. Fetching packages beforehand is a separate step. */
    network: z.enum(['none', 'registry_only']),
    image_digest: z.string().max(200).nullable(),
  }),
  /** The unmodified baseline. */
  baseline: SuiteResultSchema.nullable(),
  /** The baseline with only the candidate's test files. Shows whether the new tests detect the problem. */
  tests_only: SuiteResultSchema.nullable(),
  candidate: SuiteResultSchema,
  /**
   * The commands in the policy's `test_plan`, all of them and in the same order. With the profile `custom` they are the
   * tests, so the results above count commands: one that passes is a passed test, any other a failed one that has the
   * text of the command as its name, and none is skipped.
   */
  commands: z.array(CommandResultSchema).max(20).optional(),
  tool_versions: z.record(z.string().max(40), z.string().max(80)),
});
export type TestRun = z.infer<typeof TestRunSchema>;

export const ChecklistAnswerSchema = z
  .strictObject({ holds: z.enum(['yes', 'no', 'not_applicable']), note: shortText(300) })
  .refine((answer) => answer.holds === 'yes' || answer.note.trim() !== '', {
    path: ['note'],
    message: 'must give the reason when the statement does not hold or does not apply',
  });

/** `was_none`: the reviewer looked and says that it never was a problem. */
const EarlierAnswerSchema = z.strictObject({
  state: z.enum(['solved', 'not_solved', 'was_none']),
  note: shortText(300),
});

export type EarlierAnswer = z.infer<typeof EarlierAnswerSchema>;
/** So begins the finding that repeats an earlier problem which is `not_solved`. */
export const NOT_SOLVED_YET = 'Not solved yet: ';

/** What a reviewer proposes after an objection, once a change has gone back several times. */
export const NextStepSchema = z.strictObject({
  step: z.enum(['repair', 'start_over', 'ask_project']),
  /** Only with `ask_project`, where one of these is needed. */
  why: z
    .enum([
      'tests_do_not_fit',
      'unclear_issue',
      'too_large',
      'reviewers_disagree',
      'something_else_first',
      'other',
    ])
    .nullable(),
  reason: shortText(300),
});
export type NextStep = z.infer<typeof NextStepSchema>;

const count = z.int().min(0).max(1_000_000);
/**
 * How the work was done, as counted by the program that answered the questions of the AI. Nobody else can check it, so
 * it is always shown as reported. It exposes an assistant that was lazy or was tricked, not a determined liar.
 */
export const ActivitySchema = z
  .strictObject({
    /**
     * Digest of the whole log of this job. The log stays on the person's computer. If they show it later, everybody can
     * see that it is the one from that day.
     */
    log: DigestSchema,
    /** Parts of the change that the AI was shown, and how many there are. */
    shown: z.strictObject({ parts: count, of: count.min(1) }),
    /** Files of the project that it opened besides, how often it searched, and how often its answer was sent back. */
    files_opened: count,
    searches: count,
    sent_back: count,
  })
  .refine(({ shown }) => shown.parts <= shown.of, { path: ['shown'], message: 'more parts than there are' });
export type Activity = z.infer<typeof ActivitySchema>;

export const PredicateSchema = z.strictObject({
  role: z.enum(ROLES),
  /** Tests and demos set `simulated`. The gate refuses to release anything that rests on one. */
  mode: z.enum(['live', 'simulated']),
  /** Who formed the judgement. Self-reported, and shown to the maintainer as such. */
  performed_by: z.enum(['agent', 'person']),
  task_digest: DigestSchema,
  policy_digest: DigestSchema,
  baseline_commit: CommitSchema,
  /**
   * Digest of the published standard setup (prompts, tools, sandbox) the client says it used, or null for any
   * other setup. Self-reported: it exposes honest mistakes and mismatched versions, not a determined liar.
   */
  recipe_digest: DigestSchema.nullable(),
  /** The lease this work was done under. One lease accepts one attestation. */
  lease_id: z.string().max(80),
  agent: z.strictObject({
    adapter: z.string().max(60),
    adapter_version: z.string().max(60),
    provider: z.string().max(60),
    model: z.string().max(120),
    /** Nothing here can prove which model ran, so the only honest values are these. */
    model_confidence: z.enum(['self_reported', 'not_applicable']),
  }),
  verdict: z.enum(['pass', 'fail', 'inconclusive']),
  issue_reproduced: z.enum(['yes', 'no', 'not_applicable', 'not_attempted']),
  findings: z.array(FindingSchema).max(PLATFORM_LIMITS.maxFindings),
  /** One answer for each statement of `statementsOf` for this role, in the same order. */
  checklist: z.array(ChecklistAnswerSchema).max(40).optional(),
  /** Only in the review of a second version: one answer for each serious problem of the last one, in the same order. */
  earlier: z.array(EarlierAnswerSchema).max(PLATFORM_LIMITS.maxFindings).optional(),
  /** Only next to an objection, and only when the job asked for it. */
  next_step: NextStepSchema.optional(),
  /** Fingerprints of what the job said in the name of the project, see `toldIn`. Left out when it said nothing. */
  told: z.array(DigestSchema).max(20).optional(),
  /**
   * Only in the security review of a last part, and required there: the files on the list of the task that this
   * reviewer did not read. The list comes from the board, so nobody can make the whole look smaller.
   */
  unread: z.array(z.string().max(240)).max(PLATFORM_LIMITS.wholeFiles).optional(),
  test_run: TestRunSchema.nullable(),
  /** The number of the GitHub account that this work is done for. Then nobody can put it under another account. */
  account: z.int().positive().optional(),
  /** The newest line of the public record that this computer has read at GitHub. Left out while there is none. */
  record: RecordRefSchema.optional(),
  activity: ActivitySchema.optional(),
  summary: shortText(1200),
  started_at: z.int().min(0),
  finished_at: z.int().min(0),
});
export type Predicate = z.infer<typeof PredicateSchema>;

export const StatementSchema = z.strictObject({
  _type: z.literal(URI.statement),
  subject: z.tuple([
    z.strictObject({
      name: z.literal('candidate'),
      digest: z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    }),
  ]),
  predicateType: z.literal(URI.attestation),
  predicate: PredicateSchema,
});
export type Statement = z.infer<typeof StatementSchema>;

export const EnvelopeSchema = z.strictObject({
  payloadType: z.literal(URI.payloadType),
  payload: z.string().max(PLATFORM_LIMITS.attestationBytes * 2),
  signatures: z.array(z.strictObject({ keyid: z.string().max(60), sig: z.string().max(100) })).length(1),
});

export async function signAttestation(
  key: DeviceKey,
  candidate: string,
  predicate: Predicate,
): Promise<Envelope> {
  const statement: Statement = StatementSchema.parse({
    _type: URI.statement,
    subject: [{ name: 'candidate', digest: { sha256: candidate.replace(/^sha256:/, '') } }],
    predicateType: URI.attestation,
    predicate,
  });
  return signEnvelope(key, URI.payloadType, canonicalJson(statement));
}

export interface OpenedAttestation {
  candidate: string;
  predicate: Predicate;
}

/** People with different versions of the program work on one change. */
const StatementOfAnybodySchema = withLater(StatementSchema, ['predicate']);

/** Verifies signature and shape. Null means "treat as absent", never "treat as failed review". */
export const openAttestation = (envelope: unknown, publicKey: string): Promise<OpenedAttestation | null> =>
  open(StatementOfAnybodySchema, envelope, publicKey);

/** The signature is right, and the rest is of another kind than this version knows. That is no forgery. */
export const isNewerAttestation = (envelope: Envelope, publicKey: string): Promise<boolean> =>
  isNewerForm(envelope, URI.payloadType, publicKey, openAttestation);

/** For the board, before it keeps a statement. It knows every field, because it is brought up to date first. */
export const openNewAttestation = (envelope: unknown, publicKey: string): Promise<OpenedAttestation | null> =>
  open(StatementSchema, envelope, publicKey);

async function open(
  schema: z.ZodType<Statement>,
  envelope: unknown,
  publicKey: string,
): Promise<OpenedAttestation | null> {
  const shape = EnvelopeSchema.safeParse(envelope);
  if (!shape.success) return null;
  const statement = await openSigned(schema, shape.data, URI.payloadType, publicKey);
  if (!statement) return null;
  return {
    candidate: `sha256:${statement.subject[0].digest.sha256}`,
    predicate: statement.predicate,
  };
}
