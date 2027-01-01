import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { TestRun } from '@invitedhands/protocol';
import { z } from 'zod';
import {
  bareEnvironment,
  contextVariables,
  DOCKER_VARIABLES,
  findProgram,
  HERE,
  isOnThisComputer,
  neutralFolder,
  onlyInstalled,
  PODMAN_VARIABLES,
  pick,
  programPath,
  usualAddress,
  WINDOWS_VARIABLES,
} from '../platform/index.ts';
import { type ManagedExit, runManaged } from '../runner/process.ts';
import { SandboxError } from './errors.ts';

/** Everything that talks to Docker or Podman. The arguments are fixed here; no caller can add a flag. */

type Strength = TestRun['sandbox']['strength'];

export interface Engine {
  kind: 'docker' | 'podman';
  file: string;
  env: Record<string, string>;
  version: string;
  rootless: boolean;
  /** An installed runtime with a separate kernel, or null for the default one. */
  runtime: { name: string; strength: 'microvm' | 'user_space_kernel' } | null;
  /** What the engine claims. The probe confirms it before anybody relies on it. */
  strength: Strength;
  /** Kernel the engine runs on, to tell a separate kernel from a shared one. */
  kernel: string;
  /** Processor type in the words of container images, for example `arm64`. */
  processor: string;
  /** Folders in which the engine keeps images. They exist on this computer only if the engine runs directly on it. */
  storage: readonly string[];
  /** Part of the name of everything that is started, so that exactly this can be found again. */
  session: string;
  notes: string[];
}

export const newSession = (): string => randomBytes(8).toString('hex');
const namesOf = (session: string): string => `invitedhands-${session}-`;
export const newName = ({ session }: Pick<Engine, 'session'>): string =>
  `${namesOf(session)}${randomBytes(8).toString('hex')}`;

export const LABEL = 'dev.invitedhands.sandbox';
export const EXPIRES = 'dev.invitedhands.expires';
/** From when on anybody may remove it. Whoever made it does that long before. */
export const expiryOf = (wall_clock_ms: number): string => String(Date.now() + wall_clock_ms + 120_000);

/** The home folder in a container for the commands of a project. */
export const GUEST_HOME = '/work/home';
const OUTPUT = 1024 * 1024;

const DockerInfo = z.looseObject({
  ServerVersion: z.string().default(''),
  OSType: z.string().default(''),
  KernelVersion: z.string().default(''),
  Architecture: z.string().default(''),
  DockerRootDir: z.string().default(''),
  DriverStatus: z.array(z.array(z.string())).nullish(),
  SecurityOptions: z.array(z.string()).nullish(),
  Runtimes: z.record(z.string(), z.unknown()).nullish(),
});
const PodmanInfo = z.looseObject({
  host: z.looseObject({
    kernel: z.string().default(''),
    arch: z.string().default(''),
    security: z.looseObject({ rootless: z.boolean().default(false) }),
  }),
  version: z.looseObject({ Version: z.string().default('') }),
  store: z.looseObject({ graphRoot: z.string().default('') }).optional(),
});

/** For the few questions that need the settings of this person. */
const withSettings = (names: readonly string[]): Record<string, string> => ({
  ...pick([...WINDOWS_VARIABLES, ...names]),
  ...onlyInstalled(),
  PATH: programPath(HERE),
});

export const parseJson = <T>(schema: z.ZodType<T>, text: string): T | null => {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
};

/** Docker names processors like the kernel does, images like Go does. */
const PROCESSORS: Record<string, string> = { x86_64: 'amd64', aarch64: 'arm64', armv7l: 'arm' };

type EngineSearch = { engine: Engine } | { engine: null; problems: string[] };

/** `emptyDir` stands in for the Docker settings folder, which can hold registry logins and proxy settings. */
export async function findEngine(emptyDir: string, session = newSession()): Promise<EngineSearch> {
  const problems: string[] = [];
  for (const find of [findDocker, findPodman]) {
    const result = await find(emptyDir);
    if (typeof result !== 'string') return { engine: { ...result, session } };
    problems.push(result);
  }
  return { engine: null, problems };
}

export async function ask(file: string, args: string[], env: Record<string, string>): Promise<ManagedExit> {
  return runManaged({ file, args, cwd: neutralFolder(), env, timeout_ms: 20_000, max_stdout: OUTPUT });
}

async function findDocker(emptyDir: string): Promise<Omit<Engine, 'session'> | string> {
  const file = findProgram('docker');
  if (!file) return 'Docker is not installed.';
  // Ask once with the user's settings where the engine listens, then never use those settings again.
  const context = await ask(
    file,
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    contextVariables(withSettings(DOCKER_VARIABLES)),
  );
  const host = context.code === 0 ? context.stdout.toString('utf8').trim() : usualAddress();
  if (!isOnThisComputer(host)) return 'Docker points at another machine, which is not used.';
  const env = { ...bareEnvironment(emptyDir), DOCKER_CONFIG: emptyDir, DOCKER_HOST: host };
  const answer = await ask(file, ['info', '--format', '{{json .}}'], env);
  const info = answer.code === 0 ? parseJson(DockerInfo, answer.stdout.toString('utf8')) : null;
  if (!info || info.ServerVersion === '') return 'Docker is installed but its engine does not answer.';
  if (info.OSType !== 'linux') return 'Docker is not running Linux containers.';
  const security = info.SecurityOptions ?? [];
  const rootless = security.some((item) => item.includes('name=rootless'));
  const runtime = separateKernel(Object.keys(info.Runtimes ?? {}));
  const notes = [`Docker ${info.ServerVersion}, ${rootless ? 'rootless' : 'running as root'}`];
  if (!runtime) notes.push('No runtime with its own kernel (gVisor or Kata) is installed.');
  const containerd = (info.DriverStatus ?? []).some(([, value]) => value?.startsWith('io.containerd.'));
  return {
    kind: 'docker',
    file,
    env,
    version: info.ServerVersion,
    rootless,
    runtime,
    strength: runtime?.strength ?? (rootless ? 'rootless_container' : 'container'),
    kernel: info.KernelVersion,
    processor: PROCESSORS[info.Architecture] ?? info.Architecture,
    storage: [info.DockerRootDir, ...(containerd ? ['/var/lib/containerd'] : [])].filter(Boolean),
    notes,
  };
}

async function findPodman(): Promise<Omit<Engine, 'session'> | string> {
  const file = findProgram('podman');
  if (!file) return 'Podman is not installed.';
  // Podman keeps its images below these folders, so it needs the real ones.
  const env = withSettings(PODMAN_VARIABLES);
  const answer = await ask(file, ['info', '--format', 'json'], env);
  const info = answer.code === 0 ? parseJson(PodmanInfo, answer.stdout.toString('utf8')) : null;
  if (!info) return 'Podman is installed but does not answer.';
  const { rootless } = info.host.security;
  const runtime = separateKernel(['kata-runtime', 'runsc'].filter((name) => findProgram(name)));
  return {
    kind: 'podman',
    file,
    env,
    version: info.version.Version,
    rootless,
    runtime,
    strength: runtime?.strength ?? (rootless ? 'rootless_container' : 'container'),
    kernel: info.host.kernel,
    processor: PROCESSORS[info.host.arch] ?? info.host.arch,
    storage: [info.store?.graphRoot ?? ''].filter(Boolean),
    notes: [
      `Podman ${info.version.Version}, ${rootless ? 'rootless' : 'running as root'}`,
      'Podman support has not been tested on a real installation.',
    ],
  };
}

function separateKernel(names: string[]): Engine['runtime'] {
  const kata = names.find((name) => /(?:^|[.-])kata(?:$|[.-])/.test(name));
  if (kata) return { name: kata, strength: 'microvm' };
  if (names.includes('runsc')) return { name: 'runsc', strength: 'user_space_kernel' };
  return null;
}

export interface ContainerPlan {
  image: string;
  command: readonly string[];
  /**
   * `registries`: the network without a way out from `registries.ts`. `proxy`: only for our own proxy, which is the
   * one container with an open network and runs no code from any project.
   */
  network: 'none' | 'registries' | 'proxy';
  /** Native add-ons and installed tools need an executable work folder. */
  executable_work: boolean;
  /** For our own programs: a folder for them, and no programs from `/tmp`. The maintainer's commands have neither. */
  harness: boolean;
  memory_mb: number;
  work_mb: number;
  tmp_mb: number;
  /** Processes and threads together. */
  pids: number;
  env: Readonly<Record<string, string>>;
}

interface ContainerJob extends ContainerPlan {
  stdin: AsyncIterable<Uint8Array>;
  wall_clock_ms: number;
  /** For `network: 'registries'`: the name of that network. */
  joins?: string | undefined;
  /** Folders that the image declares as volumes. */
  volumes?: readonly string[] | undefined;
  signal?: AbortSignal | undefined;
  consume?: (stdout: Readable) => Promise<void>;
  /**
   * Ask the engine how the container ended instead of taking the exit code of its client, which uses some codes for
   * its own problems. For containers in which nothing of ours reports a result.
   */
  ask_engine?: boolean;
}

/**
 * Without this, the engine copies the name servers and the domain of this computer into the container. The limits make
 * a lookup fail after one second instead of ten.
 */
export const NO_NAME_SERVER = [
  '--dns=127.0.0.1',
  '--dns-search=.',
  '--dns-option=timeout:1',
  '--dns-option=attempts:1',
];

/** The complete security configuration of every container this program starts. */
export function containerArguments(
  engine: Pick<Engine, 'kind' | 'runtime'>,
  job: ContainerPlan,
  run: Pick<ContainerJob, 'joins' | 'volumes'> & {
    name: string;
    expires: string;
    keep?: boolean | undefined;
  },
): string[] {
  const exec = (allowed: boolean): string => (allowed ? 'exec' : 'noexec');
  if (job.network === 'registries' && !run.joins) throw new TypeError('a network name is needed');
  const network = {
    none: 'none',
    registries: run.joins,
    proxy: engine.kind === 'podman' ? 'podman' : 'bridge',
  };
  return [
    'run',
    ...(run.keep ? [] : ['--rm']),
    '--interactive',
    '--sig-proxy=false',
    '--pull=never',
    `--name=${run.name}`,
    `--label=${LABEL}=1`,
    `--label=${EXPIRES}=${run.expires}`,
    ...(engine.runtime ? [`--runtime=${engine.runtime.name}`] : []),
    ...(engine.kind === 'podman' ? ['--http-proxy=false'] : []),
    `--network=${network[job.network]}`,
    ...(engine.kind === 'docker' && job.network !== 'proxy' ? NO_NAME_SERVER : []),
    '--read-only',
    `--tmpfs=/work:rw,nosuid,nodev,${exec(job.executable_work)},size=${job.work_mb}m,mode=1777`,
    `--tmpfs=/tmp:rw,${exec(!job.harness)},nosuid,nodev,size=${job.tmp_mb}m,mode=1777`,
    ...(job.harness ? ['--tmpfs=/harness:rw,noexec,nosuid,nodev,size=4m,mode=1777'] : []),
    // Instead of a folder on the disk of this computer, which has no size limit.
    ...(run.volumes ?? [])
      .filter((path) => !['/work', '/tmp'].includes(path.replace(/\/$/, '')))
      .map((path) => `--tmpfs=${path}:rw,noexec,nosuid,nodev,size=64m,mode=1777`),
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65534:65534',
    `--pids-limit=${job.pids}`,
    `--memory=${job.memory_mb}m`,
    `--memory-swap=${job.memory_mb}m`,
    '--cpus=2',
    '--ulimit=nofile=4096:4096',
    '--ulimit=core=0:0',
    // Our own programs end themselves. If this program dies, an endless loop of anybody else still ends.
    ...(job.harness ? [] : ['--ulimit=cpu=3600:3600']),
    '--shm-size=64m',
    '--hostname=sandbox',
    '--log-driver=none',
    '--no-healthcheck',
    '--workdir=/work',
    '--env=HOME=/tmp',
    '--env=CI=true',
    ...Object.entries(job.env).map(([name, value]) => `--env=${name}=${value}`),
    `--entrypoint=${job.command[0]}`,
    job.image,
    ...job.command.slice(1),
  ];
}

const ContainerState = z.looseObject({
  Status: z.string(),
  ExitCode: z.int(),
  OOMKilled: z.boolean().default(false),
  Error: z.string().default(''),
  StartedAt: z.string().default(''),
});

export interface ContainerEnd extends ManagedExit {
  /** The kernel stopped it for using too much memory. Only known with `ask_engine`. */
  out_of_memory: boolean;
}

async function askHowItEnded(engine: Engine, name: string, exit: ManagedExit): Promise<ContainerEnd> {
  const answer = await ask(
    engine.file,
    ['container', 'inspect', '--format', '{{json .State}}', name],
    engine.env,
  );
  const state = answer.code === 0 ? parseJson(ContainerState, answer.stdout.toString('utf8')) : null;
  // A container that never started has the zero time, which engines write in different ways.
  if (state?.Status !== 'exited' || /^(?:$|0001-)/.test(state.StartedAt)) {
    const why = state?.Error || exit.stderr.trim().split('\n')[0] || 'no reason given';
    if (/\/bin\/sh/.test(why))
      throw new SandboxError(
        'unsupported_project',
        'the image has no shell (/bin/sh), so no command can run',
      );
    throw new SandboxError('engine', `${engine.kind} could not run the container: ${why.slice(0, 300)}`);
  }
  return { ...exit, code: state.ExitCode, out_of_memory: state.OOMKilled };
}

/** Runs one container to its end. Whatever happens, the container is gone when this returns. */
export async function runContainer(engine: Engine, job: ContainerJob): Promise<ContainerEnd> {
  const name = newName(engine);
  const expires = expiryOf(job.wall_clock_ms);
  try {
    const exit = await runManaged({
      file: engine.file,
      args: containerArguments(engine, job, {
        name,
        expires,
        joins: job.joins,
        volumes: job.volumes,
        keep: job.ask_engine,
      }),
      cwd: neutralFolder(),
      env: engine.env,
      stdin: job.stdin,
      // Our own programs stop themselves first, and this is the backstop. Nothing else would stop anybody else's.
      timeout_ms: job.wall_clock_ms + (job.harness ? 15_000 : 0),
      grace_ms: 1000,
      max_stdout: 8 * OUTPUT,
      max_stderr: OUTPUT,
      signal: job.signal,
      ...(job.consume ? { consume: job.consume } : {}),
    });
    if (exit.reason === 'cancelled') throw new SandboxError('cancelled', 'cancelled');
    if (job.ask_engine && exit.reason === 'exited') return await askHowItEnded(engine, name, exit);
    // 125 to 127 mean that the engine could not start the program, so nothing was tested.
    if (exit.reason === 'failed_to_start' || (exit.code !== null && exit.code >= 125 && exit.code <= 127)) {
      const why = exit.error ?? exit.stderr.trim().split('\n')[0]?.slice(0, 300);
      throw new SandboxError(
        'engine',
        `${engine.kind} could not run the container: ${why || 'no reason given'}`,
      );
    }
    return { ...exit, out_of_memory: false };
  } finally {
    await removeContainer(engine, name);
  }
}

/** The engine can still be creating the container when its client is stopped, so look again after a moment. */
export async function removeContainer(engine: Engine, name: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await ask(engine.file, ['rm', '--force', '--volumes', name], engine.env);
    const left = await ask(engine.file, ['ps', '--all', '--quiet', `--filter=name=^/?${name}$`], engine.env);
    if (left.code === 0 && left.stdout.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

interface Found {
  name: string;
  expires: number;
}

/** Removes containers and networks of ours. Returns how many there were, or null when the engine did not say. */
async function sweep(engine: Engine, gone: (found: Found) => boolean): Promise<number | null> {
  let count: number | null = 0;
  // Networks last: one that still has a member cannot be removed.
  for (const [list, name, remove] of [
    [['ps', '--all'], 'Names', ['rm', '--force', '--volumes']],
    [['network', 'ls'], 'Name', ['network', 'rm']],
  ] as const) {
    const format = `{{.ID}} {{.${name}}} {{.Label "${EXPIRES}"}}`;
    const found = await ask(
      engine.file,
      [...list, '--no-trunc', `--filter=label=${LABEL}=1`, `--format=${format}`],
      engine.env,
    );
    if (found.code !== 0) count = null;
    for (const line of found.stdout.toString('utf8').split('\n')) {
      const [, id, name = '', expires] = /^([0-9a-f]{64}) (\S+) (\d+)$/.exec(line.trim()) ?? [];
      if (!id || !gone({ name, expires: Number(expires) })) continue;
      await ask(engine.file, [...remove, id], engine.env);
      if (count !== null) count++;
    }
  }
  return count;
}

/** Removes what a crashed run left behind: only ours, and only after its own deadline has passed. */
export const sweepContainers = (engine: Engine, now: number): Promise<number | null> =>
  sweep(engine, ({ expires }) => expires <= now);

/** Removes everything of one session. False when something is still there, or when the engine does not say. */
export async function removeSession(engine: Engine, session: string): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if ((await sweep(engine, ({ name }) => name.startsWith(namesOf(session)))) === 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}
