import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommitSchema, PRODUCT } from '@invitedhands/protocol/basics';
import { findProgram, neutralFolder } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { asText, TREE_LIMITS, WorkspaceError } from './files.ts';
import { checkSource, localGitEnvironment } from './git.ts';
import { type GitEntry, type Listing, planTree } from './listing.ts';
import { type GitObjects, readPack } from './pack.ts';
import { MemoryTree } from './tree.ts';

/**
 * Gets one public commit from GitHub without the Git program and without writing anything on the disk. It speaks the
 * protocol of Git, because the archives that GitHub offers can leave out files: the project decides that in its
 * `.gitattributes`, and then nobody would see what is missing.
 *
 * https://git-scm.com/docs/protocol-v2
 */

export interface InMemory extends Listing {
  commit: string;
  tree: MemoryTree;
  /** The text of each file in `LoadOptions.published`, or null when there is none or it is no text. */
  published: Map<string, string | null>;
  /** The newest commit of the main branch, only when it was asked for. */
  newest: { commit: string; tree: MemoryTree } | null;
}

const MB = 1024 * 1024;
const inMB = (bytes: number): string => `${Math.floor(bytes / MB)} MB`;
const LIMITS = { ...TREE_LIMITS, download_bytes: 150 * MB, wall_clock_ms: 5 * 60_000 };
/** GitHub says something every few seconds, also while it is still putting the answer together. */
const SILENCE_MS = 60_000;
/** One commit of the largest project and its newest one, which can have nothing in common. */
const PARTS = 200_000;
const UNPACKED_BYTES = 600 * MB;

export interface LoadOptions {
  /** `https://github.com/<owner>/<name>`, as built by `githubUrl`. */
  url: string;
  commit: string;
  limits?: Partial<typeof LIMITS>;
  signal?: AbortSignal | undefined;
  /** Only the content of these files is kept. The others are listed all the same. */
  only?: (path: string) => boolean;
  /** Also reads these files as the project publishes them now, whatever `commit` is. */
  published?: readonly string[];
  /** The whole newest commit of the main branch as well. */
  with_newest?: boolean;
  /** `url` may be a `file://` address, as in the practice world. Work done from one is always reported as simulated. */
  allow_this_computer?: boolean;
}

type Place = Pick<LoadOptions, 'url' | 'signal' | 'allow_this_computer'>;

/** The name of the project's main branch and its newest commit. No login, and no limit of questions an hour. */
export async function mainBranch({ url, signal, allow_this_computer }: Place): Promise<{
  branch: string;
  commit: string;
}> {
  const local = checkSource(url, allow_this_computer === true) === 'file';
  const time = AbortSignal.timeout(SILENCE_MS);
  const { lines } = await (local ? askLocal : askGitHub)(
    url,
    [...ABOUT_HEAD.slice(0, -1), 'symrefs', ...ABOUT_HEAD.slice(-1)],
    {
      signal: signal ? AbortSignal.any([signal, time]) : time,
      download_bytes: MB,
      wall_clock_ms: SILENCE_MS,
    },
  );
  const found = lines
    .map((line) => /^([0-9a-f]{40}) HEAD symref-target:refs\/heads\/(.+)$/.exec(line))
    .find(Boolean);
  if (!found) throw new WorkspaceError('the repository has no main branch');
  return { commit: found[1]!, branch: found[2]! };
}

export async function loadProject(options: LoadOptions): Promise<InMemory> {
  const local = checkSource(options.url, options.allow_this_computer === true) === 'file';
  const commit = CommitSchema.parse(options.commit);
  const limits = { ...LIMITS, ...options.limits };
  const time = AbortSignal.timeout(limits.wall_clock_ms);
  const signal = options.signal ? AbortSignal.any([options.signal, time]) : time;
  const send = local ? askLocal : askGitHub;
  const ask = (lines: string[]): Promise<Answer> => send(options.url, lines, { signal, ...limits });
  try {
    const newest = options.published || options.with_newest ? await newestCommit(ask) : null;
    const answer = await ask([
      'command=fetch',
      SHA1,
      '',
      ...['no-progress', 'ofs-delta', 'deepen 1', `filter blob:limit=${limits.file_bytes + 1}`],
      ...new Set([commit, newest ?? commit].map((id) => `want ${id}`)),
      'done',
    ]);
    const objects = await readPack(
      answer.pack,
      // What Git writes for a part is never much longer than the part, so a large file does not get stuck here.
      { objects: PARTS, object_bytes: 2 * limits.file_bytes + MB, unpacked_bytes: UNPACKED_BYTES },
      signal,
    );
    const plannedAt = (id: string) =>
      planTree(entriesOf(objects, treeOfCommit(objects, id), limits.files), limits);
    const treeOf = ({ files }: ReturnType<typeof plannedAt>): MemoryTree =>
      new MemoryTree(
        [...files]
          .filter(([path]) => options.only?.(path) ?? true)
          .map(([path, { oid, executable }]) => [path, { bytes: objects.get(oid)!.data, executable }]),
      );
    const plan = plannedAt(commit);
    const tree = treeOf(plan);
    const published = new Map(
      (options.published ?? []).map((path) => [path, newest && textAt(objects, newest, path)]),
    );
    const latest = options.with_newest && newest ? { commit: newest, tree: treeOf(plannedAt(newest)) } : null;
    return { commit, tree, ...plan, published, newest: latest };
  } catch (error) {
    if (options.signal?.aborted) throw new WorkspaceError('the download was cancelled');
    if (time.aborted) throw new WorkspaceError('the download took too long');
    throw error;
  }
}

// ---------------------------------------------------------------- what a commit holds

function treeOfCommit(objects: GitObjects, commit: string): string {
  const { kind, data } = objects.get(commit) ?? {};
  const [, tree] = /^tree ([0-9a-f]{40})\n/.exec(data?.toString('latin1', 0, 46) ?? '') ?? [];
  if (kind !== 'commit' || !tree)
    throw new WorkspaceError(`could not download commit ${commit.slice(0, 12)}: there is no such commit`);
  return tree;
}

interface Line {
  mode: string;
  name: Buffer;
  oid: string;
}

/** The lines of one folder, in the order of Git. */
function linesOf(objects: GitObjects, tree: string): Line[] {
  const { kind, data } = objects.get(tree) ?? {};
  if (kind !== 'tree' || !data) throw new WorkspaceError('the download is not complete: a folder is missing');
  const lines: Line[] = [];
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at);
    const zero = data.indexOf(0, space);
    if (space < at || zero < space || zero + 21 > data.length)
      throw new WorkspaceError('the download cannot be read: a folder is damaged');
    const mode = data.toString('latin1', at, space);
    lines.push({
      mode,
      name: data.subarray(space + 1, zero),
      oid: data.toString('hex', zero + 1, zero + 21),
    });
    at = zero + 21;
  }
  return lines;
}

const isFolder = ({ mode }: Line): boolean => mode === '40000' || mode === '040000';
const MOST_LEVELS = 200;

/**
 * Every file with its whole path. A few folders that name each other again and again could stand for more files than
 * there are atoms, so folders count as well.
 */
function* entriesOf(objects: GitObjects, root: string, mostFiles: number): Generator<GitEntry> {
  let folders = 0;
  function* inside(tree: string, prefix: Buffer, level: number): Generator<GitEntry> {
    if (level > MOST_LEVELS || ++folders > mostFiles * 4)
      throw new WorkspaceError('the repository has too many folders, or too many inside of each other');
    for (const line of linesOf(objects, tree)) {
      const path = Buffer.concat([prefix, line.name]);
      if (isFolder(line)) yield* inside(line.oid, Buffer.concat([path, Buffer.from('/')]), level + 1);
      else {
        const { mode, oid } = line;
        const there = objects.get(oid);
        // GitHub was asked to leave out only those that are too large.
        const is_blob = there === undefined || there.kind === 'blob';
        yield { mode, is_blob, oid, size: there?.data.length ?? null, path };
      }
    }
  }
  yield* inside(root, Buffer.alloc(0), 0);
}

/** The text of one file, or null when there is none at this path or it is no text. */
function textAt(objects: GitObjects, commit: string, path: string): string | null {
  let oid = treeOfCommit(objects, commit);
  const names = path.split('/');
  for (const [index, name] of names.entries()) {
    const line = linesOf(objects, oid).find((one) => one.name.equals(Buffer.from(name)));
    if (!line || isFolder(line) === (index === names.length - 1)) return null;
    ({ oid } = line);
  }
  const file = objects.get(oid);
  return file?.kind === 'blob' ? asText(file.data) : null;
}

// ---------------------------------------------------------------- the protocol

const SHA1 = 'object-format=sha1';
const ABOUT_HEAD = ['command=ls-refs', SHA1, '', 'ref-prefix HEAD'];

interface Answer {
  lines: string[];
  pack: Buffer;
}
type Ask = (lines: string[]) => Promise<Answer>;
type Send = (
  url: string,
  lines: string[],
  options: { signal: AbortSignal; download_bytes: number; wall_clock_ms: number },
) => Promise<Answer>;

async function newestCommit(ask: Ask): Promise<string> {
  const { lines } = await ask(ABOUT_HEAD);
  const [, commit] = lines.map((line) => /^([0-9a-f]{40}) HEAD$/.exec(line)).find(Boolean) ?? [];
  if (!commit) throw new WorkspaceError('the repository has no main branch');
  return commit;
}

/** Each line begins with its own length. An empty one stands for the border between two parts. */
const request = (lines: string[]): string =>
  `${lines.map((line) => (line === '' ? '0001' : `${(line.length + 5).toString(16).padStart(4, '0')}${line}\n`)).join('')}0000`;

/** Takes an answer apart while it arrives, so that it is in memory only once. */
class AnswerReader {
  readonly #lines: string[] = [];
  readonly #pack: Buffer[] = [];
  readonly #most: number;
  #rest: Buffer = Buffer.alloc(0);
  #size = 0;

  constructor(most: number) {
    this.#most = most;
  }

  push(chunk: Uint8Array): void {
    this.#size += chunk.length;
    if (this.#size > this.#most)
      throw new WorkspaceError(
        `it has more than ${inMB(this.#most)} to download, which is too much for this program`,
      );
    const bytes = this.#rest.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#rest, chunk]);
    let at = 0;
    while (at + 4 <= bytes.length) {
      const length = lengthAt(bytes, at);
      if (at + length > bytes.length) break;
      if (length > 4) this.#take(bytes.subarray(at + 4, at + length));
      at += Math.max(4, length);
    }
    this.#rest = bytes.subarray(at);
  }

  #take(line: Buffer): void {
    if (this.#lines.at(-1) !== 'packfile') {
      const text = line.toString('utf8').trimEnd();
      const [, missing] = /^ERR upload-pack: not our ref ([0-9a-f]{40})$/.exec(text) ?? [];
      if (missing) throw new MissingCommit(missing);
      if (text.startsWith('ERR ')) throw refused(text.slice(4));
      this.#lines.push(text);
    } else if (line[0] === 1) this.#pack.push(line.subarray(1));
    // 2 is for progress, which nobody asked for.
    else if (line[0] === 3) throw refused(line.toString('utf8', 1));
  }

  end(): Answer {
    if (this.#rest.length > 0) throw new WorkspaceError('the download ended too early');
    return { lines: this.#lines, pack: Buffer.concat(this.#pack) };
  }
}

function lengthAt(bytes: Buffer, at: number): number {
  const text = bytes.toString('latin1', at, at + 4);
  if (!/^[0-9a-f]{4}$/i.test(text))
    throw new WorkspaceError('the download cannot be read: a length is missing');
  return Number.parseInt(text, 16);
}

/** The server said in the words of the protocol that it does not have a commit that was asked for. */
export class MissingCommit extends WorkspaceError {
  readonly commit: string;
  constructor(commit: string) {
    super(`could not download the commit: upload-pack: not our ref ${commit}`);
    this.commit = commit;
  }
}

const refused = (why: string): WorkspaceError =>
  new WorkspaceError(`could not download the commit: ${oneSentence(why)}`);
const oneSentence = (text: string): string =>
  text
    .replace(/[^\x20-\x7e]+/g, ' ')
    .trim()
    .slice(0, 200);

const askGitHub: Send = async (url, lines, { signal, download_bytes }) => {
  const silence = new AbortController();
  const timer = setTimeout(() => silence.abort(), SILENCE_MS);
  try {
    const response = await fetch(`${url}.git/git-upload-pack`, {
      method: 'POST',
      // A project that has moved is another one until the board says so.
      redirect: 'manual',
      headers: {
        'git-protocol': 'version=2',
        'content-type': 'application/x-git-upload-pack-request',
        accept: 'application/x-git-upload-pack-result',
        'user-agent': PRODUCT.slug,
      },
      body: request(lines),
      signal: AbortSignal.any([signal, silence.signal]),
    });
    if (response.status !== 200 || !response.body) throw new WorkspaceError(whyNot(response.status));
    const answer = new AnswerReader(download_bytes);
    for await (const chunk of response.body) {
      timer.refresh();
      answer.push(chunk);
    }
    return answer.end();
  } catch (error) {
    if (silence.signal.aborted) throw new WorkspaceError('GitHub stopped answering');
    if (error instanceof WorkspaceError || signal.aborted) throw error;
    throw new WorkspaceError('GitHub could not be reached');
  } finally {
    clearTimeout(timer);
  }
};

function whyNot(status: number): string {
  // GitHub asks for a login where there is nothing that everybody may see.
  if (status === 401 || status === 404) return 'GitHub shows no public project at this address';
  if (status >= 300 && status < 400) return 'the project has moved to another address';
  return status === 429 || status === 403
    ? 'GitHub is limiting requests from this address; try again later'
    : `GitHub answered ${status}`;
}

/** The same protocol with a repository on this computer. The Git program answers instead of GitHub. */
const askLocal: Send = async (url, lines, { signal, download_bytes, wall_clock_ms }) => {
  const file = findProgram('git');
  if (!file) throw new WorkspaceError('git is not installed');
  const cwd = neutralFolder();
  const answer = new AnswerReader(download_bytes);
  // Only the text of what goes wrong while reading comes back from there.
  let missing: MissingCommit | undefined;
  const { reason, code, stderr, error } = await runManaged({
    file,
    args: ['-c', 'uploadpack.allowFilter=true', 'upload-pack', '--stateless-rpc', fileURLToPath(url)],
    cwd,
    env: { ...localGitEnvironment(join(cwd, 'nonexistent')), GIT_PROTOCOL: 'version=2' },
    stdin: request(lines),
    timeout_ms: wall_clock_ms,
    max_stdout: 0,
    signal,
    consume: async (stdout) => {
      try {
        for await (const chunk of stdout as AsyncIterable<Buffer>) answer.push(chunk);
      } catch (thrown) {
        if (thrown instanceof MissingCommit) missing = thrown;
        throw thrown;
      }
    },
  });
  if (missing) throw missing;
  if (error) throw new WorkspaceError(error);
  if (reason !== 'exited' || code !== 0) throw refused(stderr || reason);
  return answer.end();
};
