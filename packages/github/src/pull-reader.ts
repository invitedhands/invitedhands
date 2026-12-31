import {
  CommitSchema,
  gitBlobId,
  type IssueSnapshot,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type RepoRef,
  type RepoSnapshot,
  repoKey,
  utf8,
} from '@invitedhands/protocol';
import { z } from 'zod';
import {
  DiscussionNode,
  discussionFields,
  entry,
  isPossibleRepo,
  numbered,
  OF_PROJECT,
  pullState,
  type Query,
  RepositoryNode,
  repositoryFields,
  TEXT_FILE,
  toDiscussion,
  toRepository,
} from './parts.ts';
import { UpstreamError } from './reader.ts';

/**
 * Reads a pull request that already exists. Its author may be hostile and may push at any moment, so the two commits
 * are read once and everything else is looked up by commit or blob id. The list of files that belongs to a pull
 * request number is never used: it describes whatever was pushed last.
 */

export interface PullRef {
  owner: string;
  name: string;
  number: number;
}

export interface PullWanted {
  /** File contents. Ask for the facts first, because they may already show that the contents are not needed. */
  contents: boolean;
  /**
   * Only what can end a check that has begun: the state, the commits, the target branch and the labels. The description
   * and `files` stay empty and `complete` is false, so it costs less and does not depend on what the author writes.
   */
  brief?: boolean;
  /**
   * An earlier reading of the same pull request. Only its contents are then downloaded, by blob id, so the result
   * describes the commit of that reading, whatever was pushed since.
   */
  earlier?: PullReading;
}

/** One side of a changed file, from the Git tree of that commit. */
export interface PullFileSideFacts {
  /** Six octal digits, for example `100644`. */
  mode: string;
  id: string;
  /** Null for a submodule. */
  size: number | null;
  /** The exact bytes, checked against `id`. Null when they were not asked for or are not worth downloading. */
  content: Uint8Array | null;
}

export interface PullFileFacts {
  path: string;
  before: PullFileSideFacts | null;
  after: PullFileSideFacts | null;
}

/** Has the shape of `PullRequestReading` in `packages/interop`, plus `snapshot` and all facts about the repository. */
export interface PullReading {
  repo: RepoSnapshot;
  number: number;
  state: 'open' | 'closed' | 'merged';
  /**
   * Null when the account was deleted. `id` is the account number, which stays the same when the login changes; a
   * person's account always has one. `is_bot` is true for everything that is not a person's account.
   */
  author: { login: string; id: number | null; is_bot: boolean } | null;
  head_commit: string;
  /** Name of the branch that the change is meant for. */
  base_ref: string;
  merge_base: string;
  changed_files: number;
  files: PullFileFacts[];
  complete: boolean;
  /**
   * Text, labels and edits as the approval rules expect them, read together with `head_commit`. A push is not an
   * edit, so nothing in here tells whether a label was applied before or after the last push.
   */
  snapshot: IssueSnapshot;
  /** How many requests this call took. */
  requests?: number;
}

/** What one call costs at most. `facts` includes everything up to 20 files; more files cost less. */
export const PULL_READ_REQUESTS = {
  facts: 3,
  brief: 2,
  contents: 1,
  /** On top of `contents`, one for each file that GitHub does not deliver byte by byte as text. */
  single_files: 5,
} as const;

/** All contents of one pull request together. JSON makes them larger, and an answer over 4 MiB is refused. */
export const PULL_CONTENT_BYTES = 2 * 1024 * 1024;

/** GitHub cuts the list of a comparison here and does not say so. */
const LIST_LIMIT = 300;
const REGULAR = new Set(['100644', '100755']);

/** The one way to GitHub. Outages and refusals are already `UpstreamError`s. */
interface PullTransport {
  /** The repository in the answer, or null when GitHub says that it does not exist. */
  graphql(
    query: string,
    variables: Record<string, unknown>,
    optional?: readonly string[],
  ): Promise<{ repository: unknown; missing: ReadonlySet<string> }>;
  get(path: string, accept?: string): Promise<Response>;
  json<T>(schema: z.ZodType<T>, response: Response): Promise<T>;
}

const REPOSITORY = 'repository(owner: $owner, name: $name, followRenames: false)';

export function buildPullQuery(ref: PullRef, brief = false): Query {
  return {
    query: `query Pull($owner: String!, $name: String!, $policy: String!, $number: Int!) {
    ${REPOSITORY} {
      ${repositoryFields()}
      pullRequest(number: $number) {
        state isDraft headRefOid baseRefName baseRefOid baseRef { target { oid } }
        author { ... on User { databaseId } ... on Bot { databaseId } }
        ${discussionFields(!brief)}
      }
    }
  }
  ${TEXT_FILE}`,
    variables: { owner: ref.owner, name: ref.name, policy: POLICY_PATH, number: ref.number },
  };
}

/** Both sides of every path. Paths travel as variables, because their authors chose them. */
function buildSidesQuery(
  repo: RepoRef,
  commits: { before: string; after: string },
  paths: readonly string[],
): Query {
  const fields = paths.map((_, index) => `f${index}: file(path: $p${index}) { ...Side }`).join(' ');
  return {
    query: `query Sides($owner: String!, $name: String!, $before: GitObjectID!, $after: GitObjectID!${paths
      .map((_, index) => `, $p${index}: String!`)
      .join('')}) {
    ${REPOSITORY} {
      before: object(oid: $before) { __typename oid ... on Commit { ${fields} } }
      after: object(oid: $after) { __typename oid ... on Commit { ${fields} } }
    }
  }
  fragment Side on TreeEntry { oid type mode object { __typename ... on Blob { byteSize } } }`,
    variables: {
      owner: repo.owner,
      name: repo.name,
      ...commits,
      ...Object.fromEntries(paths.map((path, index) => [`p${index}`, path])),
    },
  };
}

function buildContentsQuery(repo: RepoRef, ids: readonly string[]): Query {
  const files = numbered(
    'b',
    'GitObjectID!',
    ids,
    (id) => `object(oid: ${id}) { __typename oid ... on Blob { text } }`,
  );
  return {
    query: `query Contents(${[...OF_PROJECT, ...files.declared].join(', ')}) {
    ${REPOSITORY} {
      ${files.fields.join('\n      ')}
    }
  }`,
    variables: { owner: repo.owner, name: repo.name, ...files.variables },
  };
}

const FactsNode = RepositoryNode.extend({
  pullRequest: DiscussionNode.extend({
    state: pullState,
    isDraft: z.boolean(),
    headRefOid: CommitSchema,
    baseRefName: z.string(),
    baseRefOid: CommitSchema,
    author: z.object({ __typename: z.string(), login: z.string(), databaseId: z.int().nullish() }).nullable(),
    baseRef: z.object({ target: z.object({ oid: CommitSchema }).nullable() }).nullable(),
  }).nullable(),
});

/** Neither of the two was asked for. */
const BriefNode = FactsNode.extend({
  pullRequest: FactsNode.shape.pullRequest
    .unwrap()
    .extend({ body: z.string().default(''), bodyHTML: z.string().default('') })
    .nullable(),
});

const Listed = z.object({
  filename: z.string().min(1),
  status: z.enum(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']),
  previous_filename: z.string().min(1).optional(),
  sha: z.string().nullable(),
});
type Listed = z.infer<typeof Listed>;
const Comparison = z.object({
  base_commit: z.object({ sha: CommitSchema }),
  merge_base_commit: z.object({ sha: CommitSchema }),
  files: z.array(Listed),
});

const SideNode = entry
  .extend({ oid: CommitSchema, object: z.object({ byteSize: z.int().min(0).optional() }).nullable() })
  .nullable();
const BlobNode = z.object({ __typename: z.literal('Blob'), oid: CommitSchema, text: z.string().nullable() });

function shaped<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError('GitHub answered in an unexpected shape');
  }
}

export async function readPull(
  transport: PullTransport,
  ref: PullRef,
  wanted: PullWanted = { contents: false },
): Promise<PullReading | null> {
  const { earlier } = wanted;
  if (earlier && (repoKey(earlier.repo) !== repoKey(ref) || earlier.number !== ref.number))
    throw new TypeError('the earlier reading is about another pull request');
  let requests = 0;
  const counted: PullTransport = {
    ...transport,
    graphql: (query, variables, optional) => {
      requests++;
      return transport.graphql(query, variables, optional);
    },
    get: (path, accept) => {
      requests++;
      return transport.get(path, accept);
    },
  };
  try {
    const facts = earlier ?? (await readFacts(counted, ref, wanted.brief === true));
    const reading = facts !== null && wanted.contents ? await withContents(counted, facts) : facts;
    return reading && { ...reading, requests };
  } catch (error) {
    if (error instanceof UpstreamError) error.requests = requests;
    throw error;
  }
}

async function readFacts(
  transport: PullTransport,
  ref: PullRef,
  brief: boolean,
): Promise<PullReading | null> {
  // GitHub has no such repository or number, so there is nothing to ask.
  if (!isPossibleRepo(ref)) return null;
  if (!Number.isInteger(ref.number) || ref.number < 1 || ref.number > 2 ** 31 - 1) return null;

  const { query, variables } = buildPullQuery(ref, brief);
  const { repository, missing } = await transport.graphql(query, variables, [
    'pullRequest',
    'defaultBranchRef.target.policy',
  ]);
  if (repository === null || missing.has('NOT_FOUND repository.pullRequest')) return null;
  const node = shaped(() => (brief ? BriefNode : FactsNode).parse(repository));
  const pull = node.pullRequest;
  if (!pull) throw new UpstreamError('GitHub returned an incomplete answer');
  const repo = shaped(() => toRepository(node));
  // Only a finished pull request can outlive its target branch. The stored commit is then the last one known.
  const base = pull.baseRef?.target?.oid ?? (pull.state === 'open' ? null : pull.baseRefOid);
  if (base === null) throw new UpstreamError('GitHub did not name the newest commit of the target branch');

  const comparison = await compare(transport, repo, base, pull.headRefOid);
  const complete = !brief && comparison.files.length < LIST_LIMIT;
  const listed = !brief && comparison.files.length <= PLATFORM_LIMITS.maxFiles ? comparison.files : [];
  const commits = { before: comparison.merge_base_commit.sha, after: pull.headRefOid };
  const files = listed.length > 0 ? await readSides(transport, repo, commits, listed) : [];
  const discussion = toDiscussion(pull);
  // Nobody read the description, which is something else than an empty one.
  if (brief) delete discussion.shown;
  return {
    repo,
    number: pull.number,
    state: pull.state,
    author: pull.author && toAuthor(pull.author),
    head_commit: pull.headRefOid,
    base_ref: pull.baseRefName,
    merge_base: commits.before,
    changed_files: comparison.files.length,
    files,
    // A path with neither side is one that GitHub could not spell or find, so its change would go unseen.
    complete: complete && files.every((file) => file.before !== null || file.after !== null),
    snapshot: {
      ...discussion,
      state: pull.state === 'open' ? 'open' : 'closed',
      is_draft: pull.isDraft,
      // This question is about issues: who else is working on it.
      competing_pull_requests: [],
    },
  };
}

function toAuthor(author: {
  __typename: string;
  login: string;
  databaseId?: number | null | undefined;
}): NonNullable<PullReading['author']> {
  const id = author.databaseId ?? null;
  const person = author.__typename === 'User';
  // Without it, a renamed account could not be recognised, and nobody would notice.
  if (person && id === null) throw new UpstreamError('GitHub did not give the account number of the author');
  return { login: author.login, id, is_bot: !person };
}

async function compare(
  transport: PullTransport,
  repo: RepoRef,
  base: string,
  head: string,
): Promise<z.infer<typeof Comparison>> {
  // The first page holds all files. One commit per page keeps the rest of the answer small.
  const response = await transport.get(
    `/repos/${repo.owner}/${repo.name}/compare/${base}...${head}?per_page=1&page=1`,
  );
  if (response.status !== 200)
    throw new UpstreamError(`GitHub could not compare the two commits (${response.status})`);
  const comparison = await transport.json(Comparison, response);
  if (comparison.base_commit.sha !== base) throw new UpstreamError('GitHub compared another commit');
  return comparison;
}

/** The trees decide what a file was and is. The list only says where to look. */
async function readSides(
  transport: PullTransport,
  repo: RepoRef,
  commits: { before: string; after: string },
  listed: readonly Listed[],
): Promise<PullFileFacts[]> {
  const paths = [
    ...new Set(
      listed.flatMap(({ filename, status, previous_filename }) => {
        if (status !== 'renamed') return [filename];
        if (previous_filename === undefined)
          throw new UpstreamError('GitHub returned a renamed file without its old name');
        return [previous_filename, filename];
      }),
    ),
  ];
  const { query, variables } = buildSidesQuery(repo, commits, paths);
  const optional = paths.flatMap((_, index) => [`before.f${index}`, `after.f${index}`]);
  const { repository } = await transport.graphql(query, variables, optional);
  const files = shaped(() => {
    const trees = z
      .object({ before: treeOf(commits.before), after: treeOf(commits.after) })
      .parse(repository);
    return paths.map((path, index): PullFileFacts => {
      const at = (tree: Record<string, unknown>): PullFileSideFacts | null =>
        toSide(SideNode.parse(tree[`f${index}`]));
      return { path, before: at(trees.before), after: at(trees.after) };
    });
  });
  for (const item of listed) requireSameVersion(item, files.find((file) => file.path === item.filename)!);
  return files;
}

const treeOf = (commit: string) => z.looseObject({ __typename: z.literal('Commit'), oid: z.literal(commit) });

function toSide(node: z.infer<typeof SideNode>): PullFileSideFacts | null {
  // A folder where a file was or will be: at this commit there is no such file.
  if (node === null || node.type === 'tree') return null;
  const size = node.type === 'commit' ? null : node.object?.byteSize;
  if (size === undefined || (node.type !== 'commit' && node.type !== 'blob'))
    throw new UpstreamError('GitHub returned an incomplete answer');
  return { mode: node.mode.toString(8).padStart(6, '0'), id: node.oid, size, content: null };
}

/** List and trees come from different requests. For fixed commits they agree, or one of them is wrong. */
function requireSameVersion(listed: Listed, file: PullFileFacts): void {
  const side = listed.status === 'removed' ? file.before : file.after;
  const nothing = file.before === null && file.after === null;
  if (nothing || side?.size === null || listed.sha === null) return;
  if (side?.id !== listed.sha) throw new UpstreamError('GitHub gave two answers that contradict each other');
}

/**
 * Blobs worth reading, with their sizes: ordinary files within the size limit, when the reading is complete and all of
 * them together are not too large. Everything else is refused without its content.
 */
export function blobsOf(reading: PullReading): Map<string, number> {
  const sizes = new Map<string, number>();
  if (!reading.complete || reading.files.length > PLATFORM_LIMITS.maxFiles) return sizes;
  for (const side of reading.files.flatMap(({ before, after }) => [before, after])) {
    if (side?.size == null || !REGULAR.has(side.mode) || side.size > PLATFORM_LIMITS.fileBytes) continue;
    sizes.set(side.id, side.size);
  }
  const total = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  return total > PULL_CONTENT_BYTES ? new Map() : sizes;
}

/** A file whose content is not among these keeps none, which already means that it cannot be checked. */
export function filled(reading: PullReading, contents: ReadonlyMap<string, Uint8Array>): PullReading {
  const fill = (side: PullFileSideFacts | null): PullFileSideFacts | null =>
    side && REGULAR.has(side.mode) ? { ...side, content: contents.get(side.id) ?? null } : side;
  const files = reading.files.map(({ path, before, after }) => ({
    path,
    before: fill(before),
    after: fill(after),
  }));
  return { ...reading, files };
}

async function withContents(transport: PullTransport, reading: PullReading): Promise<PullReading> {
  const sizes = blobsOf(reading);
  if (sizes.size === 0) return reading;

  const ids = [...sizes.keys()];
  const { query, variables } = buildContentsQuery(reading.repo, ids);
  const { repository } = await transport.graphql(query, variables);
  const texts = shaped(() => {
    const answer = z.record(z.string(), z.unknown()).parse(repository);
    return ids.map((_, index) => BlobNode.parse(answer[`b${index}`]));
  });
  const contents = new Map<string, Uint8Array>();
  const others: string[] = [];
  for (const [index, id] of ids.entries()) {
    const { oid, text } = texts[index]!;
    if (oid !== id) throw new UpstreamError('GitHub returned another file');
    // GitHub guesses encodings and shortens long texts. The id shows whether these are the original bytes.
    const bytes = text === null ? null : utf8.encode(text);
    const exact = bytes !== null && bytes.length === sizes.get(id) && (await gitBlobId(bytes)) === id;
    if (exact) contents.set(id, bytes);
    else others.push(id);
  }
  // Files beyond this number stay without content.
  await Promise.all(
    others.slice(0, PULL_READ_REQUESTS.single_files).map(async (id) => {
      contents.set(id, await readBlob(transport, reading.repo, id, sizes.get(id)!));
    }),
  );
  return filled(reading, contents);
}

/** The exact bytes of one blob. */
async function readBlob(
  transport: PullTransport,
  repo: RepoRef,
  id: string,
  size: number,
): Promise<Uint8Array> {
  const response = await transport.get(
    `/repos/${repo.owner}/${repo.name}/git/blobs/${id}`,
    'application/vnd.github.raw+json',
  );
  if (response.status !== 200) throw new UpstreamError(`GitHub did not return a file (${response.status})`);
  const bytes = await readExactly(response, size).catch(() => null);
  if (bytes === null || (await gitBlobId(bytes)) !== id)
    throw new UpstreamError('GitHub did not return the exact content of a file');
  return bytes;
}

/** Null when the body has another length. Stops reading as soon as it is too long. */
async function readExactly(response: Response, size: number): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(size);
  const reader = response.body?.getReader();
  let at = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, at);
    at += value.length;
  }
  return at === size ? bytes : null;
}
