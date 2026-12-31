import { join } from 'node:path';
import type { TestProfile, Work } from '@invitedhands/protocol';
import { builtInAdapters } from '../adapters/index.ts';
import type { AgentAdapter, Sandbox } from '../contracts.ts';
import { ContainerSandbox } from '../sandbox/container.ts';
import type { JobResult, RunJobOptions } from './job.ts';
import { forgetTrace, writeTrace } from './leftovers.ts';
import { provenBefore, rememberProof } from './proven.ts';
import { standardRecipeDigest } from './recipe.ts';
import { runJob } from './run-job.ts';

export { simulatedRecipeDigest } from './recipe.ts';
export { runJob } from './run-job.ts';

/** What the command line needs, with the folders filled in. */
interface Runner {
  adapters(): Promise<AgentAdapter[]>;
  sandbox(): Promise<Sandbox>;
  profiles(): Promise<TestProfile[]>;
  run(work: Work, options: Omit<RunJobOptions, 'log_dir' | 'rehearse_with'>): Promise<JobResult>;
  /** Removes what the jobs left behind, and the images that were downloaded for them unless they are kept. */
  close(options?: { keep_images: boolean }): Promise<void>;
}

/** `state_dir` is this program's private state folder. */
export function createRunner({ state_dir }: { state_dir: string }): Runner {
  const adapters = builtInAdapters();
  const sandbox = new ContainerSandbox({ note: async (trace) => writeTrace(state_dir, trace) });
  return {
    adapters: async () => adapters,
    sandbox: async () => sandbox,
    profiles: () => provenProfiles(state_dir, sandbox),
    run: (work, options) => runJob(work, { ...options, log_dir: join(state_dir, 'job-logs') }),
    close: async ({ keep_images } = { keep_images: false }) => {
      const left = await sandbox.close({ keep_images });
      if (left) writeTrace(state_dir, left);
      else forgetTrace(state_dir, sandbox.session);
    },
  };
}

async function provenProfiles(state_dir: string, sandbox: ContainerSandbox): Promise<TestProfile[]> {
  const engine = await sandbox.describeEngine();
  const key = `${await standardRecipeDigest()} ${engine}`;
  const known = engine === null ? null : provenBefore(state_dir, key, Date.now());
  if (known) return known;
  const { available, profiles } = await sandbox.probe();
  if (available) rememberProof(state_dir, key, profiles, Date.now());
  return [...profiles];
}
