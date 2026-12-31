import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { TestProfile } from '@invitedhands/protocol';
import type { SuiteOutcome } from '../../src/contracts.ts';
import { simulatedRecipeDigest } from '../../src/runner/index.ts';
import type { RunJobOptions } from '../../src/runner/job.ts';
import type { ContainerSandbox } from '../../src/sandbox/index.ts';
import { memory, NOW, type plainRepo, tempDir, testConfig } from './helpers.ts';

/** Shared by the `*.docker.ts` files. */

export type Files = Record<string, string>;

export const runner =
  (sandbox: ContainerSandbox) =>
  (files: Files, profile: TestProfile = 'node-test', wall_clock_ms = 30_000): Promise<SuiteOutcome> =>
    sandbox.run(profile, memory(files), { wall_clock_ms });

export const docker = (...args: string[]): string => execFileSync('docker', args).toString().trim();

/** For a whole job with real containers, by somebody who sits at their computer. Without an agent it can only run tests. */
export const wholeJob = async (
  t: TestContext,
  sandbox: ContainerSandbox,
  repo: ReturnType<typeof plainRepo>,
): Promise<RunJobOptions> => ({
  adapter: null,
  sandbox,
  config: testConfig(),
  now: () => NOW,
  onProgress: () => {},
  signal: new AbortController().signal,
  attended: true,
  approved_recipes: [await simulatedRecipeDigest()],
  log_dir: join(tempDir(t), 'logs'),
  rehearse_with: repo.url,
});

/** A hostile or ordinary test file with the usual modules at hand. */
export const nodeTest = (body: string): string => `import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import cp from 'node:child_process';
import dns from 'node:dns/promises';
${body}
`;

/** Other test files start containers at the same time, so only the names tell whose they are. */
export const containersOf = ({ session }: ContainerSandbox): string[] =>
  docker('ps', '--all', `--filter=name=${session}`, '--format={{.Names}}').split('\n').filter(Boolean);

/** alpine:3.22, about 4 MB. A shell, `tar` and little else: neither Node nor Python. */
export const ALPINE =
  'docker.io/library/alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f';

interface CustomRun {
  files?: Files;
  image?: string;
  prepare?: string[];
  /** For all commands together. */
  command_ms?: number;
  wall_clock_ms?: number;
}

/** Runs a maintainer's own commands. */
export const customRunner =
  (sandbox: ContainerSandbox) =>
  (commands: string[], custom: CustomRun = {}): Promise<SuiteOutcome> => {
    const { files = { 'a.txt': 'here\n' }, image = ALPINE, prepare = [] } = custom;
    const { command_ms = 20_000, wall_clock_ms = 25_000 } = custom;
    const planned = commands.map((run) => ({ kind: 'test' as const, run }));
    return sandbox.run('custom', memory(files), {
      wall_clock_ms,
      plan: { image, prepare, commands: planned, command_ms },
    });
  };

export const outcomes = ({ commands }: SuiteOutcome): string[] => commands.map(({ outcome }) => outcome);
