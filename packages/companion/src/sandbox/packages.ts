import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Tree } from '../workspace/tree.ts';
import { saveLimited } from './commands.ts';
import type { Engine } from './engine.ts';
import type { EngineUse } from './engine-use.ts';
import { SandboxError } from './errors.ts';
import { type GuestJob, runGuest } from './guest-run.ts';
import { IMAGES, PYTEST_REQUIREMENTS } from './images.ts';
import type { Isolation } from './isolation.ts';
import { imported, lintNpmProject } from './npm-project.ts';
import { openRegistries, REGISTRY_HOSTS, type Registries } from './registries.ts';

const ARCHIVE_LIMIT = 700 * 1024 * 1024;

/** Fetches what a project needs before its tests run without a network. */
export class Packages {
  readonly #use: EngineUse;
  readonly #isolation: Isolation;
  readonly #site: string;
  readonly #archives = new Map<string, Promise<string>>();

  constructor(use: EngineUse, isolation: Isolation, site: string) {
    this.#use = use;
    this.#isolation = isolation;
    this.#site = site;
  }

  forget(): void {
    this.#archives.clear();
  }

  /** Never an open network: without a proven one, nothing is fetched. */
  async registries(
    engine: Engine,
    options: { hosts: readonly string[]; wall_clock_ms: number; signal?: AbortSignal | undefined },
  ): Promise<Registries> {
    await this.#use.image(engine, IMAGES.node, options);
    const problems = await this.#isolation.network(engine);
    if (problems.length > 0)
      throw new SandboxError('unavailable', `packages cannot be fetched safely here. ${problems.join(' ')}`);
    return openRegistries(engine, options);
  }

  /** Dependencies as one opaque archive. It is never unpacked on this computer. */
  async npm(engine: Engine, tree: Tree, signal?: AbortSignal): Promise<string | null> {
    const { files } = await tree.walk();
    const read = async (name: string): Promise<Buffer | null> => (files.has(name) ? tree.read(name) : null);
    const manifest = await read('package.json');
    const lock = await read('package-lock.json');
    const project = lintNpmProject(manifest?.toString('utf8') ?? null, lock?.toString('utf8') ?? null);
    if (project.problems.length > 0)
      throw new SandboxError('unsupported_project', project.problems.join('; '));
    // What a script loads into the test runner comes from npm, never from a folder that the repository brings.
    const script = String(JSON.parse(manifest?.toString('utf8') ?? '{}').scripts?.test);
    if (imported(script).length > 0 && [...files.keys()].some((name) => name.startsWith('node_modules/')))
      throw new SandboxError(
        'unsupported_project',
        'the test script uses --import, and the repository brings its own node_modules folder',
      );
    if (!project.needs_install || !manifest || !lock) return null;
    return this.#archive(engine, signal, REGISTRY_HOSTS.npm, {
      task: 'npm-fetch',
      wall_clock_ms: 5 * 60_000,
      files: [
        ['package.json', manifest],
        ['package-lock.json', lock],
      ],
    });
  }

  pytest(engine: Engine, signal?: AbortSignal): Promise<string> {
    return this.#archive(engine, signal, REGISTRY_HOSTS.pypi, {
      task: 'pip-fetch',
      wall_clock_ms: 2 * 60_000,
      files: [],
      extra: { requirements: PYTEST_REQUIREMENTS },
    });
  }

  /** The same inputs give the same archive, so baseline and candidate share one download. */
  #archive(
    engine: Engine,
    signal: AbortSignal | undefined,
    hosts: readonly string[],
    job: GuestJob & { files: [string, Buffer][] },
  ): Promise<string> {
    const hash = createHash('sha256').update(`${job.task}\0${JSON.stringify(job.extra ?? null)}`);
    for (const [name, content] of job.files) hash.update(`\0${name}\0${content.length}\0`).update(content);
    const key = hash.digest('hex');
    let archive = this.#archives.get(key);
    if (!archive) {
      archive = this.#fetchArchive(engine, key, hosts, { ...job, signal });
      this.#archives.set(key, archive);
      archive.catch(() => this.#archives.delete(key));
    }
    return archive;
  }

  async #fetchArchive(
    engine: Engine,
    key: string,
    hosts: readonly string[],
    job: GuestJob & { signal?: AbortSignal | undefined },
  ): Promise<string> {
    const { temp } = await this.#use.start();
    const path = join(temp.path, `archive-${key.slice(0, 32)}-${randomBytes(4).toString('hex')}`);
    const { signal, wall_clock_ms } = job;
    const registries = await this.registries(engine, { hosts, wall_clock_ms, signal });
    const { exit } = await runGuest(engine, this.#site, {
      ...job,
      registries,
      consume: (stdout) => saveLimited(stdout, path, ARCHIVE_LIMIT),
    }).finally(() => registries.close());
    if (exit.code !== 0 || exit.reason !== 'exited' || exit.error) {
      const why = exit.error ?? exit.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400);
      throw new SandboxError('dependencies', `the dependencies could not be downloaded: ${why}`);
    }
    return path;
  }
}
