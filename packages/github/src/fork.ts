import {
  type CommitWords,
  candidateDigest,
  commitMessage,
  type Envelope,
  openRelease,
  type RecordRef,
  type Release,
  ReleaseSchema,
  RepoNameSchema,
} from '@invitedhands/protocol';
import { usableAuthor } from './author.ts';
import { SubmissionError, whyNotPushed } from './git.ts';
import { prepareUpload, type UploadOptions } from './upload.ts';

export { type GitProgram, gitEnvironment, SubmissionError } from './git.ts';

/**
 * Turns the board's permission into one branch in the volunteer's own copy of the project, and a link where a person can
 * read the change and open the pull request. This code never holds a login for the project itself and cannot open a pull
 * request there.
 *
 * The commit is assembled with Git plumbing in an empty bare repository: nothing is checked out, so hooks, filters,
 * symlinks and submodules of the project never come into play.
 */

export interface ForkOptions extends UploadOptions {
  authorization: Envelope;
  board_key: string;
  device_id: string;
  /**
   * The words of the commit and of the pull request, made on this computer from the evidence. The permission has some of
   * the board as well. They are never used: the board can be newer than this program, and it can lie.
   */
  words: CommitWords & { body: string };
  /** Name of the volunteer's copy. Its owner is always the authorised login. */
  fork_name: string;
  /** Set only after the person confirmed the project's sign-off or licence agreement terms for this change. */
  sign_off: boolean;
  /** The newest line of the public record that this computer has read, for the commit. */
  record?: RecordRef | undefined;
  /** The account that wrote the change, when it is not the one that opens the pull request. */
  written_by?: string | undefined;
  now: number;
  /** Tests replace GitHub with local bare repositories. */
  remote_url?: (owner: string, name: string) => string;
}

export interface PreparedBranch {
  release: Release;
  commit: string;
  push_url: string;
  /**
   * Uploads the branch. Separate so the caller can show everything before anything leaves the device. Returns the
   * commit that stands in the copy: an earlier attempt can have left the same one there, with another time.
   */
  push(): Promise<string>;
  compare_url: string;
  /** True when the link is too long to carry the description, so the person must paste it. */
  paste_body: boolean;
  cleanup(): Promise<void>;
}

export function compareUrl(
  release: Pick<Release, 'repository' | 'submitter_login' | 'branch' | 'base_branch'>,
  forkName: string,
  { title, body }: Pick<ForkOptions['words'], 'title' | 'body'>,
): { url: string; paste_body: boolean } {
  const { owner, name } = release.repository;
  const head = `${release.submitter_login}:${forkName}:${release.branch}`;
  const base = `https://github.com/${owner}/${name}/compare/${encodeURIComponent(release.base_branch)}...${head
    .split(':')
    .map(encodeURIComponent)
    .join(':')}`;
  const withBody = `${base}?${new URLSearchParams({ quick_pull: '1', title, body })}`;
  // GitHub answers 414 for very long links. Stay well below the limits of browsers and proxies.
  if (withBody.length <= 6000) return { url: withBody, paste_body: false };
  return {
    url: `${base}?${new URLSearchParams({ quick_pull: '1', title })}`,
    paste_body: true,
  };
}

/** Whatever a stranger wrote into an issue: one line stays one line, and nothing in the text controls a terminal. */
const areUsable = ({ title, assistant, body }: ForkOptions['words']): boolean =>
  ReleaseSchema.pick({ title: true, assistant: true, body: true }).safeParse({ title, assistant, body })
    .success && !/[^\n\P{Cc}]/u.test(body);

export async function prepareBranch(options: ForkOptions): Promise<PreparedBranch> {
  const release = await openRelease(options.authorization, options.board_key, options.now);
  if (!release) throw new SubmissionError('the release authorization is invalid or has expired');
  if (release.submitter_device !== options.device_id) {
    throw new SubmissionError('this authorization belongs to another device');
  }
  if ((await candidateDigest(options.changeset)) !== release.candidate_digest) {
    throw new SubmissionError('the change differs from the one that was verified');
  }
  if (options.changeset.baseline_commit !== release.baseline_commit) {
    throw new SubmissionError('the change was made for another commit');
  }
  if (!RepoNameSchema.safeParse(options.fork_name).success) {
    throw new SubmissionError('the fork name is not valid');
  }
  if (release.sign_off !== 'none' && !options.sign_off) {
    throw new SubmissionError(
      release.sign_off === 'dco'
        ? 'this project requires you to certify the Developer Certificate of Origin yourself'
        : 'this project requires you to confirm that you signed its contributor licence agreement',
    );
  }
  if (!areUsable(options.words))
    throw new SubmissionError(
      'the text of the pull request is too long or has characters that are not allowed',
    );
  const author = usableAuthor(options.author);
  const started = Date.now();

  const remote = options.remote_url ?? ((owner, name) => `https://github.com/${owner}/${name}.git`);
  const upstream = remote(release.repository.owner, release.repository.name);
  const fork = remote(release.submitter_login, options.fork_name);
  if (upstream.toLowerCase() === fork.toLowerCase()) {
    throw new SubmissionError('the fork is the upstream repository; a separate fork is required');
  }

  const { commit, push, cleanup } = await prepareUpload({
    ...{
      changeset: options.changeset,
      author,
      git: options.git,
      ask: options.ask,
      checkout: options.checkout,
    },
    ...{ project: upstream, to: fork, name: release.branch, account: release.submitter_login },
    message: commitMessage(
      {
        candidate_digest: release.candidate_digest,
        evidence_digest: release.evidence_digest,
        title: options.words.title,
        assistant: options.words.assistant,
        ...(options.record ? { record: options.record } : {}),
        ...(options.written_by === undefined ? {} : { written_by: options.written_by }),
      },
      release.sign_off === 'dco' ? author : null,
    ),
    at: release.issued_at,
    whyNot: (problem) => whyNotPushed(problem, 'your copy of the project'),
  });
  const link = compareUrl(release, options.fork_name, options.words);
  return {
    ...{ release, commit, cleanup, push_url: fork, compare_url: link.url, paste_body: link.paste_body },
    push: async () => {
      // The person may have taken their time, and consent can be withdrawn meanwhile.
      if (options.now + (Date.now() - started) >= release.expires_at)
        throw new SubmissionError('the release authorization has expired; ask for a new one');
      return push();
    },
  };
}
