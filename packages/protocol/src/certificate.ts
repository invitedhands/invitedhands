import { z } from 'zod';
import { canonicalJson, digestOf } from './canonical.ts';
import { PLATFORM_LIMITS, PRODUCT, URI } from './constants.ts';
import { type DeviceKey, type Envelope, signEnvelope } from './keys.ts';
import { withLater } from './later.ts';
import {
  BlobIdSchema,
  CommitSchema,
  DigestSchema,
  OwnerSchema,
  plainLine,
  type RecordRef,
  RepoRefSchema,
} from './primitives.ts';
import { isNewerForm, openSigned } from './signed.ts';

/** For the pull request checker, which loads only this part of the package. */
export { isCompleteCode, namedEvidence, verificationCodes } from './code-in-text.ts';
export { digestOf, PRODUCT };

/**
 * The standard setup and the signed certificate behind every "verification code".
 *
 * A certificate proves that this exact set of file contents passed the gate. It cannot prove which prompt ran on
 * someone's computer, so the gate never relies on that: other people review, and other people rerun the tests.
 */

export const RecipeSchema = z.strictObject({
  schema: z.literal(URI.recipe),
  id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  version: z.string().max(40),
  /** Digest of each published part: prompts, tool permissions, answer schemas, sandbox profiles. */
  components: z.record(z.string().regex(/^[a-z0-9][a-z0-9/._-]{1,100}$/), DigestSchema),
});
export type Recipe = z.infer<typeof RecipeSchema>;

const fileState = z.strictObject({
  path: z.string(),
  op: z.enum(['add', 'modify', 'delete']),
  /** Git blob id after the change, or null when deleted. */
  after: BlobIdSchema.nullable(),
});

export const CertificateSchema = z.strictObject({
  schema: z.literal(URI.certificate),
  repository: RepoRefSchema,
  issue: z.int().positive(),
  /** Who wrote the change. They also open the pull request, unless `opened_by` names somebody. */
  submitter_login: OwnerSchema,
  /**
   * Somebody else who may open it, when the author did not. It is in the first version because an old check would call
   * such a pull request altered. `account`: the number at GitHub, because names change hands.
   */
  opened_by: z.strictObject({ login: OwnerSchema, account: z.int().positive() }).optional(),
  /** The branch the change was verified for. Moving the pull request to another one needs a new verification. */
  base_branch: plainLine(250).min(1),
  baseline_commit: CommitSchema,
  candidate_digest: DigestSchema,
  task_digest: DigestSchema,
  policy_digest: DigestSchema,
  /** Digest of the evidence bundle without its certificate. */
  evidence_digest: DigestSchema,
  /** The setup that the change was written with. */
  recipe_digest: DigestSchema,
  /** The other approved setups among the statements. While a new version replaces an old one, both count. */
  other_recipes: z.array(DigestSchema).min(1).max(20).optional(),
  files: z.array(fileState).min(1).max(PLATFORM_LIMITS.maxFiles),
  issued_at: z.int(),
});
export type Certificate = z.infer<typeof CertificateSchema>;

const CERTIFICATE_TYPE = 'application/vnd.invitedhands.certificate+json';

export function signCertificate(key: DeviceKey, certificate: Certificate): Promise<Envelope> {
  return signEnvelope(key, CERTIFICATE_TYPE, canonicalJson(CertificateSchema.parse(certificate)));
}

export function openCertificate(envelope: Envelope, boardKey: string): Promise<Certificate | null> {
  return openSigned(withLater(CertificateSchema, ['']), envelope, CERTIFICATE_TYPE, boardKey);
}

export const isNewerCertificate = (envelope: Envelope, boardKey: string): Promise<boolean> =>
  isNewerForm(envelope, CERTIFICATE_TYPE, boardKey, openCertificate);

export interface PullRequestFiles {
  owner: string;
  name: string;
  author: string | null;
  base_branch: string;
  /** Commits on top of the verified starting point. */
  commits: number;
  /** Every file the pull request changes, as GitHub reports it now. */
  files: { path: string; op: 'add' | 'modify' | 'delete' | 'other'; after: string | null }[];
}

interface PullRequestCheck {
  /** `genuine`: byte for byte what was verified. `altered`: something differs, so treat it as unverified. */
  status: 'genuine' | 'altered';
  problems: string[];
}

/**
 * Compares a pull request as it is now with what was verified. Extra, missing or changed files all count. Of whoever
 * opened it, only the name is compared here.
 */
export function checkPullRequest(certificate: Certificate, pull: PullRequestFiles): PullRequestCheck {
  const problems: string[] = [];
  const { owner, name } = certificate.repository;
  if (`${owner}/${name}`.toLowerCase() !== `${pull.owner}/${pull.name}`.toLowerCase()) {
    problems.push(`the certificate is for ${owner}/${name}, not this repository`);
  }
  const opener = certificate.opened_by?.login ?? certificate.submitter_login;
  if (pull.author?.toLowerCase() !== opener.toLowerCase()) {
    problems.push(`opened by ${pull.author ?? 'an unknown account'}, not by ${opener}`);
  }
  if (pull.base_branch !== certificate.base_branch) {
    problems.push(`targets ${pull.base_branch}, but was verified for ${certificate.base_branch}`);
  }
  // Later commits that cancel each other out leave no trace in the files, yet they stay in the history.
  if (pull.commits !== 1) problems.push(`contains ${pull.commits} commits, but one was verified`);
  const verified = new Map(certificate.files.map((file) => [file.path, file]));
  for (const file of pull.files) {
    const expected = verified.get(file.path);
    if (!expected) problems.push(`${file.path} was never verified`);
    else if (file.op !== expected.op || file.after !== expected.after) {
      problems.push(`${file.path} differs from the verified version`);
    }
    verified.delete(file.path);
  }
  for (const path of verified.keys()) problems.push(`${path} is missing from the pull request`);
  return { status: problems.length === 0 ? 'genuine' : 'altered', problems };
}

/**
 * What independent people found in a pull request that already existed. It says nothing about who made it, and it
 * belongs to one commit: after another push there is no report until somebody checks again.
 */
export const CheckReportSchema = z.strictObject({
  schema: z.literal(URI.check),
  repository: RepoRefSchema,
  pull_request: z.int().positive(),
  head_commit: CommitSchema,
  /** The same commit can bring more with it when it is merged into another branch. */
  base_branch: plainLine(250).min(1),
  /** The last commit it shares with that branch. The change was checked from there. */
  merge_base: CommitSchema,
  /** `no_objection`: every required review and the test run passed. `objections`: read the evidence. */
  result: z.enum(['no_objection', 'objections']),
  candidate_digest: DigestSchema,
  task_digest: DigestSchema,
  policy_digest: DigestSchema,
  /** Digest of the evidence bundle without this report. */
  evidence_digest: DigestSchema,
  issued_at: z.int(),
});
export type CheckReport = z.infer<typeof CheckReportSchema>;

const CHECK_TYPE = 'application/vnd.invitedhands.check-report+json';

export function signCheckReport(key: DeviceKey, report: CheckReport): Promise<Envelope> {
  return signEnvelope(key, CHECK_TYPE, canonicalJson(CheckReportSchema.parse(report)));
}

export function openCheckReport(envelope: Envelope, boardKey: string): Promise<CheckReport | null> {
  return openSigned(withLater(CheckReportSchema, ['']), envelope, CHECK_TYPE, boardKey);
}

export const isNewerReport = (envelope: Envelope, boardKey: string): Promise<boolean> =>
  isNewerForm(envelope, CHECK_TYPE, boardKey, openCheckReport);

/**
 * What the commit of a finished change says about it, see `commitMessage`. The author can edit the description of a
 * pull request at any time and remove what an edit said. Another commit message is another commit, and after the merge
 * everybody has it.
 */
export const commitFacts = (of: CommitFacts): string =>
  [
    `Verified candidate ${of.candidate_digest}`,
    `Evidence ${of.evidence_digest}`,
    ...(of.record ? [`Record ${of.record.number} ${of.record.digest}`] : []),
    ...(of.written_by ? [`Written by account: ${of.written_by}`] : []),
  ].join('\n');
/**
 * `record`: the newest line of the public record that the author's program read. So the project holds it, too.
 * `written_by`: only when somebody else opens the pull request. Git names that account as the author.
 */
export type CommitFacts = Pick<Certificate, 'candidate_digest' | 'evidence_digest'> & {
  record?: RecordRef;
  written_by?: string;
};

/** The line of the record that a commit of ours names, or undefined. Whether it exists has to be looked up. */
export function namedRecord(message: string): RecordRef | undefined {
  const [, number, digest] =
    /^Evidence sha256:[0-9a-f]{64}\nRecord ([1-9]\d{0,8}) (sha256:[0-9a-f]{64})$/m.exec(message) ?? [];
  return number && digest ? { number: Number(number), digest } : undefined;
}
