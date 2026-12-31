import type { Work } from '@invitedhands/protocol';
import { type BoardClient, BoardError } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { type ExitCode, messageOf } from '../errors.ts';
import type { AbandonCode } from '../runner/job.ts';
import type { JobResult, RunnerPort } from '../runner-port.ts';
import type { HistoryEntry } from '../state/history.ts';
import type { Identity } from '../state/key-store.ts';
import { localTime, safe } from '../terminal.ts';
import { reasonFor } from './alarm.ts';
import { askForImage } from './images.ts';
import type { Person } from './person.ts';
import { possibleRoles } from './setup.ts';
import { stopping, whenStopped } from './stop.ts';

/** A job that this computer holds: what is written down about it, its reservation, its run and its return. */

/** `note` holds only our own words, so it can be passed to a model. Everything else is told to the person. */
export interface JobReport {
  exit: ExitCode;
  outcome: HistoryEntry['outcome'] | 'no_job' | 'unsuitable';
  note: string;
  /** How long to wait when there was no job. */
  retry_after_s?: number;
  /** Why it ended without a result, also in our own words. */
  ended?: { code: AbandonCode | undefined; reason: string };
}

export interface Job {
  ctx: Context;
  person: Person;
  config: Config;
  client: BoardClient;
  identity: Identity;
  work: Work;
  simulated: boolean;
  approved_recipes: readonly string[];
  /** It started by itself, and nobody is there. */
  alone: boolean;
  /** A check in a project of this person that their weekly limit does not count. */
  own: boolean;
  /** One yes covered all checks of a change, so nobody reads a result before it is sent. */
  agreed: boolean;
}

export function record(
  job: Job,
  outcome: HistoryEntry['outcome'],
  detail: string,
  more: Partial<HistoryEntry> = {},
): void {
  const { task, lease } = job.work;
  job.ctx.history.append({
    board: job.client.origin,
    owner: task.repository.owner,
    name: task.repository.name,
    issue: task.issue.number,
    role: lease.role,
    task_id: job.work.task_id,
    outcome,
    detail: safe(detail, 400),
    candidate: job.work.candidate?.digest ?? null,
    minutes: 0,
    simulated: job.simulated,
    log: null,
    ...(task.pull_request ? { checked_commit: task.pull_request.head_commit } : {}),
    ...(task.type === 'plan' ? { plan: true as const } : {}),
    ...(job.alone ? { alone: true as const } : {}),
    ...more,
  });
}

const FREE = 'The job was given back, so someone else can take it.';
const GIVEN_BACK: Partial<Record<NonNullable<ReturnType<typeof reasonFor>>, string>> = {
  whole_unreadable: 'Nobody can read this change as a whole, so the job was given back.',
  tests_do_not_work:
    'The tests of this project did not work here, before anything was changed. The job was given back, and the maintainer can read why.',
};

/** Giving a job back is a courtesy. If it fails, the reservation simply runs out. */
export async function giveBack(job: Job, code?: AbandonCode): Promise<void> {
  const reason = reasonFor(code);
  try {
    await job.client.releaseLease(job.work.lease.id, job.work.lease.fence, reason);
    job.person.tell(reason === undefined ? FREE : (GIVEN_BACK[reason] ?? 'The job was given back.'));
  } catch {
    job.person.tell(
      `The job could not be given back. It becomes free by itself on ${localTime(job.work.lease.expires_at)}.`,
    );
  }
}

/** Whoever gave time and allowance to this wants to know why it ends, and that nobody blames them. */
const PERSON_FIRST =
  'somebody wrote under this issue that they want to do it themselves, and people go first. This does not count against you';

/**
 * Whether the work still counts. The reservation is gone, or the people who run the service stopped everything: going
 * on would only use up the person's allowance. No answer is no reason to stop, because the next one can come.
 */
export async function askForLease({
  client,
  work: { lease },
}: Job): Promise<{ over: string } | { expires: number | null }> {
  try {
    return { expires: await client.renew(lease.id, lease.fence) };
  } catch (error) {
    if (!(error instanceof BoardError)) return { expires: null };
    if (error.says === 'person_goes_first') return { over: PERSON_FIRST };
    if ([403, 404, 409, 410].includes(error.status)) return { over: 'the board ended the reservation' };
    return error.code === 'paused' ? { over: 'the board has paused all work' } : { expires: null };
  }
}

/** A project that is stopped at the service has to be stopped here soon after. */
const ASK_AGAIN_MS = 5 * 60 * 1000;

/** Renews in time. If the board says the reservation is gone, the work is worthless, so stop it. */
function keepLease(job: Job, stop: (why: string) => void): () => void {
  const { lease } = job.work;
  let expires = lease.expires_at;
  let timer: NodeJS.Timeout;
  const plan = (): void => {
    const half = (expires - job.ctx.deps.now()) / 2;
    timer = setTimeout(renew, Math.min(ASK_AGAIN_MS, Math.max(15_000, half)));
    timer.unref();
  };
  const renew = async (): Promise<void> => {
    const answer = await askForLease(job);
    if ('over' in answer) {
      stop(answer.over);
      return;
    }
    expires = answer.expires ?? expires;
    if (job.ctx.deps.now() >= expires) stop('the reservation ran out');
    else plan();
  };
  plan();
  return () => clearTimeout(timer);
}

export async function runJob(job: Job, runner: RunnerPort, adapter: AgentAdapter | null): Promise<JobResult> {
  const { ctx, person } = job;
  // The yes to it is that they review, and that they added a project whose maintainer named them.
  const config: Config =
    job.work.lease.role === 'final' || job.agreed
      ? { ...job.config, roles: [...new Set([...possibleRoles(job.config), job.work.lease.role])] }
      : job.config;
  const { signal, end } = stopping(
    person,
    (stop) => keepLease(job, stop),
    (stop) => whenStopped(ctx, stop, job.alone),
  );
  let refused = false;
  const { account } = job.identity.enrolled ?? {};
  try {
    const result = await runner.run(job.work, {
      ...(account === undefined ? {} : { account }),
      adapter,
      sandbox: await runner.sandbox(),
      config,
      now: ctx.deps.now,
      onProgress: (message) => person.tell(`  ${safe(message, 200)}`),
      confirm_download: askForImage(person, job.config.keep_images, () => {
        refused = true;
      }),
      signal,
      attended: !job.alone,
      approved_recipes: job.approved_recipes,
    });
    return refused && result.outcome === 'abandoned'
      ? { ...result, reason: 'you did not agree to the large download that it needs' }
      : result;
  } catch (error) {
    return { outcome: 'abandoned', reason: messageOf(error), local_log_path: null };
  } finally {
    end();
    await runner.close({ keep_images: job.config.keep_images }).catch(() => undefined);
  }
}
