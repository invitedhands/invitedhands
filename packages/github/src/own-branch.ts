import { candidateDigest, type RepoRef, RepoRefSchema } from '@invitedhands/protocol';
import { type CommitIdentity, usableAuthor } from './author.ts';
import { SubmissionError, whyNotPushed } from './git.ts';
import { prepareUpload, type Upload, type UploadOptions } from './upload.ts';

export { SubmissionError } from './git.ts';

/**
 * Uploads a change of a maintainer's own AI as one new branch in their own project, after they have read it. It can do
 * nothing else there: the name of the branch always begins the same, the branch must not exist yet, and there is no
 * way to a tag, to the main branch, to a merge or to a release.
 */

/** With the login of `gh`, the name of the author is that account. */
export interface OwnBranchOptions extends UploadOptions {
  repository: RepoRef;
  /** What the person said yes to. */
  candidate_digest: string;
  /** Null when there is no issue. */
  issue: number | null;
  /** The program and the model, from `assistantName`. */
  assistant: string;
  /** Set only after the person confirmed the project's sign-off for this change. */
  sign_off: boolean;
  /** The moment of the yes. */
  at: number;
  /** Tests replace GitHub with a repository on this computer. */
  remote_url?: (repository: RepoRef) => string;
}

export interface OwnBranch extends Upload {
  branch: string;
}

/** Nothing of an issue or of an AI is in it. Some services put the name of a branch into a command. */
export const ownBranchName = (issue: number | null, candidate: string): string =>
  `invitedhands/${issue === null ? 'change' : `issue-${issue}`}-${candidate.replace('sha256:', '').slice(0, 12)}`;
const OWN_BRANCH = /^invitedhands\/(?:change|issue-\d{1,10})-[0-9a-f]{12}$/;

const ASSISTANT = /^[A-Za-z0-9 ._+-]{1,60}(?: \([A-Za-z0-9 ._+-]{1,60}\))?$/;

/**
 * Many projects have helpers that obey a maintainer, and this commit is by one. So it holds no word of an issue or of
 * an AI, and no number that GitHub would make a link of.
 */
export function ownCommitMessage(
  { issue, assistant }: Pick<OwnBranchOptions, 'issue' | 'assistant'>,
  signer: CommitIdentity | null,
): string {
  if (!ASSISTANT.test(assistant)) throw new SubmissionError('the name of the assistant is not usable');
  return [
    issue === null ? 'Change by the AI of a maintainer' : `Change for issue ${issue}`,
    '',
    "The maintainer's own AI wrote this.",
    '',
    `Assisted-by: ${assistant}`,
    ...(signer ? [`Signed-off-by: ${signer.name} <${signer.email}>`] : []),
    '',
  ].join('\n');
}

function whyNotInProject(problem: string): string {
  if (/without `?workflows?`? (?:scope|permission)/i.test(problem))
    return 'the login of the program "gh" may not change workflows. To allow it: gh auth refresh --scopes workflow';
  if (/GH013|GH006|rule violations|protected branch/i.test(problem))
    return 'a rule of your project does not allow this branch';
  if (/permission to \S+ denied/i.test(problem)) return 'this account may not write to the project';
  return whyNotPushed(problem, 'your project');
}

export async function prepareOwnBranch(options: OwnBranchOptions): Promise<OwnBranch> {
  const { changeset, issue, assistant, at } = options;
  const repository = RepoRefSchema.parse(options.repository);
  if ((await candidateDigest(changeset)) !== options.candidate_digest)
    throw new SubmissionError('the change differs from the one that you said yes to');
  const author = usableAuthor(options.author);
  const branch = ownBranchName(issue, options.candidate_digest);
  if (!OWN_BRANCH.test(branch)) throw new SubmissionError('the name of the branch is not usable');
  const project =
    options.remote_url?.(repository) ?? `https://github.com/${repository.owner}/${repository.name}.git`;
  const upload = await prepareUpload({
    ...{ changeset, author, at, git: options.git, ask: options.ask, checkout: options.checkout },
    ...{ project, to: project, name: branch, account: options.author.name },
    message: ownCommitMessage({ issue, assistant }, options.sign_off ? author : null),
    whyNot: whyNotInProject,
  });
  return { branch, ...upload };
}
