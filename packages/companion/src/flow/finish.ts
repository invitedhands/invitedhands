import { isSaid, PRODUCT, type RepoRef, type Role, sentenceOf } from '@invitedhands/protocol';
import { aboutTheirPlan } from '../background/ready.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import type { OpenChecks } from '../maintainer/open-checks.ts';
import {
  finishCommand,
  isDue,
  linkOf,
  missingText,
  openChecksOf,
  whenYours,
} from '../maintainer/open-checks.ts';
import { plural, safe } from '../terminal.ts';
import { alone as oneAtATime } from './alone.ts';
import { takeJob } from './job.ts';
import { type Wishes, whatToAskFor } from './job-gate.ts';
import type { JobReport } from './open-job.ts';
import { type Person, type Question, yesNo } from './person.ts';
import { runsTests, workerName } from './setup.ts';

/**
 * No volunteer finished the checks of a change, so somebody of the project does it with their own AI. One yes covers as
 * many checks as the question named. The board decides who belongs to the project and whether the time for volunteers is
 * over.
 */

const { bin } = PRODUCT;

export interface Change {
  repository: RepoRef;
  number: number;
}

async function readChecks(ctx: Context, { repository, number }: Change): Promise<OpenChecks | null> {
  const { board } = await ctx.requireIdentity(ctx.requireConfig());
  const list = await ctx.client(board, null).results(repository, null);
  return openChecksOf(list).find((one) => one.number === number) ?? null;
}

/**
 * The board reads a pull request only when somebody asks for work. When no volunteer did since the label was put on, this
 * is the first time, and nothing is handed out yet. Returns why there is nothing, as far as the board says it.
 */
async function haveItRead(ctx: Context, { repository, number }: Change, roles: Role[]): Promise<string[]> {
  const identity = await ctx.requireIdentity(ctx.requireConfig());
  const { reasons } = await ctx.client(identity.board, identity).claim({
    ...{ roles, repositories: [repository], profiles: [] },
    finish: { issue: number, look: true },
  });
  return reasons.filter((reason) => !isSaid(reason, 'nothing_waiting')).map(sentenceOf);
}

const NO_CHECK_OPEN = 'No check of this change is open.';
const LABEL_IS_NEW = 'A label that was put on just now counts after ten minutes at most.';
const TESTS_NEED_A_YES = `The tests are not run here, because you have not allowed that on this computer. To allow it: ${bin} setup`;

function whetherAll(
  ctx: Context,
  { repository }: Change,
  open: OpenChecks,
  here: OpenChecks['missing'],
  costs: boolean,
): Question<'yes' | 'no'> {
  const config = ctx.requireConfig();
  const { max_minutes_per_job: minutes } = config.budget;
  const name = `${repository.owner}/${repository.name}`;
  const worker = workerName(config.adapter);
  // Some may be only for people whom the policy names, and only the service knows who they are.
  const most = open.named || here.includes('final') ? 'up to ' : '';
  const does = `${worker} does ${most}${plural(here.length, 'check')} on your ${costs ? 'account, which costs money' : 'plan'}, at most ${plural(minutes, 'minute')} each.`;
  const sent = 'Each result is sent without another question, and is public under your GitHub name.';
  // Nothing is written on a pull request that was there before.
  const place = open.kind === 'pull_request' ? 'report' : 'pull request';
  const said = `The ${place} says that the project checked this itself.`;
  const tests = open.missing.length > here.length ? [TESTS_NEED_A_YES] : [];
  return {
    facts: [
      '',
      `${name} #${open.number}  ${linkOf(repository, open)}`,
      ...(open.title ? [`  | ${safe(open.title, 200)}`] : []),
      `Still missing: ${missingText(open)}. ${whenYours(open, ctx.deps.now())}`,
      `${does} None of it counts against your weekly limit.`,
      `${sent} ${said}`,
      ...tests,
    ],
    only: [`${does} ${sent} ${said}`],
    ask: `Finish the checks of #${open.number} with your own AI?`,
    choices: yesNo('Yes, do them all', 'Not now'),
  };
}

const nothing = (note: string): JobReport => ({ exit: EXIT.ok, outcome: 'no_job', note });

async function finish(ctx: Context, change: Change, attend: () => Person): Promise<JobReport> {
  const wishes: Wishes = {
    ...{ role: null, issue: null, project: change.repository },
    finish: { issue: change.number },
  };
  const { roles } = await whatToAskFor(ctx, ctx.requireConfig(), wishes, false);
  let open = await readChecks(ctx, change);
  if (!open) {
    const why = await haveItRead(ctx, change, roles);
    open = await readChecks(ctx, change);
    if (!open) return nothing([NO_CHECK_OPEN, ...(why.length > 0 ? why : [LABEL_IS_NEW])].join(' '));
  }
  if (!isDue(open, ctx.deps.now())) return nothing(whenYours(open, ctx.deps.now()));
  const possible = open.missing.filter((check) => roles.includes(check));
  if (possible.length === 0) throw new CliError(EXIT.blocked, TESTS_NEED_A_YES);
  const person = attend();
  const costs = (await aboutTheirPlan(ctx, ctx.requireConfig())) === null;
  if ((await person.choose(whetherAll(ctx, change, open, possible, costs))) !== 'yes')
    return { exit: EXIT.declined, outcome: 'declined', note: 'Nothing was started.' };

  // More can be open by now, or a board that lies says so. This person agreed to these, and each costs them something.
  for (let done = 0; done < possible.length; done++) {
    const report = await takeJob(ctx, wishes, () => person, { agreed: true });
    if (report.outcome === 'no_job') return ended(ctx, change, done, report);
    if (report.outcome !== 'uploaded') return report;
    person.tell(`${plural(done + 1, 'check')} of #${change.number} done.`);
  }
  return ended(ctx, change, possible.length, null);
}

/** What is left is asked for once more, because only the board knows it. */
async function ended(ctx: Context, change: Change, done: number, last: JobReport | null): Promise<JobReport> {
  const left = await readChecks(ctx, change);
  const { owner, name } = change.repository;
  const project = `${owner}/${name}`;
  if (!left)
    return {
      ...{ exit: EXIT.ok, outcome: done > 0 ? 'uploaded' : 'no_job' },
      note:
        done > 0
          ? `No check of this change is open any more. To see how far it is: ${bin} inbox ${project}`
          : NO_CHECK_OPEN,
    };
  const tests = left.missing.includes('test_run') && !runsTests(ctx.requireConfig());
  const others = left.missing.some((check) => check !== 'test_run');
  const more = `You said yes to ${plural(done, 'check')}. To do these as well: ${finishCommand(project, change.number)}`;
  return {
    ...{ exit: done > 0 ? EXIT.ok : EXIT.problem, outcome: done > 0 ? 'uploaded' : 'no_job' },
    note: [
      `Still missing: ${missingText(left)}.`,
      ...(last ? [last.note] : tests && !others ? [] : [more]),
      ...(tests ? [TESTS_NEED_A_YES] : []),
    ].join(' '),
  };
}

/** `attend` is called once everything else is checked, like in `doJob`. */
export const finishChecks = (ctx: Context, change: Change, attend: () => Person): Promise<JobReport> =>
  oneAtATime(ctx, () => finish(ctx, change, attend));
