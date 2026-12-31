import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestProfile } from '@invitedhands/protocol';
import type { CommandOutcome, Sandbox, SandboxProbe, SuiteOptions, SuiteOutcome } from '../contracts.ts';
import type { Tree } from '../workspace/tree.ts';
import { type Clock, nextLimit, notEnoughTime, startClock } from './clock.ts';
import { type Prepared, prepareProject, runCommand, unprepared } from './commands.ts';
import type { Engine } from './engine.ts';
import { EngineUse } from './engine-use.ts';
import { SandboxError } from './errors.ts';
import { type BuiltInProfile, containerPlan, runGuest } from './guest-run.ts';
import { type ReadyImage, VERSIONS } from './images.ts';
import { Isolation } from './isolation.ts';
import { Packages } from './packages.ts';
import { type PulledImage, pulledImages, type RemovedImage, removePulledImages } from './pulled-images.ts';
import { ALL_REGISTRY_HOSTS } from './registries.ts';
import { countCommands, NO_REPORT, readReport, toSuiteResult } from './result.ts';
import type { Trace } from './trace.ts';

const forImage = (options: SuiteOptions, signal: AbortSignal | undefined) => ({
  signal,
  on_progress: options.on_progress,
  confirm_download: options.confirm_download,
});

export class ContainerSandbox implements Sandbox {
  /**
   * Folder of the packages for pytest. Nobody knows its name before, so no project can bring packages in their place.
   * It is hidden, because pytest looks for tests in every other folder.
   */
  readonly #site = `.packages-${randomBytes(16).toString('hex')}`;
  readonly #use: EngineUse;
  readonly #isolation: Isolation;
  readonly #packages: Packages;

  /** `note` is told before anything can be left behind, so that a later start can remove it after a crash. */
  constructor({ note = async () => undefined }: { note?: (trace: Trace) => Promise<void> } = {}) {
    this.#use = new EngineUse(note);
    this.#isolation = new Isolation(this.#use, this.#site);
    this.#packages = new Packages(this.#use, this.#isolation, this.#site);
  }

  /** In the names of all containers and networks that this object starts. */
  get session(): string {
    return this.#use.session;
  }

  /**
   * Deletes cached dependencies and what is left of containers, and also the images that we downloaded unless they are
   * kept. Returns what is still here, or null. The object can be used again afterwards.
   */
  async close({ keep_images = false }: { keep_images?: boolean } = {}): Promise<Trace | null> {
    await this.#isolation.end();
    this.#packages.forget();
    return this.#use.close(keep_images);
  }

  /** What a proof of the isolation depends on, without starting anything. Null without an engine. */
  async describeEngine(): Promise<string | null> {
    const ready = await this.#use.start().catch(() => null);
    if (!ready) return null;
    const { kind, version, kernel, rootless, runtime } = ready.engine;
    return JSON.stringify([kind, version, kernel, rootless, runtime?.name ?? null]);
  }

  /** The images that are on this computer because of us, and what they take on the disk. */
  async pulledImages(): Promise<PulledImage[]> {
    return pulledImages((await this.#use.start()).engine);
  }

  /** Never removes an image that we did not pull, that a container uses, or that the person uses as well. */
  async removePulledImages(): Promise<RemovedImage[]> {
    return removePulledImages((await this.#use.start()).engine);
  }

  probe(): Promise<SandboxProbe> {
    return this.#isolation.probe();
  }

  async run(
    profile: TestProfile,
    tree: Tree,
    options: SuiteOptions,
    signal?: AbortSignal,
  ): Promise<SuiteOutcome> {
    if (profile === 'docs-only') throw new SandboxError('unavailable', 'the project names no tests.');
    const { engine } = await this.#use.start();
    return profile === 'custom'
      ? this.#runCustom(engine, tree, options, signal)
      : this.#runBuiltIn(engine, profile, tree, options, signal);
  }

  async #runBuiltIn(
    engine: Engine,
    profile: BuiltInProfile,
    tree: Tree,
    options: SuiteOptions,
    signal: AbortSignal | undefined,
  ): Promise<SuiteOutcome> {
    const { image } = containerPlan(profile);
    const ready = await this.#use.image(engine, image, forImage(options, signal));
    const clock = startClock(options);
    let archive: string | null = null;
    if (profile === 'npm-test') archive = await this.#packages.npm(engine, tree, signal);
    if (profile === 'python-pytest') archive = await this.#packages.pytest(engine, signal);
    const { wall_clock_ms, own } = nextLimit(clock);
    const started = Date.now();
    const { exit, nonce } = await runGuest(engine, this.#site, {
      task: profile,
      wall_clock_ms,
      tree,
      archive,
      signal,
    });
    clock.left_ms -= Date.now() - started;
    const reported = readReport(exit.stdout, nonce);
    const log = reported
      ? exit.stderr
      : `${exit.stderr}\nThe test container ended without a valid report (${exit.reason}, exit code ${exit.code}).\n`;
    const report = reported ?? {
      // The harness was killed or its report was damaged. No names and no counts, so it is never taken as evidence.
      exit_code: exit.reason === 'timeout' ? 124 : NO_REPORT,
      timed_out: exit.reason === 'timeout',
      passed: 0,
      failed: 0,
      skipped: 0,
      failed_tests: [],
    };
    if (report.timed_out && own && options.plan) throw notEnoughTime();
    const site = profile === 'python-pytest' ? this.#site : '';
    const project = unprepared(tree, archive, site);
    const checks = await this.#runCommands(engine, ready, project, options, clock, signal);
    return {
      result: await toSuiteResult(report, log),
      commands: checks.commands,
      // Packages were fetched by another container, before this one started without a network.
      network: 'none',
      image_digest: digestIn(image),
      tool_versions: toolVersions(profile, archive !== null),
      log: `${log}${checks.log}`,
    };
  }

  async #runCustom(
    engine: Engine,
    tree: Tree,
    options: SuiteOptions,
    signal: AbortSignal | undefined,
  ): Promise<SuiteOutcome> {
    const { plan } = options;
    if (!plan?.image || plan.commands.length === 0)
      throw new SandboxError('unsupported_project', 'the policy names no image or no commands');
    const image = await this.#use.image(engine, plan.image, forImage(options, signal));
    const clock = startClock(options);
    const { temp } = await this.#use.start();
    const path = join(temp.path, `prepared-${randomBytes(8).toString('hex')}`);
    try {
      let prepared = unprepared(tree);
      let log = '';
      if (plan.prepare.length > 0) {
        options.on_progress?.('Preparing the project with its own commands.');
        ({ prepared, log } = await this.#prepare(engine, image, plan.prepare, { tree, path, clock, signal }));
      }
      const { commands, log: more } = await this.#runCommands(
        engine,
        image,
        prepared,
        options,
        clock,
        signal,
      );
      const whole = `${log}${more}`;
      return {
        result: await countCommands(commands, whole),
        commands,
        network: 'none',
        image_digest: digestIn(plan.image),
        tool_versions: {
          image: plan.image.slice(0, plan.image.indexOf('@')).slice(-80),
          ...(plan.prepare.length > 0
            ? { packages: 'fetched from public package registries before the tests' }
            : {}),
        },
        log: whole,
      };
    } finally {
      await rm(path, { force: true });
    }
  }

  /** May take as long as all tests and checks together, and does not use up their time. */
  async #prepare(
    engine: Engine,
    image: ReadyImage,
    prepare: readonly string[],
    job: { tree: Tree; path: string; clock: Clock; signal: AbortSignal | undefined },
  ): Promise<{ prepared: Prepared; log: string }> {
    const { tree, path, clock, signal } = job;
    const wall_clock_ms = Math.max(1000, clock.deadline - Date.now());
    const registries = await this.#packages.registries(engine, {
      hosts: ALL_REGISTRY_HOSTS,
      wall_clock_ms,
      signal,
    });
    try {
      const { own, ...limit } = nextLimit(clock);
      const done = await prepareProject(engine, registries, { image, prepare, tree, path, ...limit, signal });
      if (done !== 'too slow') return done;
      throw own
        ? notEnoughTime()
        : new SandboxError(
            'dependencies',
            "the project's own prepare commands took longer than its policy allows",
          );
    } finally {
      await registries.close();
    }
  }

  /** One after the other, each with what the earlier ones left of the time. */
  async #runCommands(
    engine: Engine,
    image: ReadyImage,
    prepared: Prepared,
    { plan }: SuiteOptions,
    clock: Clock,
    signal: AbortSignal | undefined,
  ): Promise<{ commands: CommandOutcome[]; log: string }> {
    const commands: CommandOutcome[] = [];
    let log = '';
    for (const command of plan?.commands ?? []) {
      if (clock.left_ms <= 0) {
        commands.push({ ...command, outcome: 'timeout', exit_code: null, duration_ms: 0 });
        log += `\n$ ${command.run}\nNot started: the time for all tests and checks was used up.\n`;
        continue;
      }
      const { wall_clock_ms, own } = nextLimit(clock);
      const job = { image, prepared, command, wall_clock_ms, signal };
      const { log: output, ...done } = await runCommand(engine, job);
      if (done.outcome === 'timeout' && own) throw notEnoughTime();
      clock.left_ms = done.outcome === 'timeout' ? 0 : clock.left_ms - done.duration_ms;
      commands.push(done);
      log += `\n$ ${command.run}\n${output}\n(${done.outcome}, ${done.duration_ms} ms)\n`;
    }
    return { commands, log };
  }
}

/** What was used, including where packages came from before the tests started. */
function toolVersions(profile: TestProfile, fetched: boolean): Record<string, string> {
  const python = profile === 'python-unittest' || profile === 'python-pytest';
  const versions: Record<string, string> = python ? { python: VERSIONS.python } : { node: VERSIONS.node };
  if (profile === 'python-pytest') versions.pytest = VERSIONS.pytest;
  if (profile === 'npm-test') versions.npm = VERSIONS.npm;
  if (fetched)
    versions.packages = `downloaded from ${python ? 'pypi.org' : 'registry.npmjs.org'} before the tests`;
  return versions;
}

const digestIn = (image: string): string => image.slice(image.indexOf('@') + 1);
