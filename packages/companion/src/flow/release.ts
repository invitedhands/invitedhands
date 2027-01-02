import {
  type CommitWords,
  commitWords,
  type Evidence,
  evidenceDigest,
  evidenceUrl,
  madeWithoutWords,
  needsPerson,
  openRelease,
  type PullRequestFacts,
  type Release,
  type ReleaseResponse,
  releaseBranch,
  renderPullRequest,
  repoKey,
  type Sponsor,
  type TaskStatus,
} from '@invitedhands/protocol';
import type { BoardClient } from '../client.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { checkEvidence, type EvidenceReport, gateForText } from '../evidence.ts';
import { newestLine } from '../record/look.ts';
import type { Enrolment, Identity } from '../state/key-store.ts';
import type { Author } from './signing.ts';

/** From a finished change to the permission to open its pull request. The same with a person and without one. */

/** True until the branch leaves this computer, although the board was asked before that. */
export const NOT_SENT = 'Your change was not sent to the project.';
/** Others have checked the change and agree, so its pull request can be opened. */
export const isReady = ({ state }: TaskStatus): boolean =>
  state === 'qualified' || state === 'release_authorized';
export type Enrolled = Identity & { enrolled: Enrolment };

export interface Candidate {
  status: TaskStatus;
  evidence: Evidence;
  report: EvidenceReport;
  title: string;
  body: string;
  /** The same text for a part of a goal where no other part is left, which only the board knows. */
  body_when_last: string;
  assistant: CommitWords['assistant'];
  branch: string;
  /** The project wants a person to sign or to confirm something, so nobody else can open it. */
  person: boolean;
  /** The account that wrote it, when that is somebody else. */
  written_by: string | null;
}

/**
 * Makes the pull request from the evidence. Changes nothing anywhere. Its first line says that AI did every step, unless
 * the project wants a person who answers for it.
 */
export async function preview(
  client: BoardClient,
  identity: Enrolled,
  status: TaskStatus,
  /** Somebody else wrote it, and this computer may open it for them. */
  { for_others = false }: { for_others?: boolean } = {},
): Promise<Candidate> {
  const digest = status.candidate_digest;
  if (!digest) throw new CliError(EXIT.problem, 'There is no change for this one yet.');
  const evidence = await client.evidence(digest, status.repository);
  const report = await checkEvidence(evidence, { boardKey: identity.enrolled.board_key });
  if (evidence.candidate_digest !== digest) report.problems.push('it is about another change');
  if (
    repoKey(evidence.task.repository) !== repoKey(status.repository) ||
    evidence.task.issue.number !== status.issue
  )
    report.problems.push('it is about another issue');
  if (report.problems.length > 0 || !report.gate) {
    throw new CliError(
      EXIT.problem,
      `The evidence cannot be trusted: ${report.problems.join('; ')}.`,
      NOT_SENT,
    );
  }
  const own = report.opened.find((item) => item.assigned_role === 'implementer')!;
  // Its words go into the pull request under this person's name. So either nobody else wrote them, or the text says who.
  if ((own.by.device_id === identity.key.deviceId) === for_others)
    throw new CliError(
      EXIT.problem,
      for_others
        ? 'The evidence says that this computer wrote this change itself.'
        : 'The evidence says that another computer wrote this change. It can only be sent from the one that wrote it.',
      NOT_SENT,
    );
  const { login } = identity.enrolled;
  const written_by = for_others
    ? evidence.attestations.find(({ assigned_role }) => assigned_role === 'implementer')!.owner
    : null;
  const person = needsPerson(evidence.task.policy, status.confirmations);
  const facts: PullRequestFacts = {
    task: evidence.task,
    changeset: evidence.changeset,
    gate: gateForText({ gate: report.gate, only_in_file: report.only_in_file }),
    candidate_digest: digest,
    implementer_summary: own.predicate.summary,
    author: { owner: written_by ?? login, agent: own.predicate.agent },
    ...(for_others ? { opener: login } : {}),
    test_run: report.opened.find((item) => item.assigned_role === 'test_run')?.predicate.test_run ?? null,
    evidence_url: evidenceUrl(client.origin, digest, evidence.task.repository),
    evidence_digest: await evidenceDigest(evidence),
    freshness: evidence.freshness,
    ...(evidence.earlier ? { earlier: evidence.earlier } : {}),
    without_words: await madeWithoutWords(report.opened, evidence.earlier?.said),
    sponsored: person,
    // Nothing is sent unless the person confirms all of them, so the preview can already show them.
    confirmed: status.confirmations,
  };
  return {
    ...{ status, evidence, report, person, written_by },
    ...renderPullRequest(facts),
    body_when_last: renderPullRequest({ ...facts, no_part_left: true }).body,
    assistant: commitWords(evidence.task, own.predicate.agent).assistant,
    branch: releaseBranch(status.issue, digest),
  };
}

/** Everybody who wrote a part of this change, without the person here. */
export function otherWriters({ evidence, written_by }: Candidate, login: string): string[] {
  const parts = (evidence.earlier?.writers ?? []).filter(({ part }) => part).map(({ owner }) => owner);
  const all = new Map(
    [...parts, ...(written_by === null ? [] : [written_by])].map((one) => [one.toLowerCase(), one]),
  );
  all.delete(login.toLowerCase());
  return [...all.values()];
}

/** What a person answered for a project that wants somebody who signs or confirms something. */
export interface Signed {
  sponsor: Sponsor;
  confirmed: string[];
  author: Author;
}

export interface Sent {
  release: Release;
  /** The words of the pull request, made here. The ones in the permission are never used, see `sendToCopy`. */
  text: { title: string; body: string };
  commit: string;
  compare_url: string;
  paste_body: boolean;
}

/**
 * Puts a change into the copy of the person. `stillAllowed` throws when they stopped it. `ask: false`: nobody is there
 * whom Git could ask for a login, so it uses the one of `gh` and nothing else.
 *
 * The board changes for everybody at once and this program days later, so the board may word a pull request in another
 * way. That stops nothing, because its text goes nowhere: all words are the ones that were made on this computer.
 */
export async function sendToCopy(
  ctx: Context,
  client: BoardClient,
  identity: Enrolled,
  shown: Candidate,
  to: { copy: string; author: Author; signed: Signed | null; stillAllowed: () => void; ask?: false },
): Promise<Sent> {
  to.stillAllowed();
  const { sponsor, confirmed } = to.signed ?? { sponsor: null, confirmed: [] };
  const answer = await client.authorizeRelease(shown.status.task_id, { sponsor, confirmed });
  const release = await openAuthorization(ctx, identity, shown, answer);
  const { title, assistant } = shown;
  const text = { title, body: release.no_part_left ? shown.body_when_last : shown.body };
  const branch = await (await ctx.deps.prepareBranch())({
    authorization: answer.authorization,
    board_key: identity.enrolled.board_key,
    words: { ...text, assistant },
    changeset: answer.changeset,
    device_id: identity.key.deviceId,
    fork_name: to.copy,
    checkout: ctx.deps.cwd,
    author: to.author,
    sign_off: to.signed !== null && release.sign_off !== 'none',
    record: await newestLine(ctx),
    ...(shown.written_by === null ? {} : { written_by: shown.written_by }),
    ...(to.ask === false ? { ask: false } : {}),
    now: ctx.deps.now(),
  });
  try {
    to.stillAllowed();
    // The one that stands in the copy. An earlier attempt can have left the same change there under another number.
    const commit = await branch.push();
    const { compare_url, paste_body } = branch;
    return { release, text, commit, compare_url, paste_body };
  } finally {
    await branch.cleanup();
  }
}

/** Checks the permission before anything is done with it. */
export async function openAuthorization(
  ctx: Context,
  identity: Enrolled,
  shown: Candidate,
  answer: ReleaseResponse,
): Promise<Release> {
  const refuse = (why: string): never => {
    throw new CliError(EXIT.network, `The permission from the board was refused, because ${why}.`, NOT_SENT);
  };
  const release = await openRelease(answer.authorization, identity.enrolled.board_key, ctx.deps.now());
  if (!release) return refuse('its signature, form or time is not valid');
  if (
    repoKey(release.repository) !== repoKey(shown.status.repository) ||
    release.issue !== shown.status.issue
  )
    return refuse('it is for another issue');
  if (release.candidate_digest !== shown.evidence.candidate_digest) return refuse('it is for another change');
  if (release.evidence_digest !== (await evidenceDigest(shown.evidence)))
    return refuse('it names other evidence');
  if (release.submitter_login.toLowerCase() !== identity.enrolled.login.toLowerCase())
    return refuse('it is for another account');
  if (release.branch !== shown.branch || release.base_branch !== shown.evidence.task.baseline.branch)
    return refuse('it names another branch');
  if (release.sign_off !== shown.evidence.task.policy.submission.sign_off)
    return refuse('the sign-off terms differ');
  return release;
}
