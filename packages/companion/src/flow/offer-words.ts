import {
  changesetStats,
  PLATFORM_LIMITS,
  plannedCommands,
  planOf,
  type Role,
  securityReviewers,
  type Work,
} from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { AgentAdapter } from '../contracts.ts';
import { DEFAULT_MINUTES } from '../policy/describe.ts';
import { nameInRow } from '../repositories.ts';
import { IMAGE_LIMITS, inGB } from '../sandbox/image-limits.ts';
import { pullRequestLink } from '../state/history.ts';
import { fullText, plural, safe } from '../terminal.ts';
import { roleText, runsTests } from './setup.ts';

/** What a person reads about a job before they say yes to it. */

export const SPENDING: Record<AgentAdapter['support']['spend_stop'], string> = {
  provider_enforced: 'your provider stops it at its own limit',
  client_estimate: 'an estimate made by the assistant, not a billing limit; it can overshoot',
  time_only: 'this assistant has no spending limit, only the time limit applies',
};

const resultOf = (task: Work['task']): string => {
  if (task.pull_request) return 'a public report for the maintainers, who asked for this check';
  if (task.type === 'plan')
    return 'a public suggestion for the maintainers, who asked for it and decide about every part';
  if (task.policy.submission.mode === 'preview')
    return 'the project only wants a preview, so it becomes no pull request';
  return 'may lead to a pull request';
};

/** The commit is fixed. What its author pushes later is not part of the job. */
function describeSubject({ task, candidate, lease }: Work): string[] {
  const { repository, issue, pull_request: pull } = task;
  if (!pull)
    return [
      `Issue: #${issue.number}  https://github.com/${repository.owner}/${repository.name}/issues/${issue.number}`,
      ...(task.type === 'plan'
        ? [
            lease.role !== 'implementer'
              ? 'It is too large for one change. Somebody suggested how to split it, and you check that. Nothing is built yet.'
              : candidate
                ? 'It is too large for one change. You suggested how to split it, and those who read it want something changed.'
                : 'It is too large for one change. You suggest how to split it. Nothing is built yet.',
          ]
        : []),
    ];
  return [
    `Pull request: #${issue.number}  ${pullRequestLink(repository, issue.number)}`,
    `Commit: ${pull.head_commit}`,
    'This pull request already exists. You check it, you do not change it.',
  ];
}

const quoted = (text: string): string[] => fullText(text, '  | ').split('\n');

/**
 * What a maintainer brings, before anybody agrees to it. Only the two roles that run code meet these commands. The size of
 * the image is known only once its registry was asked, so it is named when the download starts.
 */
function describeCommands({ task: { policy, type }, lease }: Work, config: Config): string[] {
  const { budget } = config;
  const { test_plan: plan } = policy;
  // An author tests their own change only when they chose to run tests at all.
  const runs = lease.role === 'test_run' || (lease.role === 'implementer' && runsTests(config));
  if (!plan || type === 'plan' || !runs) return [];
  const minutes = 3 * (plan.timeout_minutes ?? DEFAULT_MINUTES);
  return [
    'This project brings its own commands. They run only in the isolated container, without a network:',
    ...plannedCommands(policy).flatMap(({ run }) => quoted(run)),
    ...(plan.prepare?.length
      ? [
          'Before that, these fetch packages. They reach only the public websites for packages:',
          ...plan.prepare.flatMap(quoted),
        ]
      : []),
    `They run up to three times, which can take ${minutes} minutes${plan.prepare?.length ? ', and fetching packages comes on top' : ''}.${
      minutes > budget.max_minutes_per_job
        ? ` Your own limit is ${plural(budget.max_minutes_per_job, 'minute')}. If that is not enough, the job ends without a result.`
        : ''
    }`,
    ...(plan.image
      ? [
          `They need the image ${plan.image.replace(/@.*$/, '')}. If this computer does not have it, it is downloaded. Above ${inGB(IMAGE_LIMITS.ask_bytes)} you are asked first, and above ${inGB(IMAGE_LIMITS.download_bytes)} it is refused.`,
        ]
      : []),
  ];
}

/** The same texts that `runner/prompts.ts` hands to the assistant. */
function describeInstructions({ task, lease }: Work): string[] {
  const { instructions } = task.policy;
  if (!instructions || lease.role === 'test_run') return [];
  const own =
    lease.role !== 'implementer'
      ? instructions.reviews
      : task.type === 'pull_request' || task.type === 'plan'
        ? undefined
        : instructions[task.type];
  const text = [instructions.general, own].filter((part) => part).join('\n');
  if (text === '') return [];
  return [
    'The maintainers wrote down how they want the work done. Your assistant gets this:',
    ...quoted(text),
  ];
}

/** How much there is to do, or how much there is to read. */
function describeSize({ task, candidate, lease }: Work): string {
  const plan = task.type === 'plan' && candidate ? planOf(candidate.changeset) : null;
  if (plan)
    return `${lease.role === 'implementer' ? 'So far' : 'To check'}: a plan with ${plural(plan.parts.length, 'part')}`;
  if (task.type === 'plan') return `Size limit: ${PLATFORM_LIMITS.maxPlanParts} parts`;
  if (!candidate)
    return `Size limit: ${task.policy.changes.max_files} files, ${task.policy.changes.max_diff_lines} changed lines`;
  const { files, lines } = changesetStats(candidate.changeset);
  return `To check: ${plural(files, 'file')}, ${lines} changed lines`;
}

/** Beside the work of an assistant. Whoever only runs tests knows that. */
const testsRunHere = ({ type }: Work['task'], role: Role, config: Config): boolean =>
  role === 'implementer' && type !== 'plan' && runsTests(config);

/** What comes to this computer, what is run here, and what is left of it. */
function describeCopy({ task, lease }: Work, config: Config): string {
  if (lease.role === 'test_run')
    return 'The project runs only inside the isolated container, never directly on this computer. Everything that is downloaded for it is removed after the job.';
  const tested = testsRunHere(task, lease.role, config);
  return `Your assistant works on a temporary copy of the project, which is deleted after the job. ${
    tested
      ? 'Its tests run only inside the isolated container, never directly on this computer.'
      : 'Nothing of the project is run on this computer.'
  }`;
}

const HAPPENS: Record<Role, string> = {
  implementer: 'writes a change and explains it. You read it before it is sent.',
  correctness: 'reads the change and says whether it is right. You do not need to know how to program.',
  security: 'reads the change and looks for risks. You do not need to know how to program.',
  test_run: 'runs the tests and counts what passes.',
  final:
    'has the last look at a change that all others have passed. The maintainer named you for this. You do not need to know how to program.',
};
/** Large work that is only being split. */
const PLAN_HAPPENS: Record<Role, string> = {
  ...HAPPENS,
  implementer:
    'reads the project and suggests the parts, their order and what has to be decided first. You read it before it is sent.',
  correctness:
    'reads the suggested parts and looks for gaps and a wrong order. You do not need to know how to program.',
  security:
    'reads the suggested parts and looks for risks and for what the whole is really for. You do not need to know how to program.',
};

/** The security review of a project that says who may do it. */
const isOnlyForNamed = ({ policy, type }: Work['task']): boolean =>
  securityReviewers(policy, type === 'plan') !== null;

/** `paid`: with an API key, each job costs money instead of a part of a plan. */
function describeWorker({ task, lease }: Work, agent: AgentAdapter | null, paid: boolean): string {
  const by = agent
    ? `${agent.display_name}, with your own ${paid ? 'API key, so it costs money' : 'account'}`
    : 'this program, in an isolated container. No assistant is started';
  const named =
    lease.role === 'security' && isOnlyForNamed(task) ? ' The maintainer named you for this.' : '';
  return `Done by: ${by}. It ${(task.type === 'plan' ? PLAN_HAPPENS : HAPPENS)[lease.role]}${named}`;
}

/** A version that was sent back is repaired by whoever is there, so mostly somebody else wrote it. */
const repairs = ({ task, lease, candidate }: Work): boolean =>
  lease.role === 'implementer' && candidate !== null && task.type !== 'plan';

/** The whole offer, in the same words at a terminal, on a page and in a form. */
export function describeOffer(
  work: Work,
  config: Config,
  adapter: AgentAdapter | null,
  { now, paid }: { now: number; paid: boolean },
): string[] {
  const { task, lease } = work;
  const { budget } = config;
  const usd = budget.max_estimated_usd_per_job;
  const agent = lease.role === 'test_run' ? null : adapter;
  return [
    `Project: ${task.repository.owner}/${task.repository.name}`,
    ...describeSubject(work),
    'Title, written by someone else:',
    `  | ${safe(task.untrusted.title, 500)}`,
    `Your part: ${repairs(work) ? 'fix a change that reviewers sent back' : roleText(lease.role, task.type === 'plan')}${work.revision > 0 ? ` (round ${work.revision + 1})` : ''}`,
    `${describeSize(work)}. Result: ${resultOf(task)}`,
    '',
    describeWorker(work, agent, paid),
    `Most time: ${plural(budget.max_minutes_per_job, 'minute')}, then it is stopped.${agent ? ` Most steps of the assistant: ${budget.max_turns_per_job}` : ''}`,
    ...(agent
      ? [
          `Most money: ${usd === null ? 'no estimate limit is set' : `about ${usd} US dollars`}; ${SPENDING[agent.support.spend_stop]}`,
          `Your provider (${agent.provider}) receives the ${task.pull_request ? 'pull request' : 'issue'} text and code of this public project.`,
        ]
      : []),
    describeCopy(work, config),
    ...describeCommands(work, config),
    ...describeInstructions(work),
    'You see the result first, and are asked again before it is sent.',
    `The offer is kept for you for ${plural(Math.max(1, Math.floor((lease.expires_at - now) / 60_000)), 'minute')}. If you say no, ${lease.role === 'final' || (lease.role === 'security' && isOnlyForNamed(task)) ? 'it waits for you and for whoever else the project named' : 'it goes to someone else and may not be offered to you again'}.`,
  ];
}

/** What, how much, and at whose cost: three rows of a form. */
export function describeInRows(
  work: Work,
  config: Config,
  adapter: AgentAdapter | null,
  paid: boolean,
): string[] {
  const { task, lease, candidate } = work;
  const isPlan = task.type === 'plan';
  const lines = candidate && !isPlan ? changesetStats(candidate.changeset).lines : null;
  const agent = lease.role === 'test_run' ? null : adapter;
  const about = [
    `For ${nameInRow(task.repository)}: ${repairs(work) ? 'fix a change' : roleText(lease.role, isPlan)}${lines === null ? '' : `, ${plural(lines, 'line')}`}. At most ${plural(config.budget.max_minutes_per_job, 'minute')}.`,
    !agent
      ? 'It uses no AI. The tests run only in a closed container.'
      : `${paid ? 'It costs money, with your API key.' : 'It uses your AI plan.'} ${PROVIDER[agent.provider] ?? 'Its provider'} gets the public code.`,
    ...(testsRunHere(task, lease.role, config)
      ? ['Tests of the project run here, in a closed container.']
      : []),
  ];
  // One paragraph, because it has three rows at most.
  return [about.join(' ')];
}
const PROVIDER: Readonly<Record<string, string>> = {
  ...{ anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', github: 'GitHub' },
};
