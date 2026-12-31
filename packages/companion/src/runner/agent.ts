import type { z } from 'zod';
import type { AgentJob, AgentResult, AgentRole } from '../contracts.ts';
import { asText, type Tree } from '../workspace/index.ts';
import { type AbandonCode, Abandoned, type Job } from './job.ts';
import type { Guideline } from './prompt-slots.ts';

/** Everything between a prompt and the raw answer of an agent. */

const OUTCOME: Record<Exclude<AgentResult['outcome'], 'completed'>, [AbandonCode, string]> = {
  failed: ['agent_failed', 'Your assistant did not finish the work'],
  cancelled: ['cancelled', 'The job was stopped'],
  timed_out: ['timed_out', 'Your assistant ran out of time'],
  limit_reached: ['agent_limit_reached', 'Your assistant reached the limit you set for one job'],
  quota_exhausted: ['quota_exhausted', 'Your assistant was stopped because of your plan allowance'],
  signed_out: ['signed_out', 'Your assistant is not signed in'],
  not_usable: ['checks_failed', 'Nothing that your assistant handed in could be used'],
  broke_rules: [
    'agent_broke_rules',
    'Your assistant had more than it should have, so its work was thrown away',
  ],
  refused: ['provider_refused', 'The provider of your assistant does not allow what this job asks for'],
  suspicious: [
    'suspicious_project',
    'Somebody may have tried to trick your assistant with this job. Nothing was sent',
  ],
};

export type Question = Pick<AgentJob, 'prompt' | 'marker' | 'about'>;

/**
 * Starts the assistant once, with everything that the person allows for one job. A failed run is not repeated: a second
 * attempt is the person's decision.
 */
export async function runAgent(
  job: Job,
  role: AgentRole,
  project: Tree,
  question: Question,
  /** Kept back for what comes after the assistant. */
  reserve_ms = 0,
): Promise<AgentResult> {
  const { options, log } = job;
  const adapter = options.adapter!;
  const { max_turns_per_job: max_turns, max_estimated_usd_per_job: max_cost_usd } = options.config.budget;
  await log.section(`prompt for ${adapter.display_name}`, question.prompt);
  if (question.about.kind === 'review' && question.about.second_look)
    await log.section('what it is asked after its review', question.about.second_look.text);
  const left = job.deadline - options.now() - reserve_ms;
  options.onProgress(`${adapter.display_name} is working.`);
  // Set before the start, because a program that fails at once may have used something too.
  job.assistant_started = true;
  const run = adapter.start({
    ...{ role, project, ...question, alone: !options.attended },
    limits: { max_turns, max_cost_usd, wall_clock_ms: Math.max(1000, Math.round(left)) },
  });
  const cancel = (): void => void run.cancel();
  if (options.signal.aborted) cancel();
  options.signal.addEventListener('abort', cancel, { once: true });
  const { asked = [], ...result } = await run.result.finally(() =>
    options.signal.removeEventListener('abort', cancel),
  );
  if (asked.length > 0) await log.section('what it asked our functions', asked.join('\n'));
  await log.section('agent', JSON.stringify(result, null, 2));
  if (result.counted) job.counted = result.counted;
  if (result.outcome !== 'completed') {
    const [code, message] = OUTCOME[result.outcome];
    throw new Abandoned(code, result.error ? `${message}: ${result.error}.` : `${message}.`);
  }
  return result;
}

/** Our own functions take only answers in the right form. Another adapter could pass on something else. */
export function answerOf<T>(form: z.ZodType<T>, { structured }: AgentResult): T {
  const { data } = form.safeParse(structured);
  if (data === undefined) throw new Abandoned('agent_failed', 'The answer was not in the required format.');
  return data;
}

/** What the project itself says about its rules and its dangers, at the agreed commit. */
export async function readGuidelines(job: Job): Promise<Guideline[]> {
  const { guidelines, about } = job.work.task.policy;
  const named = new Set([...guidelines, ...(about?.threat_model ? [about.threat_model] : [])]);
  const missing = [...named, ...(about?.examples ?? [])].filter((path) => !job.source.files.has(path));
  if (missing.length > 0)
    await job.log.section('named in the settings of the project, and not found', missing.join('\n'));
  const found: Guideline[] = [];
  for (const path of named) {
    if (!job.source.files.has(path)) continue;
    const text = asText(await job.source.tree.read(path));
    if (text !== null) found.push({ path, text });
  }
  return found;
}
