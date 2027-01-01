import { writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { TestProfile } from '@invitedhands/protocol';
import type { z } from 'zod';
import type { SandboxProbe } from '../contracts.ts';
import type { TempRoot } from '../workspace/temp.ts';
import { MemoryTree } from '../workspace/tree.ts';
import { commandPlan, unprepared } from './commands.ts';
import { type Engine, parseJson, runContainer } from './engine.ts';
import type { EngineUse } from './engine-use.ts';
import { runGuest } from './guest-run.ts';
import { IMAGES } from './images.ts';
import { COMMAND_PROBE, judgeNetwork, judgeProbe, NetworkReport, ProbeReport } from './proof.ts';
import { openRegistries, REGISTRY_HOSTS } from './registries.ts';
import { framed } from './result.ts';

/** What a program of ours saw in the container. Null when it did not say it. */
function reportIn<T>({ exit, nonce }: Awaited<ReturnType<typeof runGuest>>, schema: z.ZodType<T>): T | null {
  const [line] = framed(exit.stdout, nonce);
  return line === undefined ? null : parseJson(schema, line);
}

/** Where local services often listen. */
const SERVICE_PORTS = [22, 80, 443, 2375, 5432, 8080];

/**
 * What a container that fetches packages must not reach by itself. The first address of its network usually belongs
 * to this computer, as the program in the container assumes too.
 */
export function directTargets(private_targets: readonly string[], proxy: string): string[] {
  const gateway = new URL(proxy).hostname.replace(/(?<!\d)\d+$/, '1');
  const hosts = [...new Set([...private_targets, gateway])];
  return [...hosts.flatMap((host) => SERVICE_PORTS.map((port) => `${host}:${port}`)), '1.1.1.1:443'];
}

const PROBE_PROJECT = new MemoryTree([['probe.txt', { bytes: Buffer.from('here\n'), executable: false }]]);

/** Measures on this computer whether its containers are as closed as they have to be. Each answer is asked for once. */
export class Isolation {
  readonly #use: EngineUse;
  readonly #site: string;
  #probe: Promise<SandboxProbe> | null = null;
  #network: Promise<string[]> | null = null;
  /** The parts of the probe that may still run when its answer is known. */
  #rest: Promise<unknown> | null = null;
  /** Ends the probe when nobody waits for its answer any more. It can take most of a minute. */
  #ending = new AbortController();

  constructor(use: EngineUse, site: string) {
    this.#use = use;
    this.#site = site;
  }

  async end(): Promise<void> {
    this.#ending.abort();
    // What is still being started now would stay.
    await Promise.allSettled([this.#probe, this.#rest]);
    this.#ending = new AbortController();
    this.#probe = null;
    this.#network = null;
  }

  probe(): Promise<SandboxProbe> {
    this.#probe ??= this.#runProbe();
    return this.#probe;
  }

  async #runProbe(): Promise<SandboxProbe> {
    let engine: Engine;
    let temp: TempRoot;
    try {
      ({ engine, temp } = await this.#use.start());
    } catch (error) {
      const notes = [(error as Error).message];
      return { available: false, kind: 'none', strength: 'none', notes, profiles: ['docs-only'] };
    }
    const unavailable = (notes: string[]): SandboxProbe => ({
      available: false,
      kind: engine.kind,
      strength: 'none',
      notes: [...engine.notes, ...notes],
      profiles: ['docs-only'],
    });
    const { signal } = this.#ending;
    try {
      await this.#use.image(engine, IMAGES.node, { signal });
      const canary = join(temp.path, 'canary');
      await writeFile(canary, 'visible', { mode: 0o644 });
      const home = homedir();
      // Both start now, because they do not depend on the first probe and take a while.
      const more = Promise.all([this.network(engine), this.#provenCommands(engine)]);
      this.#rest = more;
      const answer = await runGuest(engine, this.#site, {
        task: 'probe',
        wall_clock_ms: 30_000,
        signal,
        extra: {
          connect: [
            ['1.1.1.1', 443],
            ['169.254.169.254', 80],
            ['172.17.0.1', 22],
          ],
          // The image has a /root of its own.
          host_paths: [
            canary,
            '/var/run/docker.sock',
            '/run/docker.sock',
            '/run/podman/podman.sock',
            ...(home === '/root' ? [] : [home]),
          ],
        },
      });
      const report = reportIn(answer, ProbeReport);
      if (!report) return unavailable(['The test container did not report back.']);
      const { problems, notes } = judgeProbe(report);
      if (problems.length > 0) return unavailable(problems);
      let { strength } = engine;
      // A runtime that claims its own kernel but shows the host's is just a container.
      if (engine.runtime && report.kernel === engine.kernel) {
        strength = engine.rootless ? 'rootless_container' : 'container';
        notes.push(`${engine.runtime.name} is installed but the container still sees the host kernel.`);
      }
      const profiles: TestProfile[] = ['docs-only', 'node-test', 'python-unittest'];
      const [network, commands] = await more;
      if (network.length === 0) {
        profiles.push('npm-test', 'python-pytest');
        notes.push('While packages are fetched, only public websites for packages can be reached.');
      } else notes.push(...network, 'Projects whose packages must be fetched first cannot be tested here.');
      if (network.length === 0 && commands.length === 0) {
        profiles.push('custom');
        notes.push("A project's own commands run with the same protections.");
      } else notes.push(...commands, "A project's own commands cannot be run here.");
      return { available: true, kind: engine.kind, strength, notes: [...engine.notes, ...notes], profiles };
    } catch (error) {
      return unavailable([(error as Error).message]);
    }
  }

  /** What is wrong with the network for packages. Measured once, and before anything is ever fetched. */
  network(engine: Engine): Promise<string[]> {
    this.#network ??= this.#measureNetwork(engine).catch((error: Error) => [error.message]);
    return this.#network;
  }

  async #measureNetwork(engine: Engine): Promise<string[]> {
    const own = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter(({ family, internal }) => family === 'IPv4' && !internal)
      .map(({ address }) => address);
    const private_targets = [...new Set([...own.slice(0, 8), '172.17.0.1', '169.254.169.254'])];
    const registry = REGISTRY_HOSTS.npm[0];
    const { signal } = this.#ending;
    const registries = await openRegistries(engine, { hosts: [registry], wall_clock_ms: 60_000, signal });
    try {
      const answer = await runGuest(engine, this.#site, {
        task: 'probe-network',
        wall_clock_ms: 30_000,
        signal,
        registries,
        extra: {
          registry,
          proxy: registries.proxy,
          direct: directTargets(private_targets, registries.proxy),
          through_proxy: [
            ...private_targets.map((host) => `${host}:443`),
            ...['127.0.0.1:443', 'localhost:443', 'example.com:443', `${registry}:80`, `${registry}:22`],
          ],
        },
      });
      const report = reportIn(answer, NetworkReport);
      return report ? judgeNetwork(report) : ['The network for packages could not be measured.'];
    } finally {
      await registries.close();
    }
  }

  async #provenCommands(engine: Engine): Promise<string[]> {
    const exit = await runContainer(engine, {
      ...commandPlan(IMAGES.node, { folder: 'project' }, COMMAND_PROBE),
      stdin: unprepared(PROBE_PROJECT).archive(),
      wall_clock_ms: 30_000,
      signal: this.#ending.signal,
      ask_engine: true,
    }).catch(() => null);
    return exit?.code === 42 ? [] : ['A container for commands lacks a protection that it should have.'];
  }
}
