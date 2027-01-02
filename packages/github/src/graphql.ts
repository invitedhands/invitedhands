import { claimsOf, type IssueSnapshot, OwnerSchema, POLICY_PATH, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { AccountsSchema, buildAccountsQuery, toAccounts } from './accounts.ts';
import { buildApproversQuery, toApprovalFacts } from './approvers.ts';
import { buildFindQuery, toFoundPage } from './find-projects.ts';
import { buildFilesQuery, buildGoalQuery, CHANGED_FILES_PULLS, toChangedFiles, toGoalParts } from './goal.ts';
import { askGitHub, type GitHubAccess, readCapped, TooLarge } from './http.ts';
import { buildIssueListQuery, toIssueList } from './issue-list.ts';
import {
  buildBranchQuery,
  buildOpenPullsQuery,
  buildStatesQuery,
  possibleNumbers,
  toBranchPulls,
  toOpenPulls,
  toPullStates,
} from './open-pulls.ts';
import {
  actor,
  DiscussionNode,
  discussionFields,
  entry,
  isPossibleRepo,
  isRegular,
  numbered,
  OF_PROJECT,
  PartErrors,
  pullState,
  type Query,
  RepositoryNode,
  repositoryFields,
  TEXT_FILE,
  textEntry,
  textOf,
  time,
  toDiscussion,
  toRepository,
} from './parts.ts';
import {
  buildPastQuery,
  buildProjectsQuery,
  PAST_OWNERS,
  PAST_ROUNDS,
  type Past,
  type ProjectPast,
  toPastPage,
  toProjects,
} from './past.ts';
import { GistSchema, textOfGist } from './proof.ts';
import { type PullReading, type PullRef, type PullWanted, readPull } from './pull-reader.ts';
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

/**
 * Reads GitHub with GraphQL, most of it with one request per call. The token needs no permissions at all: it only lifts the
 * anonymous limits. Every unknown, partial or oversized answer is an error, never a guess.
 */

const PULL = 'number state repository { nameWithOwner } author { login } headRefName';
/** What people wrote last. Only `claimsOf` ever sees these texts. */
const COMMENTS = 'comments(last: 100) { nodes { author { __typename login } createdAt isMinimized body } }';

export function buildReadQuery(request: ReadRequest, comments = true): Query {
  const { owner, name, text_files = [], blob_paths = [] } = request;
  const texts = numbered('t', 'String!', text_files, (path) => `file(path: ${path}) { ...TextFile }`);
  const blobs = numbered('b', 'String!', blob_paths, (path) => `file(path: ${path}) { oid type mode }`);
  const declared = [...OF_PROJECT, '$policy: String!', ...texts.declared, ...blobs.declared];
  const variables: Record<string, unknown> = {
    ...{ owner, name, policy: POLICY_PATH },
    ...texts.variables,
    ...blobs.variables,
  };
  let issue = '';
  if (request.issue !== undefined) {
    declared.push('$issue: Int!');
    variables.issue = request.issue;
    issue = `issue(number: $issue) {
      state ${discussionFields()}
      issueDependenciesSummary { blockedBy }
      subIssuesSummary { total completed }
      parent { number repository { nameWithOwner } subIssuesSummary { total completed } }
      closing: closedByPullRequestsReferences(first: 20, includeClosedPrs: false) { totalCount nodes { ${PULL} } }
      mentions: timelineItems(last: 50, itemTypes: [CROSS_REFERENCED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes { __typename ... on CrossReferencedEvent { source { __typename ... on PullRequest { ${PULL} } } } }
      }
      updatedAt ${comments ? COMMENTS : ''}
    }`;
  }
  let pull = '';
  if (request.pull_request !== undefined) {
    declared.push('$pull: Int!');
    variables.pull = request.pull_request;
    pull = `pullRequest(number: $pull) {
      number state author { login } headRefName headRefOid headRepositoryOwner { login } baseRefName
    }`;
  }
  const query = `query Read(${declared.join(', ')}) {
    repository(owner: $owner, name: $name, followRenames: false) {
      ${repositoryFields([...texts.fields, ...blobs.fields])}
      ${issue}
      ${pull}
    }
  }
  ${TEXT_FILE}`;
  return { query, variables };
}

const pullNode = z.object({
  number: z.int(),
  state: pullState,
  repository: z.object({ nameWithOwner: z.string() }),
  author: z.object({ login: z.string() }).nullable(),
  headRefName: z.string(),
});

const IssueNode = DiscussionNode.extend({
  state: z.enum(['OPEN', 'CLOSED']),
  // GitHub counts only open issues here. The one that includes closed ones is called totalBlockedBy.
  issueDependenciesSummary: z.object({ blockedBy: z.int() }),
  subIssuesSummary: z.object({ total: z.int(), completed: z.int() }),
  parent: z
    .object({
      number: z.int(),
      repository: z.object({ nameWithOwner: z.string() }),
      subIssuesSummary: z.object({ total: z.int(), completed: z.int() }),
    })
    .nullish(),
  closing: z.object({ totalCount: z.int(), nodes: z.array(pullNode) }),
  mentions: z.object({
    pageInfo: z.object({ hasPreviousPage: z.boolean() }),
    nodes: z.array(
      z.object({
        // A pull request that cannot be read in full must not pass for "something else".
        source: z.discriminatedUnion('__typename', [
          pullNode.extend({ __typename: z.literal('PullRequest') }),
          z.object({ __typename: z.literal('Issue') }),
        ]),
      }),
    ),
  }),
  updatedAt: z.iso.datetime().optional(),
  comments: z
    .object({
      nodes: z.array(
        z.object({ author: actor, createdAt: time, isMinimized: z.boolean(), body: z.string() }).nullable(),
      ),
    })
    .nullish(),
});

const RepoNode = RepositoryNode.extend({
  issue: IssueNode.nullish(),
  pullRequest: z
    .object({
      number: z.int(),
      state: pullState,
      author: z.object({ login: z.string() }).nullable(),
      headRefName: z.string(),
      headRefOid: z.string(),
      headRepositoryOwner: z.object({ login: z.string() }).nullable(),
      baseRefName: z.string(),
    })
    .nullish(),
});

/** Who wants to do it themselves. The maintainer can end such a claim by hiding the comment. */
const claimed = (
  { nodes }: NonNullable<z.infer<typeof IssueNode>['comments']>,
  now: number,
): NonNullable<IssueSnapshot['claimed']> =>
  claimsOf(
    nodes.flatMap((node) =>
      node === null || node.isMinimized
        ? []
        : {
            login: node.author?.login ?? null,
            is_bot: node.author === null ? null : node.author.__typename !== 'User',
            at: node.createdAt,
            text: node.body,
          },
    ),
    now,
  );

function toIssue(node: z.infer<typeof IssueNode>, repository: string, now: number): IssueSnapshot {
  const pulls = new Map<string, IssueSnapshot['competing_pull_requests'][number]>();
  const mentioned = node.mentions.nodes.flatMap(({ source }) => ('state' in source ? [source] : []));
  for (const pull of [...node.closing.nodes, ...mentioned]) {
    if (pull.state !== 'open') continue;
    // A pull request in someone's fork or another project that merely mentions the issue is not competition.
    if (pull.repository.nameWithOwner.toLowerCase() !== repository) continue;
    pulls.set(String(pull.number), {
      number: pull.number,
      author: pull.author?.login ?? null,
      head: pull.headRefName,
    });
  }
  const discussion = toDiscussion(node);
  const { parent } = node;
  const inHere = parent?.repository.nameWithOwner.toLowerCase() === repository;
  return {
    ...discussion,
    state: node.state === 'OPEN' ? 'open' : 'closed',
    competing_pull_requests: [...pulls.values()],
    open_blockers: node.issueDependenciesSummary.blockedBy,
    parts: { total: node.subIssuesSummary.total, completed: node.subIssuesSummary.completed },
    // GitHub allows a parent in another repository. Its number would mean a different issue here.
    ...(parent === undefined ? {} : { part_of: inHere ? parent!.number : null }),
    ...(inHere ? { goal_parts: { ...parent!.subIssuesSummary } } : {}),
    ...(node.comments ? { claimed: claimed(node.comments, now) } : {}),
    truncated:
      discussion.truncated ||
      node.mentions.pageInfo.hasPreviousPage ||
      node.closing.totalCount > node.closing.nodes.length,
  };
}

interface GraphqlReaderOptions extends GitHubAccess {
  /** A token with public read access and no permissions. */
  token: () => string | Promise<string>;
  /** Only tests point this elsewhere. */
  api?: string;
  now?: () => number;
}

const AnswerSchema = z.object({
  data: z.looseObject({ repository: z.unknown().optional(), search: z.unknown().optional() }).nullish(),
  errors: PartErrors,
});
const PullListNode = z.record(
  z.string(),
  z.object({ nodes: z.array(z.object({ number: z.int(), updatedAt: time })) }),
);

const MAX_RESPONSE = 4 * 1024 * 1024;

/**
 * How long we go by comments that were read before. Until then GitHub's time of the last change says whether there is
 * something new. It may not say when somebody hides or corrects a comment, so this cannot be much longer.
 */
const COMMENTS_MS = 10 * 60_000;
const MOST_ISSUES = 500;

/** What the comments of an issue said. `claimed` is missing when there was too much to read. */
interface Heard {
  changed: string;
  at: number;
  claimed: IssueSnapshot['claimed'];
}

class Oversized extends UpstreamError {}

export class GraphqlGitHub implements GitHubReader {
  private readonly options: GraphqlReaderOptions;
  private readonly api: string;
  /** By issue. Anybody can write a hundred long comments, and every look at the issue would cost all of them again. */
  private readonly heard = new Map<string, Heard>();

  constructor(options: GraphqlReaderOptions) {
    this.options = options;
    this.api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  }

  private send(
    path: string,
    init: { method: string; body?: string },
    accept = 'application/vnd.github+json',
  ): Promise<Response> {
    const { token, fetch, timeout_ms } = this.options;
    const headers = { accept, 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' };
    return askGitHub(`${this.api}${path}`, { token, fetch, timeout_ms }, { ...init, headers });
  }

  private text(response: Response): Promise<string> {
    return readCapped(response, MAX_RESPONSE).catch((error) => {
      const why = 'GitHub could not be read completely';
      throw error instanceof TooLarge ? new Oversized(why) : new UpstreamError(why);
    });
  }

  private async parse<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
    const text = await this.text(response);
    try {
      return schema.parse(JSON.parse(text));
    } catch {
      throw new UpstreamError('GitHub answered in an unexpected shape');
    }
  }

  private async post(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<z.infer<typeof AnswerSchema>> {
    const response = await this.send('/graphql', {
      method: 'POST',
      body: JSON.stringify({ query, variables }),
    });
    if (response.status !== 200) throw new UpstreamError(`GitHub answered ${response.status}`);
    return this.parse(AnswerSchema, response);
  }

  /**
   * The repository, what a search found, and which of the things that were asked for GitHub says do not exist.
   * `optional`: what may be missing in the repository.
   */
  private async graphql(
    query: string,
    variables: Record<string, unknown>,
    optional: readonly string[] = ['issue', 'pullRequest'],
  ): Promise<{ repository: unknown; search: unknown; missing: Set<string> }> {
    const body = await this.post(query, variables);
    const missing = new Set((body.errors ?? []).map((error) => `${error.type} ${error.path?.join('.')}`));
    // Only an explicit "not found" about one of these is an answer. Everything else is a gap.
    const answers = ['repository', ...optional.map((name) => `repository.${name}`)];
    for (const problem of missing) {
      if (!answers.some((path) => problem === `NOT_FOUND ${path}`))
        throw new UpstreamError('GitHub returned an incomplete answer');
    }
    const repository = body.data?.repository ?? null;
    if (repository === null && !missing.has('NOT_FOUND repository'))
      throw new UpstreamError('GitHub returned an incomplete answer');
    return { repository, search: body.data?.search, missing };
  }

  async read(request: ReadRequest): Promise<Reading | null> {
    let requests = 0;
    const ask = (comments: boolean): ReturnType<GraphqlGitHub['graphql']> => {
      requests++;
      const { query, variables } = buildReadQuery(request, comments);
      const files = [
        'defaultBranchRef.target.policy',
        ...(request.text_files ?? []).map((_, index) => `defaultBranchRef.target.t${index}`),
        ...(request.blob_paths ?? []).map((_, index) => `defaultBranchRef.target.b${index}`),
      ];
      // A parent that this token may not see is in another repository, because this one can be read.
      // Real GitHub also reports NOT_FOUND in `errors` for every optional `file(path: ...)` that does not exist.
      return this.graphql(query, variables, ['issue', 'pullRequest', 'issue.parent', ...files]);
    };
    /** GitHub's time of the last change of the issue in the last answer. */
    let changed: string | undefined;
    const open = ({ repository, missing }: Awaited<ReturnType<typeof ask>>): Reading | null => {
      if (repository === null) return null;
      try {
        const node = RepoNode.parse(repository);
        changed = node.issue?.updatedAt;
        return this.reading(request, node, missing);
      } catch {
        throw new UpstreamError('GitHub answered in an unexpected shape');
      }
    };
    if (request.issue === undefined) return open(await ask(false));

    const now = (this.options.now ?? Date.now)();
    const key = `${request.owner}/${request.name}#${request.issue}`.toLowerCase();
    const known = this.heard.get(key);
    if (known && now < known.at + COMMENTS_MS) {
      const reading = open(await ask(false));
      if (!reading?.issue) return reading;
      if (changed === known.changed) {
        const { claimed } = known;
        return claimed ? { ...reading, issue: { ...reading.issue, claimed } } : reading;
      }
    }
    // Very long comments must not make the issue unreadable.
    const answer = await ask(true).catch((error) => {
      if (error instanceof Oversized) return ask(false);
      throw error;
    });
    const reading = open(answer);
    this.heard.delete(key);
    if (reading?.issue && changed !== undefined) {
      this.heard.set(key, { changed, at: now, claimed: reading.issue.claimed });
      if (this.heard.size > MOST_ISSUES) this.heard.delete(this.heard.keys().next().value!);
    }
    return reading && requests > 1 ? { ...reading, requests } : reading;
  }

  private reading(request: ReadRequest, node: z.infer<typeof RepoNode>, missing: Set<string>): Reading {
    if (request.issue !== undefined && !node.issue && !missing.has('NOT_FOUND repository.issue'))
      throw new TypeError('no word about the issue');
    if (
      request.pull_request !== undefined &&
      !node.pullRequest &&
      !missing.has('NOT_FOUND repository.pullRequest')
    )
      throw new TypeError('no word about the pull request');
    const target = node.defaultBranchRef.target;
    const textFiles: Record<string, string | null> = {};
    (request.text_files ?? []).forEach((path, index) => {
      textFiles[path] = textOf(textEntry.parse(target[`t${index}`]));
    });
    const blobs: Record<string, string | null> = {};
    (request.blob_paths ?? []).forEach((path, index) => {
      const value = entry.nullable().parse(target[`b${index}`]);
      // A directory or symlink where a file is expected gets an id that matches nothing.
      blobs[path] = value === null ? null : isRegular(value) ? value.oid : 'not-a-regular-file';
    });
    const pull = node.pullRequest;
    const pullRequest: PullSnapshot | null = pull
      ? {
          number: pull.number,
          state: pull.state,
          author: pull.author?.login ?? null,
          head_ref: pull.headRefName,
          head_commit: pull.headRefOid,
          head_owner: pull.headRepositoryOwner?.login ?? null,
          base_ref: pull.baseRefName,
        }
      : null;
    return {
      repo: toRepository(node),
      project_id: node.databaseId,
      ...(node.owner.databaseId && { owner_id: node.owner.databaseId }),
      issue: node.issue
        ? toIssue(
            node.issue,
            `${node.owner.login}/${node.name}`.toLowerCase(),
            (this.options.now ?? Date.now)(),
          )
        : null,
      blobs,
      text_files: textFiles,
      pull_request: pullRequest,
    };
  }

  async listIssues(repo: RepoRef, labels: string[]): Promise<IssueList> {
    const none: IssueList = { free: [], taken: [], more_open: false };
    if (labels.length === 0) return none;
    const { query, variables } = buildIssueListQuery(repo, labels);
    const { repository } = await this.graphql(query, variables);
    return repository === null ? none : toIssueList(repository, repo);
  }

  async listPullRequests(repo: RepoRef, labels: string[]): Promise<number[]> {
    if (labels.length === 0) return [];
    const { query, variables } = buildPullListQuery(repo, labels);
    const { repository } = await this.graphql(query, variables);
    if (repository === null) return [];
    const lists = PullListNode.safeParse(repository);
    if (!lists.success) throw new UpstreamError('GitHub answered in an unexpected shape');
    const nodes = Object.values(lists.data).flatMap((list) => list.nodes);
    nodes.sort((a, b) => b.updatedAt - a.updatedAt || a.number - b.number);
    return [...new Set(nodes.map(({ number }) => number))].slice(0, 20);
  }

  async listOpenPullRequests(
    repo: RepoRef,
    wanted: { created_from: number; quiet_since: number },
  ): Promise<OpenPullPage> {
    if (!isPossibleRepo(repo)) return { pulls: [], next_from: null };
    const { query, variables } = buildOpenPullsQuery(repo, wanted);
    const { repository, search } = await this.graphql(query, variables, []);
    return repository === null ? { pulls: [], next_from: null } : toOpenPulls(search, repo, wanted);
  }

  async pullRequestStates(repo: RepoRef, numbers: number[]): Promise<PullState[] | null> {
    if (!isPossibleRepo(repo)) return null;
    const asked = possibleNumbers(numbers);
    if (asked.length === 0) return [];
    const { query, variables } = buildStatesQuery(repo, asked);
    const names = asked.map((_, index) => `p${index}`);
    const { repository, missing } = await this.graphql(query, variables, names);
    return repository === null ? null : toPullStates(repository, asked, missing);
  }

  async pullRequestsFrom(repo: RepoRef, branch: string): Promise<BranchPull[] | null> {
    if (!isPossibleRepo(repo)) return null;
    const { query, variables } = buildBranchQuery(repo, branch);
    const { repository } = await this.graphql(query, variables);
    return repository === null ? null : toBranchPulls(repository, branch);
  }

  async goalParts(repo: RepoRef, goal: number): Promise<GoalPart[] | null> {
    const { query, variables } = buildGoalQuery(repo, goal);
    const { repository, missing } = await this.graphql(query, variables, ['issue']);
    if (repository === null || missing.has('NOT_FOUND repository.issue')) return null;
    return toGoalParts(repository, repo);
  }

  async changedFiles(repo: RepoRef, numbers: number[]): Promise<ChangedFiles[]> {
    const found: ChangedFiles[] = [];
    for (let from = 0; from < numbers.length; from += CHANGED_FILES_PULLS) {
      const some = numbers.slice(from, from + CHANGED_FILES_PULLS);
      const { query, variables } = buildFilesQuery(repo, some);
      const { repository } = await this.graphql(query, variables, []);
      found.push(...toChangedFiles(repository, some));
    }
    return found;
  }

  async approvalFacts(
    repo: RepoRef,
    about: { issues: number[]; login: string },
  ): Promise<ApprovalFacts | null> {
    if (!isPossibleRepo(repo)) return null;
    const { query, variables } = buildApproversQuery(repo, about);
    const missing = about.issues.map((_, index) => `i${index}`);
    const { repository } = await this.graphql(query, variables, missing);
    return repository === null ? null : toApprovalFacts(repository, about.issues.length);
  }

  readPullRequest(ref: PullRef, wanted?: PullWanted): Promise<PullReading | null> {
    return readPull(
      {
        graphql: (query, variables, optional) => this.graphql(query, variables, optional),
        get: (path, accept) => this.send(path, { method: 'GET' }, accept),
        json: (schema, response) => this.parse(schema, response),
      },
      ref,
      wanted,
    );
  }

  async readAccounts(logins: string[]): Promise<Account[]> {
    if (logins.length > 100) throw new RangeError('too many names for one request');
    const possible = logins.filter((login) => OwnerSchema.safeParse(login).success);
    if (possible.length === 0) return [];
    const body = JSON.stringify(buildAccountsQuery(possible));
    const response = await this.send('/graphql', { method: 'POST', body });
    if (response.status !== 200) throw new UpstreamError(`GitHub answered ${response.status}`);
    return toAccounts(await this.parse(AccountsSchema, response), possible);
  }

  async findProjects(kind: 'issue' | 'pull_request', from: number | null): Promise<FoundPage> {
    const { query, variables } = buildFindQuery(kind, from);
    const { data, errors = [] } = await this.post(query, variables);
    // An organization can close its projects to our access. That says nothing about the others.
    if (errors.some(({ path }) => path?.[0] !== 'search' || path[1] !== 'nodes'))
      throw new UpstreamError('GitHub returned an incomplete answer');
    return toFoundPage(data?.search, from);
  }

  async readPast(login: string, before: number): Promise<Past | null> {
    if (!OwnerSchema.safeParse(login).success) return null;
    const merged = new Map<string, RepoRef>();
    for (let round = 1; ; round++) {
      const { query, variables } = buildPastQuery(login, before, [...merged.keys()]);
      const { data, errors = [] } = await this.post(query, variables);
      const missing = errors.map(({ type, path = [] }) => `${type} ${path.join('.')}`);
      if (missing.includes('NOT_FOUND user')) return null;
      // An organization can close its projects to our access. That says nothing about the others.
      if (errors.some(({ path }) => path?.[0] !== 'search' || path[1] !== 'nodes'))
        throw new UpstreamError('GitHub returned an incomplete answer');
      const page = toPastPage(data ?? {}, before);
      for (const repo of page.merged) {
        const owner = repo.owner.toLowerCase();
        if (!merged.has(owner) && merged.size < PAST_OWNERS) merged.set(owner, repo);
      }
      if (!page.full || round >= PAST_ROUNDS || merged.size >= PAST_OWNERS) {
        const { id, since } = page.user;
        return { id, since, merged: [...merged.values()] };
      }
    }
  }

  async readProjects(repos: RepoRef[]): Promise<ProjectPast[]> {
    if (repos.length > PAST_OWNERS) throw new RangeError('too many projects for one request');
    const possible = repos.filter(isPossibleRepo);
    if (possible.length === 0) return [];
    const { query, variables } = buildProjectsQuery(possible);
    const { data, errors = [] } = await this.post(query, variables);
    const hidden = errors.every(
      ({ type = '', path = [] }) => ['NOT_FOUND', 'FORBIDDEN'].includes(type) && path.length === 1,
    );
    if (!hidden) throw new UpstreamError('GitHub returned an incomplete answer');
    return toProjects(data ?? {}, possible);
  }

  async readGist(id: string): Promise<Gist | null> {
    if (!/^[0-9a-f]{20,40}$/.test(id)) return null;
    const response = await this.send(`/gists/${id}`, { method: 'GET' });
    if (response.status === 404) return null;
    if (response.status !== 200) throw new UpstreamError(`GitHub answered ${response.status}`);
    const gist = await this.parse(GistSchema, response);
    const [newest] = gist.history;
    if (!gist.owner || !newest) return null;
    return {
      owner: gist.owner.login,
      owner_id: gist.owner.id,
      version: newest.version,
      text: textOfGist(gist).slice(0, 20_000),
    };
  }
}

/** A pull request keeps its label after a check, so old ones would hide new ones. A new label counts as an update. */
function buildPullListQuery(repo: RepoRef, labels: string[]): Query {
  const lists = numbered(
    'l',
    'String!',
    labels.slice(0, 5),
    (label) =>
      `pullRequests(first: 20, states: OPEN, labels: [${label}], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number updatedAt } }`,
  );
  return {
    query: `query List(${[...OF_PROJECT, ...lists.declared].join(', ')}) { repository(owner: $owner, name: $name, followRenames: false) { ${lists.fields.join(' ')} } }`,
    variables: { owner: repo.owner, name: repo.name, ...lists.variables },
  };
}
