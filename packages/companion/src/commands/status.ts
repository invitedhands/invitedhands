import { PRODUCT } from '@invitedhands/protocol';
import { openedForOthers, stateOfHelp } from '../background/state.ts';
import type { Command } from '../command.ts';
import { commitmentProgress, noticeConditions, viewConditions, WAIVED } from '../conditions.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { Cancelled, CliError, EXIT, type ExitCode } from '../errors.ts';
import { alarmText, resume as unpause } from '../flow/alarm.ts';
import { isForgotten, NOT_KNOWN } from '../flow/connect.ts';
import {
  type ChangeNow,
  changesNow,
  checkedChanges,
  checkedLine,
  checkedPullRequests,
  monthLine,
} from '../flow/how-it-goes.ts';
import { keptNow } from '../flow/images.ts';
import { type Job, jobsWithEnd, STATE_TEXT, waitsFor } from '../flow/outcomes.ts';
import { lookAfterObjections, toldInTerminal } from '../flow/passed-over.ts';
import {
  coversPlans,
  limitedBy,
  needsAssistant,
  partsText,
  roleText,
  runsTests,
  saidYes,
  setupGap,
  whomText,
  workerName,
} from '../flow/setup.ts';
import { pauseAll, untilOver } from '../flow/stop.ts';
import { deleteLogs, logLines } from '../flow/work-log.ts';
import { takenNames } from '../names.ts';
import { aboutThisVersion } from '../program/here.ts';
import { versionAndSystem } from '../program/own.ts';
import { aboutRecord } from '../record/lines.ts';
import { followRecord } from '../record/look.ts';
import { isChosen } from '../repositories.ts';
import { linkOf, pullRequestLink, subjectOf } from '../state/history.ts';
import type { Identity } from '../state/key-store.ts';
import { NOBODY_ASKS } from '../strangers.ts';
import { fullText, localDay, localTime, plural, safe, table } from '../terminal.ts';
import { quietLine, warningLines } from '../watch/lines.ts';
import { tryRepositories } from './projects.ts';

const { bin } = PRODUCT;

/** The first line: whether something can start at all. `gap`: what is missing for that. */
function whetherReady(ctx: Context, config: Config, gap: string | null): string {
  if (config.paused)
    return `${alarmText(ctx) ?? 'You stopped everything.'} Nothing can start. To continue: ${bin} resume`;
  if (gap !== null) return `Not ready yet. ${gap}`;
  return saidYes(config)
    ? 'Ready. This computer helps by itself.'
    : 'Ready. Nothing starts without your yes.';
}

function connectionLine(ctx: Context, config: Config, identity: Identity | null): string {
  if (identity?.enrolled) return `Connected: to ${identity.board} as ${identity.enrolled.login}`;
  return (config.board ?? ctx.usualBoard) === null
    ? 'Connected: no'
    : `Connected: no. To connect: ${bin} connect`;
}

async function choiceLines(ctx: Context, config: Config): Promise<string[]> {
  const { roles, budget } = config;
  const works = needsAssistant(roles);
  const kept = await keptNow(ctx, config);
  const limited = limitedBy(config);
  return [
    `Your part: ${partsText(roles, config.write_plans) || 'not chosen yet'}`,
    `Helps: ${whomText(config)}`,
    ...takenNames(config),
    `Done by: ${works || roles.length === 0 ? workerName(config.adapter) : 'this program, in an isolated container. No assistant is needed'}`,
    ...(works
      ? [
          `Runs tests on this computer: ${runsTests(config) ? 'yes, in an isolated container' : 'no, nothing of a project is run here'}`,
        ]
      : []),
    ...(config.read_in_chat
      ? [
          `Finished changes are shown in the chat of your assistant. To turn that off: ${bin} read-in-chat off`,
        ]
      : []),
    ...(config.keep_images
      ? [
          `Kept for tests: ${kept ?? 'unknown, because the container program does not answer'}. To change that: ${bin} setup`,
        ]
      : []),
    ...(limited ? [`${limited} To change that: ${bin} setup`] : []),
    ...(config.write_plans && !coversPlans(budget)
      ? [
          `You are not asked to split large work, because your limit for one job is too small for that. To change it: ${bin} setup`,
        ]
      : []),
    `Jobs in the last seven days: ${ctx.history.startedThisWeek()} of at most ${budget.max_jobs_per_week}`,
  ];
}

function promiseLines(ctx: Context, config: Config): string[] {
  const progress = commitmentProgress(ctx, config);
  if (progress.length === 0) return [];
  return [
    ...['', 'What you promised for this month:'],
    ...progress.map(
      (item) => `  ${item.repository}: ${item.done} of ${plural(item.needed, 'job')} done and sent`,
    ),
    ...['  Counted on this computer, not yet provable to the maintainer.', `  ${WAIVED}`],
  ];
}

function changeLines({ entry, status: state }: ChangeNow): string[] {
  const about = `  ${entry.owner}/${entry.name} #${entry.issue}${entry.plan ? ', a suggested split' : ''}`;
  if (typeof state === 'string') return [`${about}: ${safe(state, 200)}`];
  const lines = [`${about}: ${STATE_TEXT[state.state]}`];
  if (state.state === 'submitted' && state.pull_request !== null)
    lines.push(`    Whether its own tests pass: ${pullRequestLink(entry, state.pull_request)}/checks`);
  if (state.state === 'independent_review') lines.push(...waitsFor(state).map((line) => `    ${line}`));
  if (state.state === 'qualified')
    lines.push(`    To read it and open the pull request: ${bin} submit ${entry.task_id}`);
  if (entry.plan && state.state === 'checked')
    lines.push('    Others have read it, and the maintainers can use it now. They decide about every part.');
  return lines;
}

/** With an empty line and a heading before them, and nothing at all without lines. */
const under = (heading: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : ['', heading, ...lines];

const status: Command = {
  name: 'status',
  summary: 'See your settings, limits, promises and finished changes.',
  usage: ['status', 'status --offline'],
  about: [],
  options: {
    offline: { type: 'boolean', help: 'Do not contact the board.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const { consent, board } = ctx.requireConfig();
    const offline = args.flag('offline') || consent.network === null || !board;
    // First, because it can stop everything.
    if (!offline) await followRecord(ctx);
    const config = ctx.requireConfig();
    const changes = await changesNow(ctx, offline);
    const over = await checkedChanges(ctx, offline);
    const checked = checkedPullRequests(ctx);
    if (!offline) await lookAfterObjections(ctx);
    const record = aboutRecord(ctx);
    const saved = await ctx.keys.load();
    const forgotten = !offline && saved?.enrolled ? await isForgotten(ctx, saved) : false;
    const version = offline ? null : await aboutThisVersion(ctx);
    term.print(
      ...warningLines(ctx),
      ...record.wrong,
      whetherReady(ctx, config, forgotten ? NOT_KNOWN : await setupGap(ctx, config)),
      ...(version ? [version] : []),
      connectionLine(ctx, config, forgotten ? null : saved),
      ...(record.quiet ? [record.quiet] : []),
      ...(await choiceLines(ctx, config)),
      '',
      ...monthLine(ctx, [...changes, ...over]),
      ...stateOfHelp(ctx, config),
      ...quietLine(ctx),
      ...promiseLines(ctx, config),
      ...under('What you wrote:', changes.flatMap(changeLines)),
      ...under(
        'What you checked:',
        over.map((one) => `  ${checkedLine(one)}`),
      ),
    );
    const opened = openedForOthers(ctx, 5);
    if (opened.length > 0) term.print('', ...opened);
    const told = toldInTerminal(ctx);
    if (told.length > 0) term.print(...told);
    term.print(
      ...under(
        'Pull requests you checked. Once everyone is done, their public report is here:',
        checked.flatMap((entry) => [
          `  ${subjectOf(entry)}`,
          `    ${bin} check ${pullRequestLink(entry, entry.issue)}`,
        ]),
      ),
      '',
      `${PRODUCT.name}, ${versionAndSystem(ctx.deps.platform)}.`,
    );
    if (!offline && ctx.attended) {
      const { entries } = await tryRepositories(ctx, config);
      const own = entries.filter((entry) => isChosen(config, entry));
      noticeConditions(ctx, await viewConditions(ctx, config, own));
    }
    return EXIT.ok;
  },
};

const stop: Command = {
  name: 'stop',
  summary: 'Stop everything at once, also a job that is running.',
  usage: ['stop'],
  about: ['No job can start and no result can be sent until you say "resume".'],
  options: {},
  positionals: { min: 0, max: 0 },
  async run(ctx): Promise<ExitCode> {
    ctx.requireConfig();
    pauseAll(ctx);
    ctx.term.print('Stopped. No job can start.', ...(await untilOver(ctx)), `To continue: ${bin} resume`);
    return EXIT.ok;
  },
};

const resume: Command = {
  name: 'resume',
  summary: 'Allow jobs again after "stop".',
  usage: ['resume'],
  about: ['This starts nothing. It only makes "work" possible again.'],
  options: {},
  positionals: { min: 0, max: 0 },
  async run(ctx): Promise<ExitCode> {
    ctx.refuseAgents('Allowing jobs again');
    ctx.requireConfig();
    unpause(ctx);
    ctx.term.print(`Jobs are possible again. Nothing was started. To take a job: ${bin} work`);
    return EXIT.ok;
  },
};

async function deleteHistory(
  ctx: Context,
  { entries, yes }: { entries: number; yes: boolean },
): Promise<void> {
  const { term } = ctx;
  term.print(
    `This deletes ${plural(entries, 'entry', 'entries')} on this computer, including how far you are with what you promised.`,
    'The texts that were sent and the logs are deleted here too. If somebody asks months later how a job was done, nothing can show it any more.',
    'The times of the jobs of the last seven days are kept, without any project, so that your weekly limit still holds.',
  );
  if (!yes) {
    if (!term.interactive) throw new CliError(EXIT.usage, 'Nothing was deleted. Add --yes to confirm.');
    if (!(await term.confirm('Delete the list?'))) throw new Cancelled('Nothing was deleted.');
  }
  ctx.history.delete();
  ctx.sent.delete();
  ctx.notices.update((notices) => {
    notices.for_others = { opened: [], failed: null };
  });
  term.print(
    deleteLogs(ctx)
      ? 'Deleted.'
      : `Deleted, except for the logs, because a job is running. To delete them too, run this again afterwards: ${bin} history --delete`,
  );
}

function sentLines(ctx: Context, job: Job): string[] {
  const texts = job.sent.flatMap((id) => ctx.sent.byId(id) ?? []);
  if (texts.length === 0) return ['Nothing was sent for this job, or it was sent by an older version.'];
  return texts.flatMap(({ kind, text, at, notes }) => [
    `${kind === 'result' ? 'Result' : 'Pull request'}, sent ${localTime(at)}:`,
    ...notes,
    fullText(text),
    '',
  ]);
}

/** The newest is number 1, and stands at the end, where a terminal shows it. */
function jobLines(shown: Job[]): string[] {
  const rows = shown.map(({ entry, end }, index) => [
    String(shown.length - index),
    localDay(entry.at),
    subjectOf(entry),
    roleText(entry.role, entry.plan),
    end,
  ]);
  return table(rows)
    .split('\n')
    .flatMap((line, index) => {
      const { entry, pull } = shown[index]!;
      return [
        line,
        `  ${linkOf(entry)}`,
        ...(pull ? [`  ${pull.lines.join(' ')}`, ...(pull.link ? [`  ${pull.link}`] : [])] : []),
        ...(pull?.waits ? [`  To open it: ${bin} submit ${entry.task_id}`] : []),
      ];
    });
}

const history: Command = {
  name: 'history',
  summary: 'See or delete the list of your jobs.',
  usage: ['history', 'history --sent 1', 'history --log 1', 'history --delete'],
  about: [
    'Every job is in it, also one that failed. The list exists only on this computer. With --sent you read word for word',
    'what was sent for a job: its result, and the text of the pull request that was opened for you.',
    'With --log you read how it was done: what your assistant was told, what it looked at and what it answered. The log is',
    'only on this computer. Its fingerprint is part of the signed result, so nobody can write a better one afterwards.',
  ],
  options: {
    sent: { type: 'string', value: 'number', help: 'Show what was sent for this job of the list.' },
    log: { type: 'string', value: 'number', help: 'Show the log of this job of the list.' },
    delete: { type: 'boolean', help: 'Delete the list, the texts that were sent and the logs.' },
    yes: { type: 'boolean', help: 'With --delete: do not ask.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const { entries, damaged } = ctx.history.read();
    if (args.flag('delete')) {
      ctx.refuseAgents('Deleting the list of your jobs');
      await deleteHistory(ctx, { entries: entries.length, yes: args.flag('yes') });
      return EXIT.ok;
    }
    const shown = jobsWithEnd(ctx, 50);
    const numbered = (wanted: number): Job => {
      const job = shown.at(-wanted);
      if (!job) throw new CliError(EXIT.usage, `There is no job number ${wanted} in the list.`);
      return job;
    };
    const log = args.number('log', 1, 50);
    if (log !== null) {
      ctx.refuseAgents('Reading the log of a job');
      term.print(...(await logLines(ctx, numbered(log).entry)));
      return EXIT.ok;
    }
    const sent = args.number('sent', 1, 50);
    if (sent !== null) {
      ctx.refuseAgents('Reading what was sent for a job');
      term.print(...sentLines(ctx, numbered(sent)));
      return EXIT.ok;
    }
    if (entries.length === 0) term.print('No jobs yet.');
    else
      term.print(
        ...jobLines(shown),
        ...(entries.length > 50 ? [`Only the last 50 of ${entries.length} are shown.`] : []),
        ...(shown.some((job) => job.sent.length > 0)
          ? [
              '',
              `To read what was sent for a job, with its number from the list: ${bin} history --sent 1`,
              `To read how it was done: ${bin} history --log 1`,
            ]
          : []),
        '',
        NOBODY_ASKS,
      );
    const opened = openedForOthers(ctx, 50);
    if (opened.length > 0) term.print('', ...opened);
    if (damaged > 0) term.print(`${plural(damaged, 'line')} could not be read.`);
    return EXIT.ok;
  },
};

export const statusCommands = [status, stop, resume, history];
