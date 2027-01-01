import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommitSchema, PRODUCT } from '@invitedhands/protocol/basics';
import { findProgram, neutralFolder } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { asText, TREE_LIMITS, WorkspaceError } from './files.ts';
import { checkSource, localGitEnvironment } from './git.ts';
import { type GitEntry, type Listing, planTree } from './listing.ts';
import { type GitObject, type GitObjects, readPack } from './pack.ts';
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
/** How many files one request asks for by name. */
const AT_ONCE = 4000;

/** Pictures, models, sound, fonts, archives and built programs, known by how the name ends. */
const BINARY_ENDINGS: ReadonlySet<string> = new Set(
  [
    'glb fbx blend 3ds',
    'wav mp3 ogg flac aac m4a',
    'png jpg jpeg gif webp bmp tga ico psd xcf tif tiff dds ktx ktx2 exr hdr',
    'mp4 webm mov avi mkv',
    'ttf otf woff woff2 eot',
    'zip tar gz bz2 xz 7z rar pdf',
    'exe dll so dylib wasm bin res scn rec pak pck',
  ].flatMap((line) => line.split(' ')),
);

export const isBinaryAsset = (path: string): boolean => {
  const [, ending] = /\.([^./]+)$/.exec(path) ?? [];
  return ending !== undefined && BINARY_ENDINGS.has(ending.toLowerCase());
};

export interface LoadOptions {
  /** `https://github.com/<owner>/<name>`, as built by `githubUrl`. */
  url: string;
  commit: string;
  limits?: Partial<typeof LIMITS>;
  signal?: AbortSignal | undefined;
  /**
   * Never downloads binary assets, so that a project full of them fits. They are named in `skipped` instead. Not for a
   * project whose code is going to run.
   */
  skip_binary?: boolean;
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
    const commits = [...new Set([commit, newest ?? commit])];
    const always = new Set(options.published);
    const objects = await (options.skip_binary ? withoutAssets : allAtOnce)(
      (request) => send(options.url, request.lines, { signal, ...limits, received: request.received }),
      { commits, limits, signal, published: always },
    );
    const omit = options.skip_binary ? (path: Buffer): boolean => isAsset(path, always) : undefined;
    const plannedAt = (id: string) =>
      planTree(entriesOf(objects, treeOfCommit(objects, id), limits.files, omit), limits);
    const treeOf = ({ files }: ReturnType<typeof plannedAt>): MemoryTree =>
      new MemoryTree(
        [...files]
          .filter(([path]) => options.only?.(path) ?? true)
          .map(([path, { oid, executable }]) => [path, { bytes: objects.get(oid)!.data, executable }]),
      );
    const plan = plannedAt(commit);
    const tree = treeOf(plan);
    const published = new Map(
      (options.published ?? []).map((path) => [
        path,
        newest && textAt(objects, newest, path, limits.file_bytes),
      ]),
    );
    const latest = options.with_newest && newest ? { commit: newest, tree: treeOf(plannedAt(newest)) } : null;
    return { commit, tree, ...plan, published, newest: latest };
  } catch (error) {
    if (options.signal?.aborted) throw new WorkspaceError('the download was cancelled');
    if (time.aborted) throw new WorkspaceError('the download took too long');
    throw error;
  }
}

// ---------------------------------------------------------------- what is downloaded

interface Wanted {
  commits: string[];
  limits: typeof LIMITS;
  signal: AbortSignal;
  /** These are downloaded whatever their names are. */
  published: ReadonlySet<string>;
}
type Request = (request: { lines: string[]; received: number }) => Promise<Answer>;

const SHA1 = 'object-format=sha1';
const FETCH = ['command=fetch', SHA1, '', 'no-progress', 'ofs-delta'];
const without = (bytes: number): string => `filter blob:limit=${bytes + 1}`;
const wants = (ids: readonly string[]): string[] => [...ids.map((id) => `want ${id}`), 'done'];
/** What Git writes for a part is never much longer than the part, so a large file does not get stuck here. */
const mostForOne = ({ file_bytes }: typeof LIMITS): number => 2 * file_bytes + MB;

/** The commits with everything in them that is not too large, in one answer. */
async function allAtOnce(send: Request, { commits, limits, signal }: Wanted): Promise<GitObjects> {
  const lines = [...FETCH, 'deepen 1', without(limits.file_bytes), ...wants(commits)];
  const { pack } = await send({ lines, received: 0 });
  const most = { objects: PARTS, object_bytes: mostForOne(limits), unpacked_bytes: UNPACKED_BYTES };
  return readPack(pack, most, signal);
}

/** First the commits and their folders, then by name the files that are needed. All answers share the same limits. */
async function withoutAssets(send: Request, wanted: Wanted): Promise<GitObjects> {
  const { commits, limits, signal, published } = wanted;
  const objects = new Map<string, GitObject>();
  const tally = { bytes: 0 };
  let received = 0;
  const add = async (lines: string[], object_bytes: number): Promise<void> => {
    const answer = await send({ lines, received });
    received += answer.bytes;
    const most = { objects: PARTS - objects.size, object_bytes, unpacked_bytes: UNPACKED_BYTES, tally };
    for (const [id, object] of await readPack(answer.pack, most, signal)) objects.set(id, object);
  };
  await add([...FETCH, 'deepen 1', 'filter blob:none', ...wants(commits)], mostForOne(limits));

  const needed = new Set<string>();
  for (const commit of commits) {
    let count = 0;
    for (const { mode, oid, path } of entriesOf(objects, treeOfCommit(objects, commit), limits.files)) {
      if (++count > limits.files)
        throw new WorkspaceError(`the repository has more than ${limits.files} files`);
      if (PLAIN.has(mode) && !isAsset(path, published)) needed.add(oid);
    }
  }
  // A server sends what is asked for by name even when it is too large. So that has to fit, and is left out later.
  const largest = Math.max(mostForOne(limits), limits.download_bytes);
  const ids = [...needed];
  for (let at = 0; at < ids.length; at += AT_ONCE)
    await add([...FETCH, without(limits.file_bytes), ...wants(ids.slice(at, at + AT_ONCE))], largest);
  // What is asked for by name comes whatever its size, so a gap here does not mean that a file is too large.
  if (ids.some((id) => !objects.has(id)))
    throw new WorkspaceError('the download is not complete: a file is missing');
  return objects;
}

const PLAIN: ReadonlySet<string> = new Set(['100644', '100755', '100664']);
const isAsset = (path: Buffer, published: ReadonlySet<string>): boolean =>
  isBinaryAsset(path.toString('latin1')) && !published.has(asText(path) ?? '');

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
function* entriesOf(
  objects: GitObjects,
  root: string,
  mostFiles: number,
  omit?: (path: Buffer) => boolean,
): Generator<GitEntry> {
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
        // Where everything was asked for at once, only those that are too large were left out.
        const is_blob = there === undefined || there.kind === 'blob';
        // Also when its content is here, because another file has the same one.
        if (omit?.(path)) yield { mode, is_blob, oid, size: null, path, omitted: 'binary_asset' };
        else yield { mode, is_blob, oid, size: there?.data.length ?? null, path };
      }
    }
  }
  yield* inside(root, Buffer.alloc(0), 0);
}

/** The text of one file, or null when there is none at this path or it is no text. */
function textAt(objects: GitObjects, commit: string, path: string, mostBytes: number): string | null {
  let oid = treeOfCommit(objects, commit);
  const names = path.split('/');
  for (const [index, name] of names.entries()) {
    const line = linesOf(objects, oid).find((one) => one.name.equals(Buffer.from(name)));
    if (!line || isFolder(line) === (index === names.length - 1)) return null;
    ({ oid } = line);
  }
  const file = objects.get(oid);
  return file?.kind === 'blob' && file.data.length <= mostBytes ? asText(file.data) : null;
}

// ---------------------------------------------------------------- the protocol

const ABOUT_HEAD = ['command=ls-refs', SHA1, '', 'ref-prefix HEAD'];

interface Answer {
  lines: string[];
  pack: Buffer;
  /** How much arrived for it. */
  bytes: number;
}
type Ask = (lines: string[]) => Promise<Answer>;
type Send = (
  url: string,
  lines: string[],
  options: {
    signal: AbortSignal;
    download_bytes: number;
    wall_clock_ms: number;
    /** What earlier answers took of `download_bytes`. */
    received?: number;
  },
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
  readonly #before: number;
  #size = 0;

  constructor(most: number, before = 0) {
    this.#most = most;
    this.#before = before;
  }

  push(chunk: Uint8Array): void {
    this.#size += chunk.length;
    if (this.#before + this.#size > this.#most)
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
    return { lines: this.#lines, pack: Buffer.concat(this.#pack), bytes: this.#size };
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

const askGitHub: Send = async (url, lines, { signal, download_bytes, received }) => {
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
    const answer = new AnswerReader(download_bytes, received);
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
const askLocal: Send = async (url, lines, { signal, download_bytes, wall_clock_ms, received }) => {
  const file = findProgram('git');
  if (!file) throw new WorkspaceError('git is not installed');
  const cwd = neutralFolder();
  const answer = new AnswerReader(download_bytes, received);
  // Only the text of what goes wrong while reading comes back from there.
  let missing: MissingCommit | undefined;
  const { reason, code, stderr, error } = await runManaged({
    file,
    args: [
      ...['-c', 'uploadpack.allowFilter=true', '-c', 'uploadpack.allowAnySHA1InWant=true'],
      ...['upload-pack', '--stateless-rpc', fileURLToPath(url)],
    ],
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
