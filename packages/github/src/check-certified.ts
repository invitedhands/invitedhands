import { type Evidence, EvidenceSchema, mayHelp, namedRecord } from '@invitedhands/protocol';
import {
  type Certificate,
  checkPullRequest,
  digestOf,
  namedEvidence,
  openCertificate,
} from '@invitedhands/protocol/certificate';
import { z } from 'zod';
import {
  AnswerSchema,
  asideIn,
  type CheckAsks,
  type Compared,
  type ComparedCommit,
  evidenceIn,
  type Pull,
  type Tree,
} from './check-asks.ts';
import { changes, commitProblems, contentProblems, sameChange } from './check-content.ts';
import {
  ABOUT_OTHER,
  CheckError,
  DOES_NOT_FIT,
  LOOK_YOURSELF,
  OTHER_RULES,
  type PullCheckResult,
  result,
  SIMULATION,
  SUMMARY,
} from './check-result.ts';
import { type Confirmation, notVolunteers } from './confirm.ts';

/** A pull request with a code: is it exactly the change that this code stands for, and who signed for it? */

const NO_SUCH_LINE =
  'Not confirmed. The commit names a line of the public record that is not there. Somebody made it up, somebody changed the record, or this check is too old to know the newest key of the board. Read the change yourself.';
const NOT_LOOKED_UP =
  'the commit names a line of the public record, which this version of the check cannot look up';
/** Never "independently verified" when the project did a check itself or chose who did it. */
function whoChecked(who: Confirmation): string {
  const others = notVolunteers(who);
  if (others === null) return SUMMARY.genuine;
  const did = who.own.all
    ? `${others.charAt(0).toUpperCase()}${others.slice(1)} did all checks, and no volunteer did any.`
    : `Volunteers did some of the checks, and ${others} did the rest.`;
  return `Genuine. This is exactly the change that was checked. ${did}${who.twice ?? ''}`;
}
/** Three weeks are the most that our rules leave for the reviews and the pull request together. */
const OPENED_WITHIN_DAYS = 30;
/** Only for the number of the account. Everything else in there is read after the comparison. */
const AuthorSchema = z.object({
  attestations: z.array(
    z.object({
      assigned_role: z.string(),
      proof: z.object({ account: z.int() }).optional(),
    }),
  ),
});

interface Certified {
  asks: CheckAsks;
  pull: Pull;
  certificate: Certificate;
  evidence: Evidence;
  notes: string[];
  /** The number that the writer signed, from the evidence that the certificate stands for. */
  writer_account: number | undefined;
}

export async function readCertified(asks: CheckAsks, pull: Pull, code: string): Promise<PullCheckResult> {
  const { owner, name } = asks.target;
  const head = pull.head.sha;
  // The same change can be verified for several projects, each with its own certificate.
  const answer = await asks.board(`/v1/evidence/${code}?repository=${owner}/${name}`);
  if (answer.status === 404) return result('forged', ['the noticeboard does not know this code'], head);
  if (answer.status === 410) return result('withdrawn', [], head);
  if (answer.status !== 200) throw new CheckError(`the noticeboard answered ${answer.status}`);
  const certificate = await asks.signedForm(answer.body, openCertificate);
  if (!certificate || certificate.candidate_digest !== code)
    return result('forged', ['the certificate is not signed by the expected service'], head);

  // Everything is read by commit id. A list read by pull request number describes whatever the branch holds at
  // that moment, so someone could swap a bad commit for a good one between two requests.
  const [compared, now, before] = await Promise.all([
    // From the project's own branch, and not from the commit that the service names: GitHub shows the commits of
    // every copy below the name of the project, and one of those could bring more along.
    asks.compare(pull.base.sha, head),
    asks.treeAt(head),
    asks.treeAt(certificate.baseline_commit),
  ]);
  // Nothing outside the signed part is read before it is shown to be what was signed. What differs between the pull
  // request and the certificate is true without it, so that is said first.
  const { certificate: _, ...bundle } = AnswerSchema.parse(answer.body);
  const signed = certificate.evidence_digest === (await digestOf(bundle).catch(() => null));
  const renamed = signed && isRenamed(pull, certificate, bundle);
  const problems = differences(asks, pull, certificate, { compared, now, before, renamed });
  if (problems.length > 0) {
    const known = signed && EvidenceSchema.safeParse(answer.body).success;
    return result('altered', problems, head, { certificate, notes: known ? asideIn(bundle) : [] });
  }
  if (!signed) throw new CheckError('the noticeboard sent evidence that does not belong to this certificate');
  const evidence = evidenceIn(answer.body);
  const notes = asideIn(bundle);
  const writer_account = writerAccount(bundle);
  const certified: Certified = { asks, pull, certificate, evidence, notes, writer_account };
  const wrong_commit = await wrongCommit(certified, compared.commits[0]!);
  if (wrong_commit) return wrong_commit;
  if (asks.isSimulation(evidence))
    return result('genuine', [], head, { certificate, notes, signers: SIMULATION });
  const recipes = [certificate.recipe_digest, ...(certificate.other_recipes ?? [])];
  const who = sameChange(certificate, evidence) ? await asks.confirm(evidence, pull, recipes) : ABOUT_OTHER;
  const wrong =
    wrongSigners(certified, who) ?? wrongOpener(certified, who) ?? (await wrongRules(certified, before));
  if (wrong) return wrong;
  const later = pull.merged ? [] : await asks.rulesChanged(evidence.task, pull.base.repo.default_branch);
  const { signers, reported } = who;
  return result('genuine', [], head, {
    ...{ certificate, notes: [...notes, ...later], signers, reported },
    summary: `${whoChecked(who)}${whoOpened(certified, who)}`,
  });
}

/** Under a new name it is the same account. GitHub has to confirm that number later. */
function isRenamed({ user }: Pull, { submitter_login, opened_by }: Certificate, body: unknown): boolean {
  // The number of whoever may open it stands in the signed part, and this one does not.
  if (opened_by) return false;
  return (
    user?.login.toLowerCase() !== submitter_login.toLowerCase() &&
    user?.id !== undefined &&
    user.id === writerAccount(body)
  );
}

const writerAccount = (body: unknown): number | undefined =>
  AuthorSchema.safeParse(body).data?.attestations.find(({ assigned_role }) => assigned_role === 'implementer')
    ?.proof?.account;

/** Between the pull request and what was verified: place, author, files, permissions and named evidence. */
function differences(
  { target: { owner, name } }: CheckAsks,
  { user, body, base }: Pull,
  certificate: Certificate,
  { compared, now, before, renamed }: { compared: Compared; now: Tree; before: Tree; renamed: boolean },
): string[] {
  const { opened_by: opener } = certificate;
  // Without a number at GitHub nothing is confirmed, see `wrongOpener`.
  const other_opener = opener !== undefined && user?.id !== undefined && user.id !== opener.account;
  const overall = checkPullRequest(certificate, {
    ...{ owner, name, base_branch: base.ref },
    author: opener?.login ?? (renamed ? certificate.submitter_login : (user?.login ?? null)),
    commits: compared.total_commits,
    files: compared.files.flatMap(changes),
  });
  const starts_there = compared.merge_base_commit.sha === certificate.baseline_commit;
  const other_evidence = namedEvidence(body ?? '').some((digest) => digest !== certificate.evidence_digest);
  const problems = [
    ...overall.problems,
    ...(other_opener ? [`opened by ${user.login}, and not by the account that the certificate names`] : []),
    ...(starts_there ? [] : ['the branch does not start at the commit it was verified for']),
    ...contentProblems(certificate.files, now, before),
    ...(other_evidence ? ['it names other evidence than the one that was signed'] : []),
  ];
  return [...new Set(problems)];
}

/** The words of the commit, and the line of the public record that it names. */
async function wrongCommit(
  { asks, pull, certificate, evidence, notes }: Certified,
  commit: ComparedCommit,
): Promise<PullCheckResult | null> {
  const head = pull.head.sha;
  const words = await commitProblems(commit, evidence, certificate, pull.user?.id, notes);
  if (words.length > 0) return result('altered', words, head, { certificate, notes });
  const record = namedRecord(commit.commit.message);
  const known = record && (await asks.isInRecord(record));
  // Projects keep one version of the check for years, so an old one meets commits that know more than it does.
  if (known === null) notes.push(NOT_LOOKED_UP);
  if (known !== false) return null;
  return result('unconfirmed', [`it names line ${record!.number} of it`], head, {
    notes,
    summary: NO_SUCH_LINE,
  });
}

function wrongSigners(
  { pull, certificate, notes, writer_account }: Certified,
  who: Confirmation,
): PullCheckResult | null {
  const { user, head } = pull;
  if (who.result === 'unconfirmed')
    return result('unconfirmed', who.problems, head.sha, {
      notes,
      ...(who.summary !== undefined && { summary: who.summary }),
    });
  if (who.result !== 'confirmed')
    return result('forged', who.problems, head.sha, { notes, summary: DOES_NOT_FIT });
  if (certificate.opened_by) return null;
  if (user?.id !== undefined && who.author !== null && who.author !== user.id)
    return result('forged', ['somebody else opened it than the account that wrote it'], head.sha, {
      notes,
      summary: DOES_NOT_FIT,
    });
  if (who.author !== null) return null;
  // Without the proof of the writer, the name in the certificate and the number that the writer signed tie the opener
  // to the change. Both have to fit, because a name can belong to somebody else by now.
  if (user?.id === undefined) return notConfirmed('GitHub does not show who opened it', pull, notes);
  const { submitter_login } = certificate;
  if (user.id === writer_account && user.login.toLowerCase() === submitter_login.toLowerCase()) return null;
  const opened =
    user.login.toLowerCase() === submitter_login.toLowerCase()
      ? `opened by another account with the name ${user.login} than the one that wrote it`
      : `opened by ${user.login}, not by ${submitter_login}`;
  return result('altered', [opened], head.sha);
}

/** Nothing here is about the change itself. The certificate names somebody else than its writer who may open it. */
function wrongOpener(
  { pull, certificate, evidence, notes }: Certified,
  { author, writer }: Confirmation,
): PullCheckResult | null {
  const { opened_by: opener, submitter_login } = certificate;
  if (!opener) return null;
  const { user, merged, created_at } = pull;
  const { policy } = evidence.task;
  const unconfirmed = (problem: string): PullCheckResult => notConfirmed(problem, pull, notes);
  if (author === opener.account || opener.login.toLowerCase() === submitter_login.toLowerCase())
    return result('forged', ['it names one account as the writer and as somebody else'], pull.head.sha, {
      ...{ notes, summary: DOES_NOT_FIT },
    });
  if (user?.id === undefined) return unconfirmed('GitHub does not show who opened it');
  // Nobody can sign for what somebody else wrote.
  if (policy.submission.sign_off !== 'none')
    return unconfirmed('this project wants a signature of the writer, and somebody else opened it');
  if (!mayHelp(policy, user.login))
    return unconfirmed(`${user.login} is not on the list of people who may work for this project`);
  // Otherwise whoever has the key of the service could bring back what was given up long ago.
  const late = (writer?.finished_at ?? 0) + OPENED_WITHIN_DAYS * 24 * 60 * 60_000;
  if (created_at === undefined || Date.parse(created_at) > late)
    return unconfirmed(`it was not opened within ${OPENED_WITHIN_DAYS} days after it was written`);
  if (writer?.login?.toLowerCase() === submitter_login.toLowerCase()) return null;
  // The commit has this name for good. After the merge its owner can have another one, or be gone.
  const other = `the commit says that ${submitter_login} wrote it, and GitHub does not show that name for the account`;
  if (!merged) return unconfirmed(other);
  notes.push(other);
  return null;
}

/** After "genuine". All names are the ones that GitHub shows. */
function whoOpened({ pull: { user }, certificate }: Certified, who: Confirmation): string {
  const { opened_by: opener } = certificate;
  if (!opener || !user) return '';
  const name = `\`${user.login}\``;
  const wrote = who.writer?.login
    ? `\`${who.writer.login}\` wrote it.`
    : 'Whoever wrote it is not at GitHub any more.';
  const looked = who.checked_by?.includes(opener.account) ? ` ${name} did one of the checks, too.` : '';
  return ` ${name} opened it and did not write it. ${wrote}${looked} Only the noticeboard says that ${name} may open it.`;
}

const notConfirmed = (problem: string, { head }: Pull, notes: string[]): PullCheckResult =>
  result('unconfirmed', [problem], head.sha, { notes, summary: `Not confirmed. ${LOOK_YOURSELF}` });

/** Whether the work followed the rules in the files of the project. `before`: at the commit where the change starts. */
async function wrongRules(
  { asks, pull, certificate, evidence, notes }: Certified,
  before: Tree,
): Promise<PullCheckResult | null> {
  const { sha, ref, repo } = pull.base;
  const main = repo.default_branch;
  const unconfirmed = (problem: string): PullCheckResult => notConfirmed(problem, pull, notes);
  // Rules stand on the main branch, and volunteers only work for that one. After the merge it can have a new name.
  if (ref !== main && !pull.merged)
    return unconfirmed(`it is meant for the branch ${ref}, and not for ${main}`);
  const tree = sha === certificate.baseline_commit ? before : await asks.treeAt(sha);
  return (await asks.followsRulesAt(evidence.task, sha, tree)) ? null : unconfirmed(OTHER_RULES);
}
