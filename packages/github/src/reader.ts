import type { IssueSnapshot, RepoRef, RepoSnapshot } from '@invitedhands/protocol';
import type { Past, ProjectPast } from './past.ts';
import type { PullReading, PullRef, PullWanted } from './pull-reader.ts';

/**
 * Read-only view of public GitHub state. Implementations never write, and make one round trip per call, with four
 * exceptions: `read` makes up to three when an issue has very long comments, `readPast` up to three, `changedFiles` one
 * for every `CHANGED_FILES_PULLS`, and for `readPullRequest` see `PULL_READ_REQUESTS`.
 */

export interface ReadRequest {
  owner: string;
  name: string;
  issue?: number;
  /** Paths whose current blob id at the default branch head is needed. */
  blob_paths?: string[];
  /** Small text files to read at the default branch head, for example another platform's policy file. */
  text_files?: string[];
  pull_request?: number;
}

export interface PullSnapshot {
  number: number;
  state: 'open' | 'closed' | 'merged';
  author: string | null;
  head_ref: string;
  head_commit: string;
  /** Owner of the repository that holds the head branch, or null when it was deleted. */
  head_owner: string | null;
  base_ref: string;
}

export interface Reading {
  repo: RepoSnapshot;
  /**
   * GitHub's number for this project. It never changes, and a name can go to another project. The text in `id` is no
   * replacement, because GitHub has two ways to write that.
   */
  project_id: number;
  /** GitHub's number for the account that owns the project now. Left out when GitHub gave none. */
  owner_id?: number;
  issue: IssueSnapshot | null;
  /** Blob id at head for each requested path; null when the path does not exist. */
  blobs: Record<string, string | null>;
  text_files: Record<string, string | null>;
  pull_request: PullSnapshot | null;
  /** How many requests it took, when it was not one: the comments were new or too long. */
  requests?: number;
}

/** `id` is GitHub's permanent number. A name can be given up and registered by somebody else. */
export interface Account {
  login: string;
  id: number;
  /** When it was opened, as GitHub writes it. */
  since: string;
}

export interface FoundPage {
  /** `owner_since`: when the account or the organization was opened. `policy`: the blob id of its policy file. */
  projects: { owner: string; name: string; owner_since: number; policy: string }[];
  /** Ask again with this for more. Null at the end, and for those where something happened last. */
  next_from: number | null;
}

export interface Gist {
  owner: string;
  /** GitHub's permanent account number. A login can be given up and registered by somebody else. */
  owner_id: number;
  /** The newest version of the text. Together with the id it always leads to exactly these words. */
  version: string;
  text: string;
}

/** What the list says about an open pull request: enough to decide which ones to read. */
export interface OpenPull {
  number: number;
  created_at: number;
  head_commit: string;
  /** Null when the account was deleted. `id`: the account number, null when GitHub gives none. */
  author: { login: string; id: number | null } | null;
  author_kind?: 'member' | 'outside' | 'bot';
  labels: string[];
}

export interface OpenPullPage {
  /** Can be empty although there are others. */
  pulls: OpenPull[];
  /**
   * Null when there are no others. Otherwise ask again with this as `created_from`. It is always later than the one
   * asked with, so asking comes to an end. Pull requests from the same second as the last one are reported again. If
   * more than 100 were opened in one second, those after the first 100 are passed over until some of these are gone.
   */
  next_from: number | null;
}

export interface PullState {
  number: number;
  state: 'open' | 'closed' | 'merged';
  head_commit: string;
  /** Name of the branch that it is meant for. Its author can choose another one at any time. */
  base_ref: string;
  title: string;
  /** GitHub's number for the account whose copy it comes from, or for its author when that copy is gone. */
  account: number | null;
  /**
   * It is closed, nobody but whoever opened it ever closed it, and nobody of the project wrote a word there. Such a word
   * can be "please close this". False when GitHub does not name who closed it: then it counts as the project.
   */
  closed_by_opener: boolean;
}

export type BranchPull = Omit<PullState, 'title'> & {
  /** When it was opened. */
  created_at: number;
};

/** Who has a say in a project, as far as GitHub shows it to everybody. */
export interface ApprovalFacts {
  /** See `Reading`. */
  project_id: number;
  /** Null when the project belongs to an organization. */
  owner: { login: string; id: number } | null;
  /** Of the accounts with a similar name, those that can be assigned to issues here. A stranger cannot. */
  assignable: { login: string; id: number }[];
  /**
   * Who put which label on them, also when it is gone by now. Without labels that a template attached for whoever
   * opened one, and without those by bots and agents.
   */
  labelled: { label: string; by: { login: string; id: number } }[];
  /** Some issue has older label events than were read, so that list can be short. */
  labelled_truncated: boolean;
}

/** One part of a large issue. */
export interface GoalPart {
  /** Null for an issue in another repository. */
  number: number | null;
  open: boolean;
  /** Somebody is assigned to it, or there is an open pull request for it. */
  taken: boolean;
  /** The merged pull requests of this repository that closed it. */
  pulls: number[];
}

/** What a merged pull request changed, by name only. */
export interface ChangedFiles {
  number: number;
  author: { login: string; id: number | null } | null;
  files: string[];
  /** So many others are not in `files`. */
  more: number;
}

export class UpstreamError extends Error {
  readonly retry_after_s: number;
  /** How many requests had been sent for the same thing, this one included. Only set where a look takes several. */
  requests?: number;
  constructor(message: string, retryAfter = 300) {
    super(message);
    this.retry_after_s = retryAfter;
  }
}

/** Numbers of issues, each kind with the oldest first. */
export interface IssueList {
  free: number[];
  /**
   * Those that nobody can start now: somebody is assigned, an open pull request names it, another issue blocks it, or it
   * is split into parts that are not finished.
   */
  taken: number[];
  /** A label has more open issues than one look shows. The newest ones are missing. */
  more_open: boolean;
}

export interface GitHubReader {
  /** Null when the repository does not exist or is not visible. Throws `UpstreamError` when GitHub cannot be read. */
  read(request: ReadRequest): Promise<Reading | null>;
  /** The open issues with any of the labels, at most 100 for each of them. */
  listIssues(repo: RepoRef, labels: string[]): Promise<IssueList>;
  /** Open pull request numbers carrying any of the labels, the most recently updated first, at most 20. */
  listPullRequests(repo: RepoRef, labels: string[]): Promise<number[]>;
  /**
   * A pull request that already exists, pinned to the commits it had when it was read. Null when the repository or
   * the pull request does not exist or is not visible. Throws `UpstreamError` for everything else.
   */
  readPullRequest(ref: PullRef, wanted?: PullWanted): Promise<PullReading | null>;
  /**
   * Open pull requests that are no drafts, were opened at or after `created_from`, and where nothing has happened
   * since `quiet_since`. Those opened first come first, at most 100. A repository that does not exist has none.
   *
   * GitHub's search index lags behind, so a pull request can be missing now and appear later, and so can one that was
   * not quiet yet. Use `next_from` only to go on within one round, and begin each round at the same `created_from`.
   *
   * "Nothing has happened" is GitHub's own time of the last update, which the author can only make later, with a
   * comment for example. GitHub does not document that a push changes it.
   */
  listOpenPullRequests(
    repo: RepoRef,
    wanted: { created_from: number; quiet_since: number },
  ): Promise<OpenPullPage>;
  /**
   * The state of pull requests in the order of `numbers`, at most 100: more are a `RangeError`. One that does not exist
   * is left out. Null: no such repository.
   */
  pullRequestStates(repo: RepoRef, numbers: number[]): Promise<PullState[] | null>;
  /**
   * All pull requests that come from a branch with this name, whoever has it and whatever became of them, the newest
   * first. More than one page is an `UpstreamError`. Null: no such repository.
   */
  pullRequestsFrom(repo: RepoRef, branch: string): Promise<BranchPull[] | null>;
  /** The parts of a large issue. Null when the issue does not exist. */
  goalParts(repo: RepoRef, goal: number): Promise<GoalPart[] | null>;
  /**
   * What these pull requests changed, those that were not merged left out. Every name that is missing is counted, and
   * one that GitHub does not show is an `UpstreamError`. One request for each 25.
   */
  changedFiles(repo: RepoRef, numbers: number[]): Promise<ChangedFiles[]>;
  /**
   * What shows whether the account `login` may approve work here, with the labels of these issues and pull requests.
   * Null when there is no such project.
   */
  approvalFacts(repo: RepoRef, about: { issues: number[]; login: string }): Promise<ApprovalFacts | null>;
  /**
   * Who has these names today, at most 100 in one request. A name that nobody has is left out, and so is one of an
   * organization or a program.
   */
  readAccounts(logins: string[]): Promise<Account[]>;
  /**
   * Projects that have our policy file and an open issue or pull request with our label, at most a hundred at once.
   * `from`: the ones opened since then, the oldest first. Null for those where something happened last.
   */
  findProjects(kind: 'issue' | 'pull_request', from: number | null): Promise<FoundPage>;
  /**
   * Who this account is, and where somebody else merged a pull request of theirs before `before`, at most ten projects.
   * Null when nobody has this name. One request, and up to three for somebody with hundreds of them.
   */
  readPast(login: string, before: number): Promise<Past | null>;
  /** How old these projects are and who worked there first, at most ten. One that GitHub does not show is left out. */
  readProjects(repos: RepoRef[]): Promise<ProjectPast[]>;
  /** A gist with its owner, or null. Also a secret one, which GitHub shows to everybody who knows its id. */
  readGist(id: string): Promise<Gist | null>;
}
