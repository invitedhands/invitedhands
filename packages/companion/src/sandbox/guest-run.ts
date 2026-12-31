import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { TestProfile } from '@invitedhands/protocol';
import type { Tree } from '../workspace/tree.ts';
import { type ContainerEnd, type ContainerPlan, type Engine, runContainer } from './engine.ts';
import { SandboxError } from './errors.ts';
import { lengthPrefix, NODE_COMMAND, NODE_GUEST, PYTHON_COMMAND } from './guests.ts';
import { IMAGES } from './images.ts';
import { proxyVariables, type Registries } from './registries.ts';

/** Our own programs in a container: which container each one gets, and how it receives what it works on. */

export type BuiltInProfile = Exclude<TestProfile, 'docs-only' | 'custom'>;
type ContainerTask = BuiltInProfile | 'npm-fetch' | 'pip-fetch' | 'probe' | 'probe-network';

/** Everything about a container that depends on what it is for. Published as part of the standard setup. */
export function containerPlan(task: ContainerTask): ContainerPlan {
  const python = task === 'python-unittest' || task === 'python-pytest' || task === 'pip-fetch';
  const fetch = task === 'npm-fetch' || task === 'pip-fetch';
  // Work folders live in memory, so the memory limit has to cover them.
  const large = fetch || task === 'npm-test' || task === 'python-pytest';
  return {
    image: python ? IMAGES.python : IMAGES.node,
    command: python ? PYTHON_COMMAND : NODE_COMMAND,
    network: fetch || task === 'probe-network' ? 'registries' : 'none',
    executable_work: task === 'npm-test',
    harness: true,
    memory_mb: large ? 3072 : 2048,
    work_mb: large ? 2048 : 1024,
    tmp_mb: 256,
    pids: 256,
    env: {},
  };
}

export interface GuestJob {
  task: ContainerTask;
  wall_clock_ms: number;
  tree?: Tree;
  /** Inline files, for steps that must not see the whole tree. */
  files?: [name: string, content: Buffer][];
  archive?: string | null;
  extra?: Record<string, unknown>;
  /** For tasks that fetch something. */
  registries?: Registries;
}

/** `site`: the folder of the packages for pytest. */
export async function runGuest(
  engine: Engine,
  site: string,
  job: GuestJob & { signal?: AbortSignal | undefined; consume?: (stdout: Readable) => Promise<void> },
): Promise<{ exit: ContainerEnd; nonce: string }> {
  const nonce = randomBytes(32).toString('hex');
  const plan = containerPlan(job.task);
  const exit = await runContainer(engine, {
    ...plan,
    ...(job.registries ? { joins: job.registries.network, env: proxyVariables(job.registries.proxy) } : {}),
    stdin: guestInput(plan.image === IMAGES.node ? NODE_GUEST : null, { nonce, site }, job),
    wall_clock_ms: job.wall_clock_ms,
    signal: job.signal,
    ...(job.consume ? { consume: job.consume } : {}),
  });
  return { exit, nonce };
}

/** [guest program] [header] [file contents] [archive]. Lengths come first, so no content can end a section early. */
async function* guestInput(
  program: string | null,
  names: { nonce: string; site: string },
  job: GuestJob,
): AsyncGenerator<Uint8Array> {
  if (program !== null) {
    const bytes = Buffer.from(program);
    yield lengthPrefix(bytes.length);
    yield bytes;
  }
  const { tree } = job;
  const walk = tree ? await tree.walk() : null;
  const listed: [string, number, boolean][] = walk
    ? [...walk.files].map(([path, entry]) => [path, entry.size, entry.executable])
    : (job.files ?? []).map(([name, content]) => [name, content.length, false]);
  const header = Buffer.from(
    JSON.stringify({
      ...job.extra,
      ...names,
      task: job.task,
      wall_clock_ms: job.wall_clock_ms,
      files: listed,
      archive_bytes: job.archive ? (await stat(job.archive)).size : 0,
    }),
  );
  yield lengthPrefix(header.length);
  yield header;
  if (tree && walk) {
    for (const [path, entry] of walk.files) {
      const content = await tree.read(path);
      if (content.length !== entry.size)
        throw new SandboxError('engine', `${path} changed while it was read`);
      yield content;
    }
  } else for (const [, content] of job.files ?? []) yield content;
  if (job.archive) yield* createReadStream(job.archive, { highWaterMark: 1024 * 1024 });
}
