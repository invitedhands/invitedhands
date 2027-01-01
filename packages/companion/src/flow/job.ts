import { type ClaimRequest, needsPerson } from '@invitedhands/protocol';
import type { BoardClient } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { isNameTaken, keepNumbers, nameTaken, SOME_NAME_TAKEN } from '../names.ts';
import { offerProblem, resultProblem } from '../offer.ts';
import { followRecord } from '../record/look.ts';
import { isIgnored } from '../repositories.ts';
import type { JobResult, RunnerPort } from '../runner-port.ts';
import type { HistoryEntry } from '../state/history.ts';
import { safe } from '../terminal.ts';
import { takeCare } from './alarm.ts';
import { alone as oneAtATime } from './alone.ts';
import { type Claimed, claim, noJob, nothingLeft, toAllowThat, waitsForOthers } from './claim.ts';
import {
  ANY_JOB,
  namedFirst,
  othersFirst,
  requirePossible,
  SAID_NO,
  usableAdapter,
  type Wanted,
  type Wishes,
  whatToAskFor,
} from './job-gate.ts';
import { isOwn, isOwnNamed, MOST_OWN, ownOnTop, whyUninvited } from './last-look.ts';
import { describeInRows, describeOffer } from './offer-words.ts';
import { askForLease, giveBack, type Job, type JobReport, record, runJob } from './open-job.ts';
import { nobody, type Person, yesNo } from './person.ts';
import { NOT_SENT, sendResult } from './send-result.ts';
import { coversPlans, runsTests } from './setup.ts';
import { whyStopped } from './stop.ts';

/**
 * One job from the offer to the result. While somebody is there, two separate answers decide: the first lets it start,
 * the second lets the result leave this computer. Both come from `Person`, never from an option, a setting or a message
 * of a model. A job that starts by itself asks neither. It needs the one yes that the person gave beforehand, which is
 * looked at again before each of these two steps.
 */

/** `agreed`: somebody is there and has said yes to all checks of a change at once. */
export async function takeJob(
  ctx: Context,
  wishes: Wishes,
  attend: () => Person,
  { alone = false, agreed = false } = {},
): Promise<JobReport> {
  // First, because it can stop everything.
  await followRecord(ctx);
  const config = ctx.requireConfig();
  await requirePossible(ctx, config, alone);
  // What keeps somebody from more work for others keeps them from no check in their own project.
  const named = alone ? null : namedFirst(ctx, config, wishes);
  const others = (): Promise<Wanted> => whatToAskFor(ctx, config, wishes, alone);
  const instead = named && (await othersFirst(ctx, config, wishes, named));
  const wanted = instead ?? named ?? (await others());
  const identity = await ctx.requireIdentity(config);
  // Last of the checks, so that everything else can be explained when nobody is there too.
  const person = attend();
  const runner = await ctx.deps.runner();
  let adapter = await usableAdapter(runner, config, wanted.roles);
  const client = ctx.client(identity.board, identity);
  const info = await client.info();
  if (!info.accepting_work) {
    const note = 'The board has paused all work. Nothing was asked for.';
    person.tell(note);
    return { exit: EXIT.ok, outcome: 'no_job', note };
  }
  const asking = { config, client, person, runner, wishes, alone, agreed };
  if (instead) person.tell(AFTER_A_NO);
  let claimed = await askFor(asking, wanted, adapter);
  if (named && !claimed.answer.work) {
    const second = instead ? named : await others();
    const other = await usableAdapter(runner, config, second.roles);
    const answered = await askFor(asking, second, other);
    // Why there is nothing else says more than that no check of their own waits.
    if (answered.answer.work || !instead) [claimed, adapter] = [answered, other];
  }
  const { work } = claimed.answer;
  if (!work) {
    if (agreed) return nothingLeft(claimed);
    // Only for somebody who is there, and who did not ask for one kind of job or one issue.
    const look = !alone && wishes.role === null && wishes.issue === null;
    const waits = look ? await waitsForOthers(client, claimed, (repo) => isIgnored(config, repo)) : null;
    // Claude Code says so to every program that a plugin starts.
    const plugin = Boolean(ctx.deps.env.CLAUDE_PLUGIN_ROOT);
    return noJob(person, claimed, waits && `${waits} ${toAllowThat(plugin)}`);
  }
  const { login } = identity.enrolled;
  const job: Job = {
    ...{ ctx, person, config, client, identity, work, alone, agreed },
    simulated: info.simulated || identity.enrolled.standing === 'simulated',
    approved_recipes: info.approved_recipes,
    // Somebody who said yes to one change knows what it costs. By itself, only their own projects go beyond the limit.
    own:
      agreed ||
      (alone && !ownOnTop(config)
        ? false
        : wishes.finish && alone
          ? isOwn(login, work.task.repository)
          : isOwnNamed(work, login)),
  };
  const unsuitable = await refuseOffer(job, claimed.request);
  if (unsuitable) return unsuitable;
  if (!alone && !agreed && !(await askToStart(job, adapter)))
    return { exit: EXIT.declined, outcome: 'declined', note: 'The person said no. Nothing was started.' };
  return begin(job, runner, adapter);
}

interface Asking {
  config: Config;
  client: BoardClient;
  person: Person;
  runner: RunnerPort;
  wishes: Wishes;
  alone: boolean;
  agreed: boolean;
}

async function askFor(
  { config, client, person, runner, wishes, alone, agreed }: Asking,
  wanted: Wanted,
  adapter: AgentAdapter | null,
): Promise<Claimed> {
  const { only_named } = wanted;
  // Asking for them starts the container program, which nobody else needs.
  const profiles = runsTests(config) && !alone && only_named !== 'first' ? await runner.profiles() : [];
  const asked = requestFor(config, wishes, wanted, { alone, profiles, provider: adapter?.provider });
  // Somebody who names a project on the way wants that one.
  const wherever =
    !only_named && wishes.project === null && (alone ? config.any_project : config.wherever === true);
  if (only_named === 'week_done') person.tell(ONLY_OWN);
  if (only_named === 'first')
    person.tell(`Looking first whether a check waits for you in: ${namesOf(asked)}.`);
  else if (!agreed) person.tell(whereItAsks(asked, wherever));
  return claim(client, asked, wherever);
}

const AFTER_A_NO =
  'You said no to a check of your own a short time ago, so for an hour everything else comes first.';
const ONLY_OWN =
  'The jobs for this week are done. In your own projects, the checks that your policy gives to you do not count, so only those are left.';

function requestFor(
  config: Config,
  { issue, finish }: Wishes,
  { roles, repositories, only_named }: Wanted,
  {
    alone,
    profiles,
    provider,
  }: Pick<ClaimRequest, 'profiles'> & { alone: boolean; provider?: string | undefined },
): ClaimRequest {
  return {
    roles: issue === null ? roles : ['implementer'],
    ...{ repositories, profiles },
    // So that nothing is offered that only a person can finish.
    ...(alone ? { alone: true } : {}),
    ...(finish ? { finish } : {}),
    ...(only_named ? { named: true } : {}),
    ...(issue === null ? {} : { issue }),
    // So that the second reviewer of a change can be the AI of another company.
    ...(provider === undefined ? {} : { provider }),
    // Only for whoever said yes to it and has limits that are large enough. Nobody else is offered a plan to write.
    ...(config.write_plans && coversPlans(config.budget) && roles.includes('implementer')
      ? { plans: true }
      : {}),
  };
}

const namesOf = ({ repositories }: Pick<ClaimRequest, 'repositories'>): string =>
  repositories.map(({ owner, name }) => `${owner}/${name}`).join(', ');

function whereItAsks({ repositories }: ClaimRequest, wherever: boolean): string {
  if (repositories.length === 0) return 'Asking for one job, wherever help is needed.';
  return `Asking for one job in: ${namesOf({ repositories })}${wherever ? '. If nothing waits there, wherever help is needed' : ''}`;
}

const NOT_COMPARED =
  'GitHub could not be asked whether the project wants this, so please look there before you say yes.';

/** Null when the offer is what was asked for, and may be done here. */
async function refuseOffer(job: Job, request: ClaimRequest): Promise<JobReport | null> {
  const { ctx, person, work, config } = job;
  const { login } = job.identity.enrolled!;
  // Also while somebody is there, who may not see what is wrong. That the service calls it a simulation changes nothing.
  let unanswered = false;
  const atGitHub = async (): Promise<string | null> => {
    if (job.alone && needsPerson(work.task.policy, [])) return 'this project wants a person to sign';
    const { whyNotAtGitHub } = await import('../background/compare.ts');
    const difference = await whyNotAtGitHub(ctx.deps.fetch, work.task);
    unanswered = difference?.differs === false;
    if (!unanswered || job.alone || job.agreed) return difference?.why ?? null;
    person.tell(NOT_COMPARED);
    return null;
  };
  const { repository } = work.task;
  const wrong = (await offerProblem(work, request, ctx.deps.now())) ?? whyUninvited(work, request, login);
  if (!wrong && !isIgnored(config, repository)) keepNumbers(ctx, [repository]);
  if (!wrong && isNameTaken(ctx.requireConfig(), repository)) return refuseName(job);
  const problem = wrong ?? (await atGitHub());
  if (!problem && !isIgnored(config, repository)) return null;
  person.tell(
    problem ? `The offer was refused, because ${problem}.` : 'The offer was for a project you ignore.',
  );
  record(job, 'declined', problem ?? 'ignored project');
  await giveBack(job);
  return {
    exit: problem ? EXIT.network : EXIT.ok,
    outcome: 'unsuitable',
    note: `The offer was given back${problem ? `, because ${problem}` : ''}. Nothing was started.`,
    ...(unanswered ? { ended: { code: 'source_unavailable', reason: problem! } } : {}),
  };
}

/** Somebody else has the name of a project that the person chose. */
async function refuseName(job: Job): Promise<JobReport> {
  job.person.tell(nameTaken(job.work.task.repository), 'The offer was given back. Nothing was started.');
  record(job, 'declined', 'the name belongs to another project now');
  await giveBack(job);
  return { exit: EXIT.ok, outcome: 'unsuitable', note: SOME_NAME_TAKEN };
}

async function askToStart(job: Job, adapter: AgentAdapter | null): Promise<boolean> {
  const { ctx, person, work, config, simulated } = job;
  let agreed = false;
  try {
    const paid = (await adapter?.authStatus())?.method === 'api_key';
    const offer = [
      ...describeOffer(work, config, adapter, { now: ctx.deps.now(), paid }),
      ...(job.own ? ['It is your own project, so this does not count against your weekly limit.'] : []),
      ...(simulated ? ['', 'This board is a simulation. Nothing done here reaches a maintainer.'] : []),
    ];
    const answered = await person.choose({
      facts: [
        ...['', 'One job is offered to you. Nothing has started.', ''],
        ...offer.map((line) => line && `  ${line}`),
        '',
      ],
      brief: describeInRows(work, config, adapter, paid),
      more: offer,
      ask: 'Do this job now?',
      choices: yesNo('Yes, start', 'Skip'),
    });
    agreed = answered === 'yes';
  } finally {
    // Also when the question failed: only an explicit yes lets anything start.
    if (!agreed) {
      record(job, 'declined', SAID_NO);
      await giveBack(job);
    }
  }
  return agreed;
}

/** Only after a yes, given just now or beforehand. */
async function begin(job: Job, runner: RunnerPort, adapter: AgentAdapter | null): Promise<JobReport> {
  const { ctx, person, work, config } = job;
  // The question may have been open for a long time.
  const answer = await askForLease(job);
  const barred = whyStopped(ctx, job.alone) ?? ('over' in answer ? answer.over : null);
  if (barred !== null) {
    record(job, 'declined', barred);
    await giveBack(job);
    throw new CliError(EXIT.blocked, `In the meantime ${barred}. Nothing was started.`);
  }
  const counted = job.own
    ? ctx.history.tryStart(MOST_OWN, 'own')
    : ctx.history.tryStart(config.budget.max_jobs_per_week);
  if (!counted) {
    await giveBack(job);
    throw new CliError(EXIT.blocked, 'Your weekly limit was reached in the meantime. Nothing was started.');
  }

  record(job, 'started', 'this program was closed, or the computer was switched off');
  const started = ctx.deps.now();
  person.tell('', `Started. ${person.howToStop}`);
  const result = await runJob(job, runner, adapter);
  const minutes = Math.round((ctx.deps.now() - started) / 6000) / 10;
  const stopped = { minutes, log: result.local_log_path };
  if (result.outcome === 'abandoned') return endedWithout(job, result, stopped);
  const mismatch = await resultProblem(work, result);
  if (mismatch) {
    record(job, 'stopped', mismatch, stopped);
    person.tell('', `The result was thrown away, because ${mismatch}. ${NOT_SENT}`);
    await giveBack(job);
    return { exit: EXIT.problem, outcome: 'stopped', note: `The result was not usable. ${NOT_SENT}` };
  }
  return sendResult(job, result, minutes);
}

/** The limit counts starts, and the computer did work, so this is not hidden. */
const PLAN_UNUSED = 'Nothing of your AI plan was used. The job still counts toward your weekly limit.';

/** It gave no result. The person reads why, and what of their plan was used. */
async function endedWithout(
  job: Job,
  result: Extract<JobResult, { outcome: 'abandoned' }>,
  stopped: Partial<HistoryEntry>,
): Promise<JobReport> {
  const { ctx, person, work } = job;
  const unused = !result.assistant_started && work.lease.role !== 'test_run';
  record(job, 'stopped', result.reason, { ...stopped, ...(unused ? { assistant_started: false } : {}) });
  person.tell(
    '',
    `The job ended without a result: ${safe(result.reason, 300)}`,
    ...(unused ? [PLAN_UNUSED] : []),
    NOT_SENT,
    ...(result.local_log_path ? [`Log on this computer: ${result.local_log_path}`] : []),
  );
  // Before the service is asked, or an alarm would be forgotten when the computer goes off meanwhile.
  const care = takeCare(ctx, work.task.repository, result.code);
  await giveBack(job, result.code);
  person.tell(...care);
  return {
    exit: EXIT.problem,
    outcome: 'stopped',
    note: `The job ended without a result. ${unused ? `${PLAN_UNUSED} ` : ''}${NOT_SENT}`,
    ended: { code: result.code, reason: safe(result.reason, 300) },
  };
}

/** `attend` is called once everything else is checked. It says who answers, or throws when nobody can. */
export const doJob = (ctx: Context, wishes: Wishes, attend: () => Person): Promise<JobReport> =>
  oneAtATime(ctx, () => takeJob(ctx, wishes, attend));

/** Without anybody there, and only after the one yes for that. Whatever would be a question gets a no. */
export const doJobAlone = (ctx: Context, wishes: Wishes = ANY_JOB): Promise<JobReport> =>
  oneAtATime(ctx, () => takeJob(ctx, wishes, () => nobody(ctx), { alone: true }));
