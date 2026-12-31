import { z } from 'zod';
import { assistantName } from './assistant-name.ts';
import type { Predicate } from './attestation.ts';
import { canonicalJson } from './canonical.ts';
import { type CommitFacts, commitFacts } from './certificate.ts';
import { AI_TITLE, URI } from './constants.ts';
import { type DeviceKey, type Envelope, signEnvelope } from './keys.ts';
import { withLater } from './later.ts';
import type { Policy } from './policy.ts';
import {
  CommitSchema,
  DeviceIdSchema,
  DigestSchema,
  OwnerSchema,
  plainLine,
  RepoRefSchema,
} from './primitives.ts';
import { pullRequestTitle } from './pull-request.ts';
import { openSigned } from './signed.ts';
import type { TaskEnvelope } from './task.ts';
import { inertTitle } from './text.ts';

/**
 * What a person says who submits a change in their own name. Usually nobody does: AI does every step, and the pull
 * request tells the maintainer so. Some projects ask for a person, see `needsPerson`.
 */
export const SponsorSchema = z.strictObject({
  read_diff: z.literal(true),
  can_explain: z.literal(true),
  will_respond: z.literal(true),
});
export type Sponsor = z.infer<typeof SponsorSchema>;

/** Only a person can sign for the origin of a change or confirm a sentence. A program never does it for them. */
export const needsPerson = (policy: Pick<Policy, 'submission'>, sentences: readonly string[]): boolean =>
  policy.submission.sign_off !== 'none' || sentences.length > 0;

/** The board's signed, short-lived permission to open one specific pull request. */
export const ReleaseSchema = z.strictObject({
  schema: z.literal(URI.release),
  authorization_id: z.string().max(80),
  repository: RepoRefSchema,
  issue: z.int().positive(),
  base_branch: plainLine(250).min(1),
  baseline_commit: CommitSchema,
  task_digest: DigestSchema,
  candidate_digest: DigestSchema,
  evidence_digest: DigestSchema,
  submitter_device: DeviceIdSchema,
  submitter_login: OwnerSchema,
  /** The AI that wrote the change, for the commit. See `assistantName`. */
  assistant: z.string().regex(/^[A-Za-z0-9 ._+-]{1,60}(?: \([A-Za-z0-9 ._+-]{1,60}\))?$/),
  /** Null when no person was asked to read the change. */
  sponsor: SponsorSchema.nullable(),
  branch: z.string().regex(/^ai-contribution\/issue-\d+-[0-9a-f]{12}$/),
  title: plainLine(140),
  body: z.string().max(8000),
  /** Only the board knows that no other part of the goal is left. The program puts it into its own text. */
  no_part_left: z.boolean(),
  sign_off: z.enum(['none', 'dco', 'cla']),
  issued_at: z.int(),
  expires_at: z.int(),
});
export type Release = z.infer<typeof ReleaseSchema>;

const RELEASE_TYPE = 'application/vnd.invitedhands.release+json';

export function signRelease(key: DeviceKey, release: Release): Promise<Envelope> {
  return signEnvelope(key, RELEASE_TYPE, canonicalJson(ReleaseSchema.parse(release)));
}

export async function openRelease(
  envelope: Envelope,
  boardKey: string,
  now: number,
): Promise<Release | null> {
  const release = await openSigned(withLater(ReleaseSchema, ['']), envelope, RELEASE_TYPE, boardKey);
  if (!release || now < release.issued_at - 60_000 || now >= release.expires_at) return null;
  return release;
}

/** What a commit names besides the words that never change. The permission has it, and so does the evidence. */
export type CommitWords = Pick<Release, 'title' | 'assistant'>;

/** The same words, read from the evidence. `agent` is the one in the statement of the author. */
export const commitWords = (
  task: TaskEnvelope,
  agent: Pick<Predicate['agent'], 'adapter' | 'model'>,
): CommitWords => ({
  title: pullRequestTitle(task),
  assistant: assistantName(agent),
});

/** Git leaves these out at both ends of a name, and a sign-off has to be the name in the commit. */
const atEnds = (text: string): string =>
  text.replace(/^[\s.,:;<>"\\']+|(?<![\s.,:;<>"\\'])[\s.,:;<>"\\']+$/g, '');

/**
 * The whole message of the commit. Whoever wrote the change can put another commit in its place, and programs obey
 * such words: they skip tests, close issues or publish a version. So the push and the check both come here, and the
 * check compares every character. `signer` is the author of the commit, for projects that ask for a sign-off.
 *
 * Projects keep one version of the check for years. It calls other words than these "altered", so they stay as they are.
 */
export function commitMessage(
  { title, assistant, ...facts }: CommitWords & CommitFacts,
  signer: { name: string; email: string } | null,
): string {
  // The title goes back to an issue that anybody could write.
  const subject = inertTitle(title.replace(AI_TITLE, '').replace(/ \(#\d+\)$/, ''), 72);
  const trailers = [
    `Assisted-by: ${assistant}`,
    // The author of a commit chooses this name too.
    ...(signer
      ? [
          `Signed-off-by: ${atEnds(inertTitle(signer.name, 200))} <${atEnds(signer.email.replace(/[\s<>[\]#]/g, ''))}>`,
        ]
      : []),
  ];
  return `${subject}\n\n${commitFacts(facts)}\n\n${trailers.join('\n')}\n`;
}

/** Where anybody can read the evidence. The same change can be verified for several projects, so it names one. */
export const evidenceUrl = (
  origin: string,
  candidate: string,
  project: { owner: string; name: string },
): string => `${origin}/v1/evidence/${candidate}?repository=${project.owner}/${project.name}`;

export function releaseBranch(issue: number, candidate: string): string {
  return `ai-contribution/issue-${issue}-${candidate.replace('sha256:', '').slice(0, 12)}`;
}
