import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { PlannedCommand } from '@invitedhands/protocol';
import type { CommandOutcome } from '../contracts.ts';
import type { Tree } from '../workspace/tree.ts';
import { type ContainerPlan, type Engine, GUEST_HOME as HOME, runContainer } from './engine.ts';
import { SandboxError } from './errors.ts';
import { COMMAND_SCRIPT, PREPARE_SCRIPT } from './guests.ts';
import type { ReadyImage } from './images.ts';
import { proxyVariables, type Registries } from './registries.ts';
import { sourceArchive } from './tar.ts';

/**
 * The maintainer's own commands. Each one runs in a container of its own, on its own fresh copy of the project, and
 * its result is the exit code that the engine reports. Nothing that a command prints can change it.
 */

/** Where tools keep what they download and build. Many images point to folders that are read-only here. */
const COMMAND_ENV = {
  HOME,
  XDG_CACHE_HOME: `${HOME}/.cache`,
  GOPATH: `${HOME}/go`,
  CARGO_HOME: `${HOME}/.cargo`,
  GEM_HOME: `${HOME}/.gem`,
  // The colon at the end adds Ruby's own folder.
  GEM_PATH: `${HOME}/.gem:/usr/local/bundle:`,
  BUNDLE_APP_CONFIG: `${HOME}/.bundle`,
  GRADLE_USER_HOME: `${HOME}/.gradle`,
  JAVA_TOOL_OPTIONS: `-Duser.home=${HOME}`,
  NUGET_PACKAGES: `${HOME}/.nuget/packages`,
  DOTNET_CLI_HOME: HOME,
  COMPOSER_HOME: `${HOME}/.composer`,
  MIX_HOME: `${HOME}/.mix`,
  HEX_HOME: `${HOME}/.hex`,
  npm_config_cache: `${HOME}/.npm`,
  // Where our own dependency step for pytest is unpacked.
  PYTHONPATH: '/work/site',
} as const;

const SHELL = ['/bin/sh', '-c'] as const;
const LIMITS = { memory_mb: 4096, work_mb: 3072, tmp_mb: 1024, pids: 1024 } as const;

export const preparePlan = (image: string, prepare: readonly string[], proxy: string): ContainerPlan => ({
  image,
  command: [...SHELL, PREPARE_SCRIPT, 'prepare.sh', ...prepare],
  network: 'registries',
  executable_work: true,
  harness: false,
  env: { ...COMMAND_ENV, ...proxyVariables(proxy) },
  ...LIMITS,
});

export const commandPlan = (
  image: string,
  { folder, site }: Pick<Prepared, 'folder' | 'site'>,
  run: string,
): ContainerPlan => ({
  image,
  command: [...SHELL, COMMAND_SCRIPT, 'command.sh', folder, run, ...(site ? [site] : [])],
  network: 'none',
  executable_work: true,
  harness: false,
  env: COMMAND_ENV,
  ...LIMITS,
});

/** A project ready for commands. `folder` is where its own files are in the archive. */
export interface Prepared {
  folder: string;
  /** Where the archive has the Python packages that our own step fetched. */
  site?: string;
  archive: () => AsyncIterable<Uint8Array>;
}

/**
 * What `prepare` left, with the project's own files as they are in the project. Code of the change may have run in
 * `prepare`, for example as a plugin of a build tool, and could have rewritten a script that a later command runs.
 *
 * Only files that the project has can be protected like this. Whatever else `prepare` made is taken as it is, because
 * that is what `prepare` is for: the home folder with its tools and settings, installed packages, and new files next to
 * those of the project. Code of the change that runs in `prepare` can still influence later commands through these.
 */
const afterPrepare = (tree: Tree, path: string): Prepared => {
  // Code that ran in `prepare` can write into the archive that it leaves. It never learns this name, so nothing in
  // that archive can replace a file in this folder.
  const folder = `own-${randomBytes(16).toString('hex')}`;
  return {
    folder,
    archive: async function* () {
      yield* sourceArchive(tree, { end: false, folder: `${folder}/` });
      yield* createReadStream(path, { highWaterMark: 1024 * 1024 });
    },
  };
};

/** The project as it is, followed by what our own dependency step fetched. */
export const unprepared = (tree: Tree, dependencies: string | null = null, site = ''): Prepared => ({
  folder: 'project',
  site,
  archive: async function* () {
    yield* sourceArchive(tree, { end: dependencies === null });
    if (dependencies !== null) yield* createReadStream(dependencies, { highWaterMark: 1024 * 1024 });
  },
});

const PREPARED_LIMIT = 2 * 1024 ** 3;
const UNPACK_MS = 3 * 60_000;
/** Our script writes one word there. */
const FIRST_LINE_LIMIT = 1024;
const NO_TAR = 97;

export async function saveLimited(stdout: Readable, path: string, limit: number): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  let size = 0;
  try {
    for await (const chunk of stdout as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit) throw new Error('the dependencies are too large');
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
}

/** Runs `prepare` and keeps what it left behind as one archive that is never unpacked on this computer. */
export async function prepareProject(
  engine: Engine,
  registries: Registries,
  job: {
    image: ReadyImage;
    prepare: readonly string[];
    tree: Tree;
    path: string;
    wall_clock_ms: number;
    signal?: AbortSignal | undefined;
  },
): Promise<{ prepared: Prepared; log: string } | 'too slow'> {
  const exit = await runContainer(engine, {
    ...preparePlan(job.image.reference, job.prepare, registries.proxy),
    volumes: job.image.volumes,
    joins: registries.network,
    stdin: sourceArchive(job.tree, { end: true }),
    wall_clock_ms: job.wall_clock_ms,
    signal: job.signal,
    consume: (stdout) => saveLimited(stdout, job.path, PREPARED_LIMIT),
    ask_engine: true,
  });
  if (exit.reason === 'timeout') return 'too slow';
  if (exit.code === NO_TAR) throw noTar();
  if (exit.code !== 0 || exit.error) {
    const last = exit.stderr.trim().split('\n').slice(-4).join(' ').slice(-400);
    const refused = registries.refused.slice(0, 3).join(', ');
    throw new SandboxError(
      'dependencies',
      `the project's own prepare commands did not succeed: ${exit.error ?? last}${
        refused ? ` They asked for ${refused}, which is not one of the public websites for packages.` : ''
      }`,
    );
  }
  return { prepared: afterPrepare(job.tree, job.path), log: exit.stderr };
}

const noTar = (): SandboxError =>
  new SandboxError('unsupported_project', 'the image has no `tar`, which is needed to unpack the project');

const strangeShell = (): SandboxError =>
  new SandboxError(
    'unsupported_project',
    'the shell in the image writes something before any command has run',
  );

/** The start and the end of a long output. Errors are usually at the end. */
export class Excerpt {
  static readonly PART = 64 * 1024;
  #head = Buffer.alloc(0);
  #tail = Buffer.alloc(0);
  #dropped = 0;

  add(chunk: Buffer): void {
    const room = Excerpt.PART - this.#head.length;
    if (room > 0) this.#head = Buffer.concat([this.#head, chunk.subarray(0, room)]);
    const rest = chunk.subarray(room);
    if (rest.length === 0) return;
    const joined = Buffer.concat([this.#tail, rest.subarray(-Excerpt.PART)]);
    const tail = joined.subarray(-Excerpt.PART);
    this.#dropped += this.#tail.length + rest.length - tail.length;
    this.#tail = Buffer.from(tail);
  }

  toString(): string {
    const gap = this.#dropped > 0 ? `\n(${this.#dropped} bytes left out)\n` : '';
    return `${this.#head.toString('utf8')}${gap}${this.#tail.toString('utf8')}`;
  }
}

export async function runCommand(
  engine: Engine,
  job: {
    image: ReadyImage;
    prepared: Prepared;
    command: PlannedCommand;
    wall_clock_ms: number;
    signal?: AbortSignal | undefined;
  },
): Promise<CommandOutcome & { log: string }> {
  const output = new Excerpt();
  const limit = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let started: number | null = null;
  let talkative = false;
  const listen = async (stdout: Readable): Promise<void> => {
    let first = Buffer.alloc(0);
    for await (const chunk of stdout as AsyncIterable<Buffer>) {
      if (started !== null) {
        output.add(chunk);
        continue;
      }
      first = Buffer.concat([first, chunk]);
      const end = first.indexOf('\n');
      if (end < 0 && first.length <= FIRST_LINE_LIMIT) continue;
      if (end < 0 || end > FIRST_LINE_LIMIT) {
        talkative = true;
        throw new Error('something else than our script answered');
      }
      // From here on the project's own code runs, and only from here on its time counts.
      started = performance.now();
      timer = setTimeout(() => limit.abort(), job.wall_clock_ms);
      output.add(first.subarray(end + 1));
    }
  };
  const took = (): number => (started === null ? 0 : Math.round(performance.now() - started));
  const { kind, run } = job.command;
  try {
    const exit = await runContainer(engine, {
      ...commandPlan(job.image.reference, job.prepared, run),
      volumes: job.image.volumes,
      stdin: job.prepared.archive(),
      wall_clock_ms: UNPACK_MS + job.wall_clock_ms,
      signal: job.signal ? AbortSignal.any([job.signal, limit.signal]) : limit.signal,
      consume: listen,
      ask_engine: true,
    });
    if (talkative) throw strangeShell();
    if (started === null) {
      if (exit.code === NO_TAR) throw noTar();
      const why = exit.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300);
      throw new SandboxError('engine', `the project could not be unpacked in the container: ${why}`);
    }
    const memory = exit.out_of_memory
      ? `\nStopped for using more than ${LIMITS.memory_mb} MB of memory.`
      : '';
    return {
      kind,
      run,
      outcome: exit.code === 0 ? 'pass' : 'fail',
      exit_code: exit.out_of_memory ? null : exit.code,
      duration_ms: took(),
      log: `${output}\nExit code ${exit.code}.${memory}`,
    };
  } catch (error) {
    if (!limit.signal.aborted || job.signal?.aborted) throw error;
    return {
      ...{ kind, run, outcome: 'timeout', exit_code: null, duration_ms: took() },
      log: `${output}\nStopped: out of time.`,
    };
  } finally {
    clearTimeout(timer);
  }
}
