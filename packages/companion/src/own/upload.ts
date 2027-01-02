import { type OwnBranch, type OwnBranchOptions, SubmissionError } from '@invitedhands/github/own-branch';
import {
  ChangesetSchema,
  candidateDigest,
  DigestSchema,
  digestOf,
  type RepoRef,
  RepoRefSchema,
  repoKey,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { CliError } from '../errors.ts';
import { type Gh, type OpenedPull, SignedIn } from '../github-login.ts';
import { noreply, readPublic, repoPath, Unanswered } from '../github-public.ts';
import { readWithLogin } from './login.ts';
import { holds, lastCommit } from './main-branch.ts';
import { ownPullRequest, type WrittenResult } from './pull-request.ts';

/**
 * The last step of a maintainer's own job, and the only one that others can see: a new branch in the project and a pull
 * request from it, in the name of the maintainer. First everything is put together and shown. Then the person says yes
 * to exactly that, and exactly that goes up. A branch in the project gets the secrets of the project, so there is no
 * way around the yes. Nothing here can merge, release, set a tag or touch a branch that is there already.
 */

/** Everything that others will see. Whoever asks for the yes shows all of it, the change first. */
const OwnUploadSchema = z.strictObject({
  repository: RepoRefSchema,
  /** The full name of the original, when this project is a copy. Nothing goes there. */
  copy_of: z.string().max(200).nullable(),
  issue: z.int().positive().nullable(),
  /** Where the pull request wants to go. */
  base: z.string().min(1).max(250),
  title: z.string().max(300),
  body: z.string().max(60_000),
  assistant: z.string().max(130),
  changeset: ChangesetSchema,
  candidate_digest: DigestSchema,
  /** The account of the program `gh`. Null: Git asks the person, and they open the pull request with a link. */
  login: z.string().max(60).nullable(),
  /** Stands in the commit, and everybody can read it. */
  author: z.strictObject({ name: z.string().min(1).max(200), email: z.string().min(3).max(200) }),
  /** What the person has to confirm for this change, besides the yes. */
  sign_off: z.enum(['none', 'dco', 'cla']),
  simulated: z.boolean(),
  /** Of everything above. The yes names it. */
  digest: DigestSchema,
});
export type OwnUpload = z.infer<typeof OwnUploadSchema>;

interface UploadYes {
  /** The `digest` of what the person saw. */
  digest: string;
  at: number;
  /** They confirmed the sign-off or the licence agreement of the project for this change. */
  signs?: boolean;
}

type NoUpload = {
  code:
    | 'simulated'
    /** The account may not write to the project, or the project is archived, private or somewhere else now. */
    | 'not_allowed'
    /** It is not what the person said yes to, the yes is old, or something to confirm is missing. */
    | 'no_yes'
    | 'no_login'
    /** The main branch does not hold the commit any more that the work began with. */
    | 'start_again'
    | 'no_answer'
    | 'cancelled'
    | 'failed';
  why: string;
};
export type PreparedUpload = { ok: true; upload: OwnUpload } | ({ ok: false } & NoUpload);

export type Uploaded =
  | { outcome: 'opened'; number: number; url: string; branch: string | null; notes: string[] }
  /** The branch is in the project. The person opens the pull request with this link. `why`: what went wrong, if anything. */
  | { outcome: 'link'; branch: string; url: string; paste_body: boolean; why: string | null }
  | ({ outcome: 'not_uploaded' } & NoUpload);

interface UploadPorts {
  /** GitHub's program. Without it, Git asks the person for their login. */
  gh?: Gh;
  /** Reads at GitHub without a login, when there is no `gh`. */
  fetch?: typeof fetch;
  /** `prepareOwnBranch` of `@invitedhands/github/own-branch`, with the Git of this computer. */
  prepareBranch: (options: Omit<OwnBranchOptions, 'git'>) => Promise<OwnBranch>;
  /** The folder of the project that the person works in. */
  checkout?: string | undefined;
  now: () => number;
  signal: AbortSignal;
  onProgress: (message: string) => void;
}

class Stopped extends Error {
  readonly code: NoUpload['code'];
  constructor(code: NoUpload['code'], why: string) {
    super(why);
    this.code = code;
  }
}

const NO_ANSWER = 'GitHub gave no answer that can be used. Nothing was uploaded. Try again later.';
function whyNot(error: unknown): NoUpload {
  if (error instanceof Stopped) return { code: error.code, why: error.message };
  if (error instanceof Unanswered) return { code: 'no_answer', why: NO_ANSWER };
  // Both are written for the person.
  if (error instanceof SubmissionError || error instanceof CliError)
    return { code: 'failed', why: error.message };
  throw error;
}

const RightsSchema = z.object({
  full_name: z.string(),
  private: z.boolean(),
  archived: z.boolean(),
  permissions: z.object({ push: z.boolean() }).optional(),
});

/** GitHub decides this at the upload too. Asked first, so that nobody reads an error of Git. */
async function requireRights(gh: Gh, repo: RepoRef): Promise<void> {
  const found = await readPublic(readWithLogin(gh), repoPath(repo), RightsSchema);
  const name = `${repo.owner}/${repo.name}`;
  if (!found || found.data.private)
    throw new Stopped('not_allowed', `There is no public project ${name} at GitHub.`);
  const { full_name, archived, permissions } = found.data;
  if (full_name.toLowerCase() !== repoKey(repo))
    throw new Stopped('not_allowed', `${name} has another name now, so nothing was uploaded.`);
  if (archived) throw new Stopped('not_allowed', `${name} is archived, so nothing can be added to it.`);
  if (permissions?.push !== true)
    throw new Stopped('not_allowed', `The account of the program "gh" may not write to ${name}.`);
}

/**
 * The pull request brings along whatever its start has and the main branch has not. That can be something that an attacker had
 * put there and the maintainer took out again, and nobody has shown it to them.
 */
async function requireStart(read: typeof fetch, { repository, base, changeset }: OwnUpload): Promise<void> {
  const now = await lastCommit(read, repository, base);
  if (now === null || !(await holds(read, repository, now, changeset.baseline_commit)))
    throw new Stopped(
      'start_again',
      `The branch ${base} does not hold the commit any more that this work began with, so other things could come along. Nothing was uploaded. Please let your AI start again.`,
    );
}

const digestIt = ({ digest: _, ...shown }: OwnUpload): Promise<string> => digestOf(shown);

/**
 * Puts together what would go up. It only reads. `author`: only without `gh`, from the person, because the address is
 * public later. With `gh` it is the address that GitHub has for that account, which leads to no mailbox.
 */
export async function prepareUpload(
  result: WrittenResult,
  { gh, author }: { gh?: Gh; author?: OwnUpload['author'] },
): Promise<PreparedUpload> {
  try {
    const { repository, copy_of, request, branch: base, changeset, sign_off, simulated } = result;
    if (request.kind === 'check') throw new Stopped('failed', 'A check has nothing to upload.');
    if (gh) await requireRights(gh, repository);
    // GitHub shows such a link next to the original, and one wrong click would send the change there.
    else if (copy_of !== null)
      throw new Stopped(
        'no_login',
        `This project is a copy of ${copy_of}. For a copy the program "gh" is needed.`,
      );
    const account = gh ? await new SignedIn(gh).account() : null;
    const by = account ? { name: account.login, email: noreply(account) } : author;
    if (!by) throw new Stopped('no_login', 'A name and an address for the commit are needed.');
    const { assistant, ...text } = ownPullRequest(result, account?.login ?? null);
    const shown = {
      ...{ repository, copy_of, base, ...text, assistant, changeset, sign_off, simulated },
      issue: request.kind === 'issue' ? request.number : null,
      candidate_digest: await candidateDigest(changeset),
      login: account?.login ?? null,
      author: by,
    };
    const digest = await digestIt({ ...shown, digest: '' });
    return { ok: true, upload: OwnUploadSchema.parse({ ...shown, digest }) };
  } catch (error) {
    return { ok: false, ...whyNot(error) };
  }
}

/** What the question says next to the change, in this order. */
export function whatUploadDoes({ repository, base, login, issue, copy_of }: OwnUpload): string[] {
  const name = `${repository.owner}/${repository.name}`;
  return [
    `This makes a new branch in ${name} and ${login === null ? 'gives you a link for' : `opens`} a pull request into ${base}${login === null ? '' : `, as ${login}`}. Everybody can see both.`,
    ...(copy_of === null ? [] : [`${name} is a copy. Nothing goes to ${copy_of}.`]),
    'Then the workflows of your project start, as for every branch in it. Some of them may use its secrets. So say yes only when you have read the whole change.',
    `Nothing is merged and nothing is released.${issue === null || copy_of !== null ? '' : ` When you merge it, GitHub closes issue ${issue}.`}`,
  ];
}

/** A yes is for now. Whoever comes back later sees the change once more. */
const YES_LASTS = 15 * 60_000;

async function requireYes(upload: OwnUpload, yes: UploadYes, now: number): Promise<void> {
  if (upload.digest !== (await digestIt(upload)) || yes.digest !== upload.digest)
    throw new Stopped('no_yes', 'This is not what you said yes to, so nothing was uploaded.');
  if (yes.at > now + 60_000 || now - yes.at > YES_LASTS)
    throw new Stopped('no_yes', 'Your yes is older than 15 minutes. Please look at the change once more.');
  if (upload.sign_off !== 'none' && yes.signs !== true)
    throw new Stopped(
      'no_yes',
      upload.sign_off === 'dco'
        ? 'Your project asks for a sign-off (Developer Certificate of Origin). Only you can give it.'
        : 'Your project asks for a signed licence agreement. Please confirm that you signed it.',
    );
}

/** For whoever opens it by hand. GitHub refuses very long links. */
function compareLink({ repository, base, title, body }: OwnUpload, branch: string): [string, boolean] {
  const page = `https://github.com/${repository.owner}/${repository.name}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`;
  const link = (more: Record<string, string>): string =>
    `${page}?${new URLSearchParams({ quick_pull: '1', title, ...more })}`;
  const whole = link({ body });
  return whole.length <= 6000 ? [whole, false] : [link({}), true];
}

/** `rehearse_in`: a repository on this computer, as in the practice world. A made-up result can only go there, and a real one never. */
export async function uploadOwn(
  given: OwnUpload,
  yes: UploadYes,
  { gh, fetch: open, prepareBranch, now, signal, onProgress, checkout }: UploadPorts,
  rehearse_in?: string,
): Promise<Uploaded> {
  const stillWanted = (): void => {
    if (signal.aborted) throw new Stopped('cancelled', 'You stopped it. Nothing was uploaded.');
  };
  let branch: OwnBranch | null = null;
  try {
    const upload = OwnUploadSchema.parse(given);
    const { repository, changeset, candidate_digest, issue, assistant, author, sign_off, login } = upload;
    if (upload.simulated !== (rehearse_in !== undefined))
      throw new Stopped('simulated', 'This was only a rehearsal, so there is nothing to upload.');
    if (rehearse_in !== undefined && !rehearse_in.startsWith('file:///'))
      throw new Stopped('simulated', 'A rehearsal only goes into a repository on this computer.');
    await requireYes(upload, yes, now());
    const github = gh && login !== null ? new SignedIn(gh) : null;
    if (gh && github) {
      const { login: today } = await github.account();
      if (today !== login)
        throw new Stopped('no_yes', `The program "gh" is signed in as ${today} now, and not as ${login}.`);
      await requireRights(gh, repository);
    } else if (login !== null)
      throw new Stopped('no_login', 'The program "gh" is not on this computer any more.');
    const read = github && gh ? readWithLogin(gh) : open;
    if (!read) throw new Unanswered();
    await requireStart(read, upload);

    onProgress('Putting the commit together.');
    branch = await prepareBranch({
      ...{ repository, changeset, candidate_digest, issue, assistant, author, at: yes.at },
      sign_off: sign_off === 'dco',
      ask: github === null,
      checkout,
      ...(rehearse_in === undefined ? {} : { remote_url: () => rehearse_in }),
    });
    const { branch: name } = branch;
    // Opened by us, and then the computer was switched off. Also when it is closed: a second one is never made.
    const before = await github?.pullOf(repository, repository.owner, name);
    if (before)
      return opened(repository, before.number, null, [
        `It was there already${before.state === 'open' ? '' : ', and it is closed'}.`,
        ...whatIsOther(upload, before, await branch.there()),
        ...(github ? await otherOpener(github, upload, before.number) : []),
      ]);
    // Once more, as late as it can be: putting the commit together takes a while.
    await requireStart(read, upload);
    stillWanted();
    onProgress('Uploading the branch.');
    const commit = await branch.push();
    // From here on it is public, so whatever goes wrong now, the person hears where it is.
    const [url, paste_body] = compareLink(upload, name);
    const link = { outcome: 'link' as const, branch: name, url, paste_body };
    const moved = await movedSince(read, upload);
    if (!github) return { ...link, why: moved[0] ?? null };
    try {
      const { login: today } = await github.account();
      if (today !== login)
        throw new Stopped(
          'no_yes',
          `The program "gh" is signed in as ${today} now, and not as ${login}, so no pull request was opened with it.`,
        );
      const { title, body, base } = upload;
      const pull = await github.openPull(repository, repository.owner, repository.name, {
        ...{ title, body, base, branch: name },
      });
      return opened(repository, pull.number, name, [
        ...whatIsOther(upload, pull, commit),
        ...(await otherOpener(github, upload, pull.number)),
        ...moved,
      ]);
    } catch (error) {
      return { ...link, why: [whyNot(error).why, ...moved].join(' ') };
    }
  } catch (error) {
    return { outcome: 'not_uploaded', ...whyNot(error) };
  } finally {
    await branch?.cleanup();
  }
}

const OTHER_COMMIT =
  'It holds another commit than the one that you read. Somebody else changed the branch. Please look at it and close it.';

/** The main branch can also change while the branch goes up. Then it is public already, and the person hears it. */
async function movedSince(read: typeof fetch, upload: OwnUpload): Promise<string[]> {
  try {
    await requireStart(read, upload);
    return [];
  } catch (error) {
    return [
      error instanceof Stopped
        ? `The branch ${upload.base} lost the commit that this work began with while it went up, so the pull request can bring back what was taken out. Do not merge it. Close it and delete its branch.`
        : `Whether ${upload.base} still holds the commit that this work began with cannot be told. Look at every commit of the pull request before you merge it.`,
    ];
  }
}

const OpenerSchema = z.object({ user: z.object({ login: z.string() }) });

/** Who GitHub says opened it. `head.user` cannot tell: that is the owner of the project that holds the branch. */
async function otherOpener(
  github: SignedIn,
  { repository, login }: OwnUpload,
  number: number,
): Promise<string[]> {
  if (login === null) return [];
  const found = await github
    .ask(`repos/${repository.owner}/${repository.name}/pulls/${number}`)
    .catch(() => null);
  const opener = OpenerSchema.safeParse(found).data?.user.login;
  if (opener === undefined) return ['GitHub did not say which account opened it.'];
  return opener.toLowerCase() === login.toLowerCase()
    ? []
    : [`It was opened by the account ${opener.slice(0, 60)}, and not by ${login} as you were told.`];
}

/** `commit`: the one that stands in the project and that the person has read, or null when there is none. */
function whatIsOther(
  { repository, base }: OwnUpload,
  { head, base: into, state }: OpenedPull,
  commit: string | null,
): string[] {
  const elsewhere = into.ref !== base || into.repo.full_name.toLowerCase() !== repoKey(repository);
  // The branch of a closed one is usually deleted, and then nobody can compare it.
  const gone = commit === null && state !== 'open';
  return [
    ...(gone ? ['Whether it held exactly the change that you read cannot be told any more.'] : []),
    ...(!gone && head.sha !== commit ? [OTHER_COMMIT] : []),
    ...(elsewhere
      ? [`It goes into ${into.repo.full_name}, branch ${into.ref}, and not where you said.`]
      : []),
  ];
}

const opened = (
  { owner, name }: RepoRef,
  number: number,
  branch: string | null,
  notes: string[],
): Uploaded => ({
  ...{ outcome: 'opened', number, branch, notes },
  url: `https://github.com/${owner}/${name}/pull/${number}`,
});
