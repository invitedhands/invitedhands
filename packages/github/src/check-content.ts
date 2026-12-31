import {
  canonicalJson,
  commitMessage,
  commitWords,
  type Evidence,
  mayBeNamed,
  namedRecord,
  openAttestation,
  repoKey,
} from '@invitedhands/protocol';
import type { Certificate, CheckReport, PullRequestFiles } from '@invitedhands/protocol/certificate';
import { type CommitIdentity, plainAuthor } from './author.ts';
import type { Compared, ComparedCommit, Tree } from './check-asks.ts';
import { CheckError } from './check-result.ts';

/** Compares what GitHub shows with what was verified. Nothing here asks anybody. */

type ComparedFile = Compared['files'][number];
type ChangedFiles = Certificate['files'];

const OPS: Record<string, PullRequestFiles['files'][number]['op']> = {
  added: 'add',
  copied: 'add',
  modified: 'modify',
  removed: 'delete',
};

/** GitHub shows a moved file as one rename. We verified it as what it is: one file removed and one added. */
export function changes(file: ComparedFile): PullRequestFiles['files'] {
  if (file.status === 'renamed' && file.previous_filename)
    return [
      { path: file.previous_filename, op: 'delete', after: null },
      { path: file.filename, op: 'add', after: file.sha },
    ];
  const op = OPS[file.status] ?? 'other';
  return [{ path: file.filename, op, after: op === 'delete' ? null : file.sha }];
}

/** What each file is now, against what was verified. A list of changes does not say that a file became a link. */
export function contentProblems(files: ChangedFiles, now: Tree, before: Tree): string[] {
  const problems: string[] = [];
  const [entries, originals] = [now, before].map(({ tree }) => new Map(tree.map((one) => [one.path, one])));
  for (const { path, op, after } of files) {
    const entry = entries!.get(path);
    if (after === null) {
      if (entry) problems.push(`${path} should have been deleted`);
      continue;
    }
    if (!entry) {
      // Large repositories get a truncated listing. Not seeing a file is then no proof either way.
      if (now.truncated) throw new CheckError('this repository is too large to check file permissions here');
      problems.push(`${path} is missing`);
      continue;
    }
    if (entry.sha !== after) problems.push(`${path} differs from the verified version`);
    const original = originals!.get(path);
    if (!original && op === 'modify')
      throw new CheckError('the original version of a file could not be read');
    if (entry.mode !== (op === 'add' ? '100644' : original?.mode))
      problems.push(`${path} has different file permissions or became a link`);
  }
  return problems;
}

const listOf = (files: PullRequestFiles['files']): string =>
  files
    .map(({ path, op, after }) => canonicalJson({ path, op, after }))
    .sort()
    .join('\n');
/** Whether a pull request that existed before holds what the reviewers read, and nothing else. */
export const sameContent = (
  report: CheckReport,
  { task, changeset }: Evidence,
  compared: Compared,
): boolean =>
  [compared.merge_base_commit.sha, changeset.baseline_commit, task.baseline.commit].every(
    (commit) => commit === report.merge_base,
  ) && listOf(compared.files.flatMap(changes)) === listOf(changeset.files);

/** Real reviews of another change would prove nothing, so what was signed has to be about exactly this one. */
export const sameChange = (certificate: Certificate, { task, changeset, ...evidence }: Evidence): boolean =>
  evidence.candidate_digest === certificate.candidate_digest &&
  evidence.task_digest === certificate.task_digest &&
  repoKey(task.repository) === repoKey(certificate.repository) &&
  task.issue.number === certificate.issue &&
  task.baseline.branch === certificate.base_branch &&
  changeset.baseline_commit === certificate.baseline_commit &&
  listOf(changeset.files) === listOf(certificate.files);

/** The same for a report, which is about one commit of a pull request that was there before. */
export const sameCommit = (report: CheckReport, { task, ...evidence }: Evidence): boolean =>
  evidence.candidate_digest === report.candidate_digest &&
  evidence.task_digest === report.task_digest &&
  repoKey(task.repository) === repoKey(report.repository) &&
  task.issue.number === report.pull_request &&
  task.baseline.branch === report.base_branch &&
  task.pull_request?.head_commit === report.head_commit;

const isPlainAuthor = (author: CommitIdentity): boolean => {
  const plain = plainAuthor(author);
  return plain.name === author.name && plain.email === author.email;
};

const OTHER_NAME =
  'the commit names the AI in other words than this version of the check would. They fit what the author of the change signed';

/**
 * Programs obey the words of a commit, and the author can replace them, so they have to be exactly ours. What is only a
 * hint is added to `notes`.
 */
export async function commitProblems(
  { commit, author, committer }: ComparedCommit,
  { task, attestations }: Evidence,
  certificate: Certificate,
  opener: number | undefined,
  notes: string[],
): Promise<string[]> {
  const own = attestations.find(({ assigned_role }) => assigned_role === 'implementer');
  const agent = own && (await openAttestation(own.envelope, own.public_key))?.predicate.agent;
  if (!agent) return ['its evidence has no statement by its author'];
  const signer = task.policy.submission.sign_off === 'dco' ? (commit.author ?? null) : null;
  const record = namedRecord(commit.message);
  const facts = {
    ...certificate,
    ...(record ? { record } : {}),
    ...(certificate.opened_by ? { written_by: certificate.submitter_login } : {}),
  };
  const words = commitWords(task, agent);
  const named = /\nAssisted-by: ([^\n]*)/.exec(commit.message)?.[1] ?? words.assistant;
  const other = named !== words.assistant && mayBeNamed(named, agent);
  if (other) notes.push(OTHER_NAME);
  const ours = commitMessage({ ...words, ...(other ? { assistant: named } : {}), ...facts }, signer);
  const others = [author, committer].some((account) => account && account.id !== opener);
  return [
    ...(commit.message.trimEnd() === ours.trimEnd() ? [] : ['its commit says something else than ours']),
    ...(others ? ['its commit names somebody else as its author'] : []),
    ...(commit.author && !isPlainAuthor(commit.author)
      ? ['the name in its commit has signs that programs obey']
      : []),
  ];
}
