import type { Changeset, Finding, Predicate, TestProfile, Work } from '@invitedhands/protocol';
import type { Config } from './config.ts';
import type { AgentAdapter, Sandbox, SuiteOptions } from './contracts.ts';
import type { AbandonCode } from './runner/job.ts';

/**
 * What the commands need from the job runner. The runner is loaded only when a job is about to start, so that
 * every other command works without Docker, an agent or the runner itself.
 */

export type JobResult =
  | {
      outcome: 'finished';
      predicate: Predicate;
      /** Set for an implementer. */
      changeset: Changeset | null;
      /** What a reviewer saw in code that the change does not touch. It never becomes public. */
      for_maintainer?: Finding[];
      local_log_path: string | null;
    }
  | {
      outcome: 'abandoned';
      code?: AbandonCode;
      reason: string;
      local_log_path: string | null;
      /** False when it ended before the assistant did anything. Missing when nobody knows. */
      assistant_started?: boolean;
    };

export interface JobOptions {
  /** Null only for a test run, which starts no agent. */
  adapter: AgentAdapter | null;
  sandbox: Sandbox;
  config: Config;
  now: () => number;
  onProgress: (message: string) => void;
  /** Asks the person before a large image is downloaded. Without it, such an image is refused. */
  confirm_download?: NonNullable<SuiteOptions['confirm_download']>;
  signal: AbortSignal;
  /** True only because a person has just approved this very job. */
  attended: boolean;
  /** From the board. Work done with another setup would not count. */
  approved_recipes: readonly string[];
  /** The number of the person's account at GitHub, which the result names. Simulated people have none. */
  account?: number;
}

export interface RunnerPort {
  adapters(): Promise<AgentAdapter[]>;
  sandbox(): Promise<Sandbox>;
  /** Profiles that can give exact, named results on this device. */
  profiles(): Promise<TestProfile[]>;
  run(work: Work, options: JobOptions): Promise<JobResult>;
  /** Removes what the job left behind, and the images that were downloaded for it unless this person keeps them. */
  close(options?: { keep_images: boolean }): Promise<void>;
}
