import {
  type Changeset,
  findSecrets,
  type Plan,
  type Predicate,
  planChangeset,
  planOf,
  planProblems,
  planText,
  URI,
} from '@invitedhands/protocol';
import { readPlan } from '../maintainer/plan-editor.ts';
import { answerOf, readGuidelines, runAgent } from './agent.ts';
import { PlanAnswerSchema } from './answers.ts';
import { Abandoned, type Job, predicateFor, requireSmall } from './job.ts';
import { newMarker } from './marker.ts';
import { buildPlannerPrompt } from './plan-prompts.ts';
import { publicText } from './public-text.ts';

/**
 * Suggests how to split an issue. The assistant only reads the project, and its answer becomes the change. Whoever
 * hands in a plan hears at once what is wrong with it, so it is asked only once.
 */
export async function writePlan(job: Job): Promise<{ predicate: Predicate; changeset: Changeset }> {
  const { work, source } = job;
  const before = work.candidate && planOf(work.candidate.changeset);
  const marker = newMarker();
  const prompt = buildPlannerPrompt(work, await readGuidelines(job), {
    files: source.files.keys(),
    earlier: before && planText(before),
    marker,
  });
  const about = { kind: 'plan', policy: work.task.policy } as const;
  const result = await runAgent(job, 'planner', source.tree, { prompt, marker, about });
  const answer = answerOf(PlanAnswerSchema, result);
  if (answer.give_up_reason) {
    const why = publicText(answer.give_up_reason, 400);
    throw new Abandoned('gave_up', `Your assistant suggested no split and gave this reason: ${why}`);
  }
  const plan = usable(answer.plan, job);
  const changeset = await planChangeset(plan, work.task.baseline.commit);
  requireSmall(changeset);
  return {
    changeset,
    predicate: predicateFor(job, result, {
      verdict: 'pass',
      issue_reproduced: 'not_applicable',
      findings: [],
      test_run: null,
      summary: `A suggestion with ${plan.parts.length} parts. ${plan.summary}`,
    }),
  };
}

/** The same rules that decide when a plan is handed in, and that nothing in it looks like a password. */
function usable(given: unknown, { work }: Job): Plan {
  const plan = typeof given === 'object' && given !== null ? readPlan({ ...given, schema: URI.plan }) : [];
  const problems = Array.isArray(plan)
    ? ['it is not a plan in the required form']
    : [
        ...planProblems(plan, work.task.policy),
        ...findSecrets(planText(plan)).map((name) => `it seems to hold a secret (${name})`),
      ];
  if (Array.isArray(plan) || problems.length > 0)
    throw new Abandoned(
      'checks_failed',
      `The suggested split cannot be used: ${publicText(problems.join('; '), 500)}.`,
    );
  return plan;
}
