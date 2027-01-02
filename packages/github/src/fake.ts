import {
  type Comment,
  claimsOf,
  gitBlobId,
  type IssueSnapshot,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type RepoRef,
  type RepoSnapshot,
  repoKey,
  utf8,
} from '@invitedhands/protocol';
import { FOUND_PAGE, LABEL_OF } from './find-projects.ts';
import { CHANGED_FILES_PULLS } from './goal.ts';
import { canStart, LISTED_ISSUES, listOf } from './issue-list.ts';
import { nextFrom, OPEN_PULLS_PAGE, possibleNumbers } from './open-pulls.ts';
import type { Past, ProjectPast } from './past.ts';
import {
  blobsOf,
  filled,
  PULL_READ_REQUESTS,
  type PullFileFacts,
  type PullFileSideFacts,
  type PullReading,
  type PullRef,
  type PullWanted,
} from './pull-reader.ts';
import {
  type Account,
  type ApprovalFacts,
  type BranchPull,
  type ChangedFiles,
  type FoundPage,
  type Gist,
  type GitHubReader,
  type GoalPart,
  type IssueList,
  type OpenPullPage,
  type PullSnapshot,
  type PullState,
  type Reading,
  type ReadRequest,
  UpstreamError,
} from './reader.ts';

/** In-memory GitHub for tests and the local demo. Behaves like the reader contract; talks to nothing. */

export interface FakeRepo {
  owner: string;
  name: string;
  is_public: boolean;
  is_archived: boolean;
  is_disabled: boolean;
  is_fork: boolean;
  accepts_outside_pull_requests: boolean;
  default_branch: string;
  license_spdx: string | null;
  topics: string[];
  /** False when it belongs to an organization. */
  owned_by_person: boolean;
  /** Each call of `addRepo` makes another project, also under a name that was there before. */
  project_id: number;
  /** When the account or the organization was opened. */
  owner_since?: number;
  /** A project with a past, see `readProjects`. Otherwise it was made yesterday. */
  is_established?: boolean;
  /** Logins that can be assigned to issues, besides the owner. */
  collaborators: string[];
  head: string;
  /** Files at the default branch head. */
  files: Record<string, string>;
  issues: Map<number, IssueSnapshot>;
  /**
   * All there are. One that did not come from `addPullRequest` is old, changes no file and has no text. `closed_by`: who
   * closed it. Without it, GitHub does not say. `project_wrote`: somebody of the project commented.
   */
  pulls: Map<number, PullSnapshot & { closed_by?: string; project_wrote?: boolean; created_at?: number }>;
}

type PullFacts = Omit<PullReading, 'repo' | 'requests'> & { updated_at: number };
/** What `repo.pulls` does not say. */
type PullDetails = Omit<PullFacts, 'number' | 'state' | 'head_commit' | 'base_ref'> & {
  /** The one that was pushed last has the highest. */
  order: number;
};

/** A pull request in the fake: the changed files on both sides, and whatever else a test wants to be different. */
export interface FakePull extends Partial<Omit<PullReading, 'repo' | 'snapshot' | 'number' | 'author'>> {
  number: number;
  /** Without an `id`, it is the number that belongs to the login. */
  author?: { login: string; is_bot: boolean; id?: number | null } | null;
  before?: Record<string, string | Uint8Array>;
  after?: Record<string, string | Uint8Array>;
  /** The text and the state of a draft can stand here as well. */
  body?: string;
  is_draft?: boolean;
  head_ref?: string;
  /** Without it, the copy belongs to the author. */
  head_owner?: string | null;
  snapshot?: Partial<IssueSnapshot>;
  /** When anything last happened to it. Without it, nothing has since it was opened. */
  updated_at?: number;
}

const COMMIT = (digit: string): string => digit.repeat(40);

const isText = (bytes: Uint8Array | undefined): boolean =>
  bytes !== undefined && Buffer.from(bytes).equals(Buffer.from(new TextDecoder().decode(bytes)));

export class FakeGitHub implements GitHubReader {
  readonly repos = new Map<string, FakeRepo>();
  /** Without an `owner_id`, each login gets its own. */
  readonly gists = new Map<string, Omit<Gist, 'owner_id' | 'version'> & Partial<Gist>>();
  /** The number of the account that has this name, in small letters, when it is not just the next free one. */
  readonly numbers = new Map<string, number>();
  /** Names, in small letters, that no person has. */
  readonly nobody = new Set<string>();
  /** When an account was opened. By default long ago. By names in small letters, like all of these. */
  readonly opened = new Map<string, string>();
  /** Where pull requests of an account were merged long ago. By default in two old projects of others. */
  readonly past = new Map<string, RepoRef[]>();
  private readonly accounts: string[] = [];
  /** Only the details. Whether there is such a pull request, and its state, is in `repo.pulls`. */
  private readonly pullRequests = new Map<string, PullDetails>();
  private pushes = 0;
  private projects = 0;
  /** Which pull requests closed an issue, see `closeIssue`. */
  private readonly closers = new Map<string, number[]>();
  private readonly comments = new Map<string, Comment[]>();
  /** Every version stays readable by its id, as on GitHub. */
  private readonly blobs = new Map<string, Uint8Array>();
  /** Set to make every call fail, as an outage or rate limit would. */
  outage: string | null = null;
  /** Decides which comments still count. */
  now: () => number = Date.now;
  calls = 0;

  addRepo(repo: Partial<FakeRepo> & { owner: string; name: string; head: string }): FakeRepo {
    const full: FakeRepo = {
      is_public: true,
      is_archived: false,
      is_disabled: false,
      is_fork: false,
      accepts_outside_pull_requests: true,
      default_branch: 'main',
      license_spdx: 'MIT',
      topics: [],
      owned_by_person: false,
      project_id: ++this.projects,
      collaborators: [],
      files: {},
      issues: new Map(),
      pulls: new Map(),
      ...repo,
    };
    this.repos.set(repoKey(full), full);
    return full;
  }

  addIssue(
    repo: { owner: string; name: string },
    issue: Partial<IssueSnapshot> & { number: number },
  ): IssueSnapshot {
    // Only an issue can be a part of another one.
    const full = issueFrom({ part_of: null, ...issue });
    this.repo(repo).issues.set(full.number, full);
    return full;
  }

  /** What somebody writes under an issue. Readers only learn whether it says that this person wants to do it. */
  addComment(
    ref: { owner: string; name: string },
    number: number,
    { login, text, at = this.now(), is_bot = false }: { login: string; text: string } & Partial<Comment>,
  ): void {
    const key = `${repoKey(ref)}#${number}`;
    this.comments.set(key, [...(this.comments.get(key) ?? []), { login, text, at, is_bot }]);
  }

  private issueWithClaims(repo: FakeRepo, number: number): IssueSnapshot | null {
    const issue = repo.issues.get(number);
    const comments = this.comments.get(`${repoKey(repo)}#${number}`);
    if (!issue || !comments) return issue ?? null;
    return { ...issue, claimed: claimsOf(comments.slice(-100), this.now()) };
  }

  /** Closed by hand, or by merging these pull requests. */
  closeIssue(ref: { owner: string; name: string }, number: number, pulls: number[] = []): void {
    const issue = this.repo(ref).issues.get(number);
    if (!issue) throw new Error(`fake GitHub has no issue ${number}`);
    issue.state = 'closed';
    this.closers.set(`${repoKey(ref)}#${number}`, pulls);
  }

  /** Adding the same number again is a push: the new version replaces the old one, and counts as the newest. */
  async addPullRequest(ref: { owner: string; name: string }, pull: FakePull): Promise<void> {
    const { before = {}, after = {}, number, state = 'open', body = '', is_draft = false } = pull;
    const repo = this.repo(ref);
    const files: PullFileFacts[] = [];
    for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
      files.push({ path, before: await this.side(before[path]), after: await this.side(after[path]) });
    }
    const given = pull.author === undefined ? { login: 'contributor', is_bot: false } : pull.author;
    const author = given && { id: this.accountId(given.login), ...given };
    const login = author?.login ?? null;
    const kind = author?.is_bot ? { author_kind: 'bot' as const } : {};
    const snapshot = issueFrom({ number, author: login, ...kind, body, is_draft, ...pull.snapshot });
    repo.pulls.set(number, {
      ...{ number, state, author: login },
      head_ref: pull.head_ref ?? 'change',
      head_commit: pull.head_commit ?? COMMIT('e'),
      head_owner: pull.head_owner === undefined ? login : pull.head_owner,
      base_ref: pull.base_ref ?? repo.default_branch,
    });
    this.pullRequests.set(`${repoKey(ref)}#${number}`, {
      ...{ author, snapshot },
      merge_base: pull.merge_base ?? COMMIT('b'),
      changed_files: pull.changed_files ?? files.length,
      files: pull.files ?? (files.length > PLATFORM_LIMITS.maxFiles ? [] : files),
      complete: pull.complete ?? true,
      updated_at: pull.updated_at ?? snapshot.created_at ?? 0,
      order: ++this.pushes,
    });
  }

  /** Everything about the pull requests of a project, however they came here, with the newest first. */
  private pullsOf(repo: FakeRepo | undefined): PullFacts[] {
    if (!repo) return [];
    const all = [...repo.pulls.values()].map((pull) => {
      const { order, ...details } =
        this.pullRequests.get(`${repoKey(repo)}#${pull.number}`) ?? this.bare(pull);
      const { number, state, head_commit, base_ref } = pull;
      const snapshot = {
        ...details.snapshot,
        state: state === 'open' ? ('open' as const) : ('closed' as const),
      };
      return { order, facts: { ...{ number, state, head_commit, base_ref }, ...details, snapshot } };
    });
    return all.sort((a, b) => b.order - a.order).map(({ facts }) => facts);
  }

  /** With the pull requests, because GitHub counts them among the issues. */
  issuesOf(ref: { owner: string; name: string }): { issue: IssueSnapshot; is_pull: boolean }[] {
    const repo = this.repo(ref);
    return [
      ...[...repo.issues.values()].map((issue) => ({ issue, is_pull: false })),
      ...this.pullsOf(repo).map(({ snapshot }) => ({ issue: snapshot, is_pull: true })),
    ];
  }

  private bare({ number, author: login }: PullSnapshot): PullDetails {
    const snapshot = issueFrom({ number, author: login });
    return {
      author: login === null ? null : { login, id: this.accountId(login), is_bot: false },
      ...{ merge_base: COMMIT('b'), changed_files: 0, files: [], complete: true },
      ...{ snapshot, updated_at: snapshot.created_at ?? 0, order: 0 },
    };
  }

  private async side(content: string | Uint8Array | undefined): Promise<PullFileSideFacts | null> {
    if (content === undefined) return null;
    const bytes = typeof content === 'string' ? utf8.encode(content) : content;
    const id = await gitBlobId(bytes);
    this.blobs.set(id, bytes);
    return { mode: '100644', id, size: bytes.length, content: null };
  }

  repo(ref: { owner: string; name: string }): FakeRepo {
    const repo = this.repos.get(repoKey(ref));
    if (!repo) throw new Error(`fake GitHub has no repository ${repoKey(ref)}`);
    return repo;
  }

  /** As GitHub does, names the account of whoever put a label on. */
  private withAccounts<T extends IssueSnapshot | null>(issue: T): T {
    if (!issue) return issue;
    const label_events = issue.label_events.map((event) =>
      event.actor === null ? event : { actor_id: this.accountId(event.actor), ...event },
    );
    return { ...issue, label_events };
  }

  private enter(): void {
    this.calls++;
    if (this.outage) throw new UpstreamError(this.outage);
  }

  async read(request: ReadRequest): Promise<Reading | null> {
    this.enter();
    const repo = this.repos.get(repoKey(request));
    if (!repo) return null;
    const blobs: Record<string, string | null> = {};
    for (const path of request.blob_paths ?? []) {
      const text = repo.files[path];
      blobs[path] = text === undefined ? null : await gitBlobId(text);
    }
    const texts: Record<string, string | null> = {};
    for (const path of request.text_files ?? []) texts[path] = repo.files[path] ?? null;
    const found = repo.pulls.get(request.pull_request ?? 0);
    const { created_at: _, ...pull } = found ?? {};
    return structuredClone({
      repo: snapshotOf(repo),
      project_id: repo.project_id,
      owner_id: this.accountId(repo.owner),
      issue:
        request.issue === undefined ? null : this.withAccounts(this.issueWithClaims(repo, request.issue)),
      blobs,
      text_files: texts,
      pull_request: found ? (pull as PullSnapshot) : null,
    });
  }

  async listIssues(ref: { owner: string; name: string }, labels: string[]): Promise<IssueList> {
    this.enter();
    const all = this.repos.get(repoKey(ref))?.issues ?? new Map<number, IssueSnapshot>();
    const lists = labels.map((label) => withLabel(all.values(), [label]).sort((a, b) => a - b));
    const listed = lists.flatMap((numbers) => numbers.slice(0, LISTED_ISSUES));
    const isFree = (number: number): boolean => {
      const { assignees, open_blockers = 0, parts, competing_pull_requests } = all.get(number)!;
      const pulls = competing_pull_requests.length;
      return canStart({ assigned: assignees.length, blocked_by: open_blockers, parts, pulls });
    };
    return listOf(
      new Map(listed.map((number) => [number, isFree(number)])),
      lists.some((numbers) => numbers.length > LISTED_ISSUES),
    );
  }

  async listPullRequests(ref: { owner: string; name: string }, labels: string[]): Promise<number[]> {
    this.enter();
    const pulls = this.pullsOf(this.repos.get(repoKey(ref)));
    return withLabel(
      pulls.map(({ snapshot }) => snapshot),
      labels,
    ).slice(0, 20);
  }

  async listOpenPullRequests(
    ref: { owner: string; name: string },
    { created_from, quiet_since }: { created_from: number; quiet_since: number },
  ): Promise<OpenPullPage> {
    this.enter();
    const all = this.pullsOf(this.repos.get(repoKey(ref)))
      .filter(({ state, updated_at }) => state === 'open' && updated_at <= quiet_since)
      .filter(({ snapshot }) => !snapshot.is_draft)
      .map(({ number, head_commit, author, snapshot }) => ({
        number,
        created_at: snapshot.created_at ?? 0,
        head_commit,
        author: author && { login: author.login, id: author.id },
        ...(snapshot.author_kind ? { author_kind: snapshot.author_kind } : {}),
        labels: snapshot.labels,
      }))
      .filter(({ created_at }) => created_at >= created_from)
      .sort((a, b) => a.created_at - b.created_at || a.number - b.number);
    const pulls = all.slice(0, OPEN_PULLS_PAGE);
    const more = all.length > pulls.length;
    return structuredClone({
      pulls,
      next_from: more ? nextFrom(created_from, pulls.at(-1)!.created_at) : null,
    });
  }

  async pullRequestStates(
    ref: { owner: string; name: string },
    numbers: number[],
  ): Promise<PullState[] | null> {
    const asked = possibleNumbers(numbers);
    if (asked.length === 0) return [];
    this.enter();
    const repo = this.repos.get(repoKey(ref));
    if (!repo) return null;
    const pulls = this.pullsOf(repo);
    return asked.flatMap((number) => {
      const pull = pulls.find((one) => one.number === number);
      if (!pull) return [];
      const { state, head_commit, base_ref, snapshot } = pull;
      return [
        {
          number,
          state,
          head_commit,
          base_ref,
          title: snapshot.title,
          ...this.openerOf(repo.pulls.get(number)!),
        },
      ];
    });
  }

  async pullRequestsFrom(ref: { owner: string; name: string }, branch: string): Promise<BranchPull[] | null> {
    this.enter();
    const repo = this.repos.get(repoKey(ref));
    if (!repo) return null;
    const pulls = [...repo.pulls.values()].filter(({ head_ref }) => head_ref === branch);
    return pulls.reverse().map((pull) => {
      const { number, state, head_commit, base_ref } = pull;
      const details = this.pullRequests.get(`${repoKey(repo)}#${number}`);
      const created_at = pull.created_at ?? details?.snapshot.created_at ?? 0;
      return { number, state, head_commit, base_ref, created_at, ...this.openerOf(pull) };
    });
  }

  private openerOf({
    state,
    head_owner,
    author,
    closed_by,
    project_wrote = false,
  }: Pick<PullSnapshot, 'state' | 'head_owner' | 'author'> & {
    closed_by?: string;
    project_wrote?: boolean;
  }): Pick<PullState, 'account' | 'closed_by_opener'> {
    const who = head_owner ?? author;
    return {
      account: who === null ? null : this.accountId(who),
      closed_by_opener:
        state === 'closed' &&
        !project_wrote &&
        closed_by !== undefined &&
        [head_owner, author].includes(closed_by),
    };
  }

  /** Counts as many calls as the real reader makes requests. */
  async readPullRequest(ref: PullRef, wanted?: PullWanted): Promise<PullReading | null> {
    const before = this.calls;
    try {
      const reading = this.pullReading(ref, wanted);
      return structuredClone(reading && { ...reading, requests: this.calls - before });
    } catch (error) {
      if (error instanceof UpstreamError) error.requests = this.calls - before;
      throw error;
    }
  }

  private pullReading(ref: PullRef, wanted?: PullWanted): PullReading | null {
    let reading = wanted?.earlier ?? null;
    if (!reading) {
      this.enter();
      const repo = this.repos.get(repoKey(ref));
      const pull = this.pullsOf(repo).find(({ number }) => number === ref.number);
      if (repo && pull) {
        const { updated_at: _, ...facts } = pull;
        reading = { repo: snapshotOf(repo), ...facts, snapshot: this.withAccounts(facts.snapshot) };
      }
      const count = reading?.changed_files ?? 0;
      const most =
        PULL_READ_REQUESTS[
          wanted?.brief || count === 0 || count > PLATFORM_LIMITS.maxFiles ? 'brief' : 'facts'
        ];
      for (let request = 1; reading && request < most; request++) this.enter();
      if (wanted?.brief) return reading && briefly(reading);
    }
    if (!reading || !wanted?.contents) return reading;
    const ids = [...blobsOf(reading).keys()];
    if (ids.length === 0) return reading;
    this.enter();
    // GitHub shows only text, and everything else is read file by file, up to a limit.
    const odd = ids.filter((id) => !isText(this.blobs.get(id)));
    for (const _ of odd.slice(0, PULL_READ_REQUESTS.single_files)) this.enter();
    const left_out = new Set(odd.slice(PULL_READ_REQUESTS.single_files));
    const read = ids.filter((id) => !left_out.has(id));
    return filled(reading, new Map(read.map((id) => [id, this.blobs.get(id)!])));
  }

  async goalParts(ref: { owner: string; name: string }, goal: number): Promise<GoalPart[] | null> {
    this.enter();
    const issues = this.repos.get(repoKey(ref))?.issues;
    if (!issues?.has(goal)) return null;
    return [...issues.values()]
      .filter((issue) => issue.part_of === goal)
      .map(({ number, state, assignees, competing_pull_requests }) => ({
        number,
        open: state === 'open',
        taken: assignees.length > 0 || competing_pull_requests.length > 0,
        pulls: (this.closers.get(`${repoKey(ref)}#${number}`) ?? []).filter((pull) =>
          this.isMerged(ref, pull),
        ),
      }));
  }

  async changedFiles(ref: { owner: string; name: string }, numbers: number[]): Promise<ChangedFiles[]> {
    for (let sent = 0; sent < numbers.length; sent += CHANGED_FILES_PULLS) this.enter();
    const merged = this.pullsOf(this.repos.get(repoKey(ref))).filter(({ state }) => state === 'merged');
    return numbers.flatMap((number) => {
      const pull = merged.find((one) => one.number === number);
      if (!pull) return [];
      const { author, files, changed_files } = pull;
      return [
        {
          number,
          author: author && { login: author.login, id: author.id },
          files: files.map(({ path }) => path),
          more: changed_files - files.length,
        },
      ];
    });
  }

  private isMerged(ref: { owner: string; name: string }, number: number): boolean {
    return this.repo(ref).pulls.get(number)?.state === 'merged';
  }

  /** Knows only the labels that are there now. */
  async approvalFacts(
    ref: { owner: string; name: string },
    { issues, login }: { issues: number[]; login: string },
  ): Promise<ApprovalFacts | null> {
    this.enter();
    const repo = this.repos.get(repoKey(ref));
    if (!repo) return null;
    const account = (name: string) => ({ login: name, id: this.accountId(name) });
    const owner = repo.owned_by_person ? account(repo.owner) : null;
    const snapshotOf = (number: number) =>
      this.pullRequests.get(`${repoKey(repo)}#${number}`)?.snapshot ?? repo.issues.get(number);
    const label_events = issues.flatMap((number) => snapshotOf(number)?.label_events ?? []);
    return {
      project_id: repo.project_id,
      owner,
      assignable: [...(owner ? [owner.login] : []), ...repo.collaborators]
        .filter((name) => name.toLowerCase().includes(login.toLowerCase()))
        .map(account),
      labelled: label_events.flatMap(({ label, actor }) =>
        actor === null ? [] : [{ label, by: account(actor) }],
      ),
      labelled_truncated: false,
    };
  }

  async readAccounts(logins: string[]): Promise<Account[]> {
    this.enter();
    return logins
      .filter((login) => !this.nobody.has(login.toLowerCase()))
      .map((login) => ({ login, id: this.accountId(login), since: this.openedAt(login) }));
  }

  private openedAt = (login: string): string =>
    this.opened.get(login.toLowerCase()) ?? '2020-01-01T00:00:00Z';

  async readPast(login: string, before: number): Promise<Past | null> {
    this.enter();
    const name = login.toLowerCase();
    if (this.nobody.has(name)) return null;
    const merged = LONG_AGO < before ? (this.past.get(name) ?? OLD_PROJECTS) : [];
    return { id: this.accountId(login), since: Date.parse(this.openedAt(login)), merged };
  }

  async readProjects(repos: RepoRef[]): Promise<ProjectPast[]> {
    this.enter();
    return repos.flatMap((repo) => {
      const old = OLD_PROJECTS.some((one) => repoKey(one) === repoKey(repo));
      const known = this.repos.get(repoKey(repo));
      if (!old && !known) return [];
      const authors = Array.from({ length: old || known?.is_established ? 10 : 0 }, () => LONG_AGO);
      return [{ repo, first_star: authors.length > 0 ? LONG_AGO : null, authors }];
    });
  }

  private accountId(login: string): number {
    const name = login.toLowerCase();
    const given = this.numbers.get(name);
    if (given !== undefined) return given;
    if (!this.accounts.includes(name)) this.accounts.push(name);
    return 1000 + this.accounts.indexOf(name);
  }

  async findProjects(kind: 'issue' | 'pull_request', from: number | null): Promise<FoundPage> {
    this.enter();
    const hits = [...this.repos.values()].flatMap((repo) => {
      const all =
        kind === 'issue' ? [...repo.issues.values()] : this.pullsOf(repo).map(({ snapshot }) => snapshot);
      return all
        .filter(({ state, labels }) => state !== 'closed' && labels.includes(LABEL_OF[kind]))
        .map(({ created_at = 0 }) => ({ repo, created_at }));
    });
    hits.sort((a, b) => (from === null ? b.created_at - a.created_at : a.created_at - b.created_at));
    const wanted = hits.filter(({ created_at }) => created_at >= (from ?? 0));
    const page = wanted.slice(0, FOUND_PAGE);
    const found = page.map(({ repo }) => repo).filter((repo) => repo.files[POLICY_PATH] !== undefined);
    const more = from !== null && wanted.length > page.length;
    return {
      projects: await Promise.all(
        [...new Set(found)].map(async ({ owner, name, owner_since = 0, files }) => ({
          ...{ owner, name, owner_since },
          policy: await gitBlobId(files[POLICY_PATH]!),
        })),
      ),
      next_from: more ? nextFrom(from, page.at(-1)!.created_at) : null,
    };
  }

  async readGist(id: string): Promise<Gist | null> {
    this.enter();
    const gist = this.gists.get(id);
    return gist
      ? { owner_id: this.accountId(gist.owner), version: id.padEnd(40, '0').slice(0, 40), ...gist }
      : null;
  }
}

const HOUR = 3_600_000;
const LONG_AGO = Date.UTC(2020, 0, 1);
/** Where everybody in the fake has helped before, unless a test says otherwise. */
const OLD_PROJECTS: RepoRef[] = [
  { owner: 'old-tools', name: 'hammer' },
  { owner: 'old-books', name: 'atlas' },
];

/** Unless told otherwise, it was opened long before anybody put a label on it, by somebody outside the project. */
function issueFrom(issue: Partial<IssueSnapshot> & { number: number }): IssueSnapshot {
  const first = Math.min(LONG_AGO, ...(issue.label_events ?? []).map(({ at }) => at));
  const author_kind = issue.author_trusted ? 'member' : 'outside';
  return {
    state: 'open',
    locked: false,
    title: 'Untitled',
    body: '',
    author: 'reporter',
    author_trusted: false,
    ...(issue.author === null ? {} : { author_kind }),
    created_at: Math.max(0, first - HOUR),
    assignees: [],
    labels: [],
    label_events: [],
    edited_at: null,
    edited_by: null,
    competing_pull_requests: [],
    truncated: false,
    ...issue,
  };
}

function briefly(reading: PullReading): PullReading {
  const { shown: _, ...snapshot } = { ...reading.snapshot, body: '' };
  return { ...reading, files: [], complete: false, snapshot };
}

function snapshotOf(repo: FakeRepo): RepoSnapshot {
  const {
    files,
    issues: _,
    pulls: __,
    owned_by_person: ___,
    collaborators: ____,
    project_id: _____,
    ...facts
  } = repo;
  return { ...facts, policy_text: files[POLICY_PATH] ?? null };
}

function withLabel(items: Iterable<IssueSnapshot>, labels: string[]): number[] {
  const wanted = new Set(labels.map((label) => label.toLowerCase()));
  return [...items]
    .filter((item) => item.state === 'open' && item.labels.some((label) => wanted.has(label.toLowerCase())))
    .map((item) => item.number);
}
