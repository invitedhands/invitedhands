import { neutralFolder } from '../platform/index.ts';
import { startManaged } from '../runner/process.ts';
import {
  ask,
  containerArguments,
  type Engine,
  EXPIRES,
  expiryOf,
  GUEST_HOME,
  LABEL,
  newName,
  removeContainer,
} from './engine.ts';
import { SandboxError } from './errors.ts';
import { lengthPrefix, NODE_COMMAND, REGISTRY_PROXY } from './guests.ts';
import { IMAGES } from './images.ts';

/**
 * A network from which only public package registries can be reached. The container that fetches sits in a network
 * without any way out, not even to this computer. The only other member is a small proxy with a fixed list of hosts.
 */

/** Read 2026-12-28 from the registries themselves: where their indexes point and where downloads really come from. */
export const REGISTRY_HOSTS = {
  npm: ['registry.npmjs.org'],
  pypi: ['pypi.org', 'files.pythonhosted.org'],
  'crates.io': ['index.crates.io', 'static.crates.io'],
  go: ['proxy.golang.org', 'sum.golang.org'],
  'maven-central': ['repo.maven.apache.org', 'repo1.maven.org'],
  rubygems: ['rubygems.org', 'index.rubygems.org'],
  /** Only the index. Most PHP archives are at GitHub, which is not a package registry. */
  packagist: ['repo.packagist.org'],
  nuget: ['api.nuget.org'],
  hex: ['repo.hex.pm', 'builds.hex.pm'],
} as const;
export const ALL_REGISTRY_HOSTS: readonly string[] = Object.values(REGISTRY_HOSTS).flat();

const PROXY_PORT = 3128;

export const PROXY_PLAN = {
  image: IMAGES.node,
  command: NODE_COMMAND,
  network: 'proxy',
  executable_work: false,
  harness: true,
  memory_mb: 256,
  work_mb: 16,
  tmp_mb: 16,
  pids: 64,
  env: {},
} as const;

/** The usual variables. Java reads none of them and gets its own. */
export function proxyVariables(proxy: string): Record<string, string> {
  const { hostname, port } = new URL(proxy);
  const java = ['http', 'https'].map((kind) => `-D${kind}.proxyHost=${hostname} -D${kind}.proxyPort=${port}`);
  return {
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: '',
    no_proxy: '',
    JAVA_TOOL_OPTIONS: `-Duser.home=${GUEST_HOME} ${java.join(' ')}`,
  };
}

export interface Registries {
  network: string;
  /** Address of the proxy inside that network, as a URL. */
  proxy: string;
  /** What was asked for and refused, for the log and for the reason when something fails. */
  refused: readonly string[];
  close(): Promise<void>;
}

/**
 * Networks without a way out can still reach the computer they are on, through the address it has in them. Both
 * settings leave that address out. The first needs Docker 28. The probe checks that it worked.
 */
export const NO_HOST_ADDRESS = [
  'com.docker.network.bridge.gateway_mode_ipv4=isolated',
  'com.docker.network.bridge.inhibit_ipv4=true',
];

/** An older Docker can accept the first one and do nothing with it, so there only the second is asked for. */
export const networkOptions = ({ version }: Pick<Engine, 'version'>): string[] =>
  Number.parseInt(version, 10) >= 28 ? NO_HOST_ADDRESS : NO_HOST_ADDRESS.slice(1);

async function createNetwork(engine: Engine, name: string, expires: string): Promise<void> {
  const common = ['network', 'create', '--internal', `--label=${LABEL}=1`, `--label=${EXPIRES}=${expires}`];
  const variants =
    engine.kind === 'docker'
      ? networkOptions(engine).map((option) => [`--opt=${option}`])
      : [['--disable-dns']];
  let why = '';
  for (const variant of variants) {
    const made = await ask(engine.file, [...common, ...variant, name], engine.env);
    if (made.code === 0) return;
    why = made.stderr.trim().split('\n')[0]?.slice(0, 200) ?? '';
  }
  throw new SandboxError('unavailable', `a separate network for package downloads could not be made: ${why}`);
}

/** One line from the proxy, or null for anything it would never write. */
function proxyMessage(line: string): { ready: true } | { refused: string } | null {
  try {
    const value = JSON.parse(line) as { ready?: unknown; refused?: unknown } | null;
    if (value?.ready === true) return { ready: true };
    return typeof value?.refused === 'string' ? { refused: value.refused } : null;
  } catch {
    return null;
  }
}

export async function openRegistries(
  engine: Engine,
  options: { hosts: readonly string[]; wall_clock_ms: number; signal?: AbortSignal | undefined },
): Promise<Registries> {
  const name = newName(engine);
  const expires = expiryOf(options.wall_clock_ms);
  await createNetwork(engine, name, expires);

  const done = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const refused: string[] = [];
  let text = '';
  const decoder = new TextDecoder();
  const listen = (chunk: Buffer): void => {
    text += decoder.decode(chunk, { stream: true });
    const lines = text.split('\n');
    text = lines.pop() ?? '';
    for (const line of lines) {
      const message = proxyMessage(line);
      // This runs inside a stream event, where anything thrown would end the whole program.
      if (!message)
        ready.reject(
          new SandboxError('unavailable', 'the proxy for package downloads wrote something unreadable'),
        );
      else if ('ready' in message) ready.resolve();
      else refused.push(message.refused);
    }
  };
  async function* input(): AsyncGenerator<Uint8Array> {
    const program = Buffer.from(REGISTRY_PROXY);
    const header = Buffer.from(
      JSON.stringify({ hosts: options.hosts, wall_clock_ms: options.wall_clock_ms }),
    );
    yield Buffer.concat([lengthPrefix(program.length), program, lengthPrefix(header.length), header]);
    await done.promise;
  }
  const proxy = startManaged({
    file: engine.file,
    args: containerArguments(engine, PROXY_PLAN, { name, expires }),
    cwd: neutralFolder(),
    env: engine.env,
    stdin: input(),
    timeout_ms: options.wall_clock_ms + 15_000,
    max_stdout: 256 * 1024,
    overflow: 'cut',
    signal: options.signal,
    on_stdout: listen,
  });
  const close = async (): Promise<void> => {
    done.resolve();
    proxy.stop();
    await removeContainer(engine, name);
    await proxy.done;
    await ask(engine.file, ['network', 'rm', name], engine.env);
  };
  try {
    await Promise.race([
      ready.promise,
      proxy.done.then((exit) => {
        throw new SandboxError(
          options.signal?.aborted ? 'cancelled' : 'unavailable',
          options.signal?.aborted
            ? 'cancelled'
            : `the proxy for package downloads did not start: ${exit.stderr.trim().slice(0, 200)}`,
        );
      }),
    ]);
    const joined = await ask(engine.file, ['network', 'connect', name, name], engine.env);
    const format = `{{(index .NetworkSettings.Networks "${name}").IPAddress}}`;
    const found = await ask(engine.file, ['container', 'inspect', '--format', format, name], engine.env);
    const address = found.stdout.toString('utf8').trim();
    if (joined.code !== 0 || !/^\d+\.\d+\.\d+\.\d+$/.test(address))
      throw new SandboxError('unavailable', 'the proxy for package downloads could not join its network');
    return { network: name, proxy: `http://${address}:${PROXY_PORT}`, refused, close };
  } catch (error) {
    await close();
    throw error;
  }
}
