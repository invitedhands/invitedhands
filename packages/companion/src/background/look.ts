import { type RepoEntry, type RepoRef, repoKey } from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, messageOf } from '../errors.ts';
import { followOutcomes } from '../flow/how-it-goes.ts';
import { doJobAlone } from '../flow/job.ts';
import { ANY_JOB } from '../flow/job-gate.ts';
import { isOwn, MOST_OWN, ownOnTop, ownProjects } from '../flow/last-look.ts';
import type { JobReport } from '../flow/open-job.ts';
import { lookAfterObjections } from '../flow/passed-over.ts';
import { rolesAlone, saidYes } from '../flow/setup.ts';
import { jobRuns } from '../flow/stop.ts';
import { checksDue } from '../maintainer/open-checks.ts';
import { isNameTaken, SOME_NAME_TAKEN, takenNames } from '../names.ts';
import { isInstalled } from '../program/came-from.ts';
import { updateAlone, whyThisVersionRests } from '../program/here.ts';
import { followRecord } from '../record/look.ts';
import { fetchRepositories, isChosen, isIgnored } from '../repositories.ts';
import { AFTERWARDS } from '../runner/alone.ts';
import { StateError } from '../state/files.ts';
import type { Notices } from '../state/notices.ts';
import { safe } from '../terminal.ts';
import { lookAlone } from '../watch/here.ts';
import { onBattery, onPhone } from './load.ts';
import { openWaiting } from './open-waiting.ts';
import { mayGoOn } from './presence.ts';
import { whyNotReady } from './ready.ts';
import { leaveWithProgram, watchNeedsTimer } from './switch.ts';
import { Timer } from './timer.ts';

/**
 * What the timer of the computer starts once an hour. It ends after at most one job. Most of the times it does nothing at
 * all: the service is asked every four hours, and the hours in between are for a computer that was busy or asleep.
 */

type Kept = Notices['background'];

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
/** Four hours, with some room because no timer is exact. Few jobs a week need no more, and the service stays free. */
const LEAST_BETWEEN = 230 * MINUTE;
/** One can be bad luck. As many as this one after the other are not, and each costs the person's allowance. */
const MOST_FAILED = 3;
const LONGEST_REST = 7 * DAY;

export async function look(ctx: Context): Promise<void> {
  const all = await settings(ctx);
  const config = all && saidYes(all) ? all : null;
  if (config === null && !watchNeedsTimer(ctx)) {
    // The entry is still there, but no yes is.
    await new Timer(ctx).remove();
    return;
  }
  const { trial, asked_at: asked, hold } = ctx.notices.load().background;
  const now = ctx.deps.now();
  if (trial === 'waiting') {
    const why = config && (await whyNotFromHere(ctx, config));
    keep(ctx, why === null ? { trial: 'works' } : { trial: 'fails', said: why, ...waitsFor(ctx, why) });
    return;
  }
  // Whoever removed the plugin or the package meant this as well, and nobody is there to say so.
  const installed = isInstalled(ctx.deps.system ?? {}, now);
  if (installed === 'for_good') await leaveWithProgram(ctx);
  if (installed !== 'yes') return;
  const again = asked !== null && now >= asked && now - asked < LEAST_BETWEEN;
  const due = config !== null && !config.paused && !hold && !again && mayGoOn(ctx);
  // Check battery, metered connection, busy state, and running jobs before any network calls.
  const later = await whyLater(ctx);
  if (later) {
    if (due) keep(ctx, { looked_at: now, said: later });
    return;
  }
  // Also while everything is stopped: this makes the program safer and starts no work. A job that runs comes first.
  await updateAlone(ctx).catch(() => undefined);
  await lookAlone(ctx);
  if (!due) return;
  // Without an answer it rests as well. Nobody is there who could decide otherwise.
  const why = await whyThisVersionRests(ctx).catch(inOurWords);
  if (why) return keep(ctx, { looked_at: now, said: why });
  // Kept before asking, so that a computer that is switched off now does not ask again at once.
  keep(ctx, { looked_at: now, asked_at: now });
  // What goes wrong here must not keep the next job from starting.
  await lookAfterObjections(ctx).catch(() => undefined);
  await followRecord(ctx);
  await followOutcomes(ctx).catch(() => undefined);
  // It stops everything when the board has changed the past.
  if (ctx.requireConfig().paused) return;
  const opened = await openWaiting(ctx, config).catch(inOurWords);
  const after = await nextJob(ctx);
  const said = [opened, after.said].filter(Boolean).join(' ').slice(0, 600);
  keep(ctx, { ...after, ...(said ? { said } : {}) });
}

/** When this version cannot read them, a newer one may be able to. So it is fetched before this start ends. */
async function settings(ctx: Context): Promise<Config | null> {
  try {
    return ctx.configs.load();
  } catch (error) {
    await updateAlone(ctx).catch(() => undefined);
    throw error;
  }
}

const keep = (ctx: Context, change: Partial<Kept>): void =>
  ctx.notices.update((notices) => {
    // What somebody just switched off must not come back.
    Object.assign(notices.background, change);
  });

/** Only the person can change this. The plugin says it once, so the day stays the same as long as the reason does. */
function waitsFor(ctx: Context, text: string): Pick<Kept, 'waits'> {
  const { waits } = ctx.notices.load().background;
  return { waits: waits?.text === text ? waits : { at: ctx.deps.now(), text: text.slice(0, 600) } };
}

/** The same as before a job, seen from the timer. Reads only. */
async function whyNotFromHere(ctx: Context, config: Config): Promise<string | null> {
  try {
    const why = await whyNotReady(ctx, config);
    if (why) return why;
    const identity = await ctx.requireIdentity(config);
    await ctx.client(identity.board, identity).info();
    if (config.consent.github_login === null) return null;
    const { whyNoLogin } = await import('../github-login.ts');
    return await whyNoLogin(ctx, identity.enrolled.login);
  } catch (error) {
    return await inOurWords(error);
  }
}

/** Never the words of somebody else, except what Git says about a push. */
export async function inOurWords(error: unknown): Promise<string> {
  if (error instanceof CliError || error instanceof BoardError || error instanceof StateError)
    return error.message;
  const { SubmissionError } = await import('@invitedhands/github/fork');
  const what =
    error instanceof SubmissionError
      ? 'Your copy at GitHub did not take the change:'
      : 'Something unexpected went wrong:';
  return `${what} ${safe(messageOf(error), 300)}`;
}

/** The computer belongs to the person first. */
async function whyLater(ctx: Context): Promise<string | null> {
  const { system, platform } = ctx.deps;
  if (jobRuns(ctx)) return 'Another job was still running.';
  if (system && (await onBattery(platform, system.run))) return 'The computer ran on battery.';
  if (system && (await onPhone(platform, system.run)))
    return 'The computer was online through a phone, or in another network where data costs money.';
  return system && (await system.isBusy()) ? 'The computer was busy.' : null;
}

const DONE = 'The jobs for this week are done.';

/** Says nothing while the last answer still holds. */
async function nextJob(ctx: Context): Promise<Partial<Kept>> {
  const config = ctx.requireConfig();
  const { not_before: earliest, failed } = ctx.notices.load().background;
  const now = ctx.deps.now();
  if (config.budget.max_jobs_per_week === 0) return { said: 'Your limit is no job at all.' };
  const on_top = ownOnTop(config);
  const own = on_top ? await ownProjects(ctx, config) : [];
  const full = ctx.history.nextStart(config.budget.max_jobs_per_week) !== null;
  // With "any project" their own ones need not be on their list. Then only the public list says where checks are open.
  if (full && own.length === 0 && !(on_top && config.any_project)) return { said: DONE };
  // When it is further away than any rest, the clock was ahead as it was written down.
  if (earliest !== null && now < earliest && earliest - now <= LONGEST_REST) return {};
  const why = await whyNotReady(ctx, config);
  if (why) return { said: why, ...waitsFor(ctx, why) };
  if (ctx.notices.load().background.waits) keep(ctx, { waits: null });
  try {
    const list = await fetchRepositories(ctx, config);
    const finished = await finishOwn(ctx, list, full);
    if (finished) return afterJob(finished, failed, now);
    if (full && !list.some((entry) => isOneOf(own, entry) && entry.final_checks_wanted > 0))
      return { said: DONE };
    if (!mayHaveWork(ctx, list))
      return { said: takenNames(ctx.requireConfig()).length > 0 ? SOME_NAME_TAKEN : 'There was no job.' };
    const report = await doJobAlone(ctx);
    const after = afterJob(report, failed, now);
    return full && report.outcome === 'no_job' ? { ...after, said: DONE } : after;
  } catch (error) {
    // Known ones say what to do, and nothing was started. Unknown ones may start something every hour.
    const said = await inOurWords(error);
    return error instanceof CliError || error instanceof BoardError ? { said } : failure(said, failed, now);
  }
}

/**
 * A check that no volunteer did in time, in a project on this person's list. Whether they belong to it, the service says.
 * Their own projects go on when the week is done. Null when there was none, and then the usual way goes on.
 */
async function finishOwn(ctx: Context, list: RepoEntry[], full: boolean): Promise<JobReport | null> {
  const config = ctx.requireConfig();
  if (!ownOnTop(config)) return null;
  const { login } = (await ctx.requireIdentity(config)).enrolled;
  const due = list
    .filter((entry) => checksDue(entry) > 0)
    .filter((entry) => isChosen(config, entry) || (config.any_project && isOwn(login, entry)))
    .filter((entry) => !isIgnored(config, entry) && !isNameTaken(config, entry))
    .filter((entry) => !full || isOwn(login, entry))
    .sort((a, b) => Number(isOwn(login, b)) - Number(isOwn(login, a)));
  if (due.length === 0 || ctx.history.startedThisWeek('own') >= MOST_OWN) return null;
  const { owner, name } = due[0]!;
  const report = await doJobAlone(ctx, { ...ANY_JOB, project: { owner, name }, finish: {} });
  return report.outcome === 'no_job' ? null : report;
}

const isOneOf = (repos: RepoRef[], entry: RepoRef): boolean =>
  repos.some((repo) => repoKey(repo) === repoKey(entry));

/**
 * Asking for a job makes the service search, and it has to live on very little. The public list costs it nearly nothing
 * and says where help is wanted. It learns nothing about this person from that. The service itself looks at a project
 * only when somebody asks. So a number that is a day old says nothing any more, and one of all volunteers has to ask.
 */
function mayHaveWork(ctx: Context, list: RepoEntry[]): boolean {
  const config = ctx.requireConfig();
  const roles = rolesAlone(config);
  const reads = roles.includes('correctness') || roles.includes('security');
  const isOld = ({ checked_at }: RepoEntry): boolean => ctx.deps.now() - checked_at > DAY;
  return list.some(
    (entry) =>
      !isIgnored(config, entry) &&
      !isNameTaken(config, entry) &&
      // Whoever was named for a check gets it only in a project that they named as well.
      ((reads && isChosen(config, entry) && entry.final_checks_wanted > 0) ||
        (entry.accepting &&
          ((config.any_project && !entry.by_invitation) || isChosen(config, entry)) &&
          ((roles.includes('implementer') && (entry.implementations_wanted > 0 || isOld(entry))) ||
            (reads && entry.reviews_wanted + entry.checks_wanted > 0)))),
  );
}

function afterJob(report: JobReport, failed: number, now: number): Partial<Kept> & { said: string } {
  const { outcome, ended, retry_after_s: wait = 0 } = report;
  if (outcome === 'no_job')
    return { said: 'There was no job.', not_before: now + Math.min(wait * 1000, DAY), failed };
  if (outcome === 'uploaded')
    return { said: 'A job was done and its result was sent.', failed: 0, not_before: null };
  const said = ended ? `A job ended without a result: ${ended.reason}` : report.note;
  // The person does not want jobs of this project. Nothing went wrong, and the others go on.
  if (outcome === 'unsuitable' && report.exit === EXIT.ok) return { said };
  // The computer was switched off, or the person stopped it. Neither says anything about the next one.
  if (ended?.code === 'cancelled') return { said };
  // The rest of the allowance belongs to the person.
  if (ended?.code === 'quota_exhausted')
    return {
      said: `${said.replace(/\.?$/, '.')} So that the rest of it is yours, nothing more starts by itself for a week.`,
      not_before: now + LONGEST_REST,
    };
  const then = ended?.code ? AFTERWARDS[ended.code] : 'go_on';
  if (then === 'wait') return { said, not_before: now + DAY };
  return then === 'ask' ? { said, hold: { at: now, text: said } } : failure(said, failed, now);
}

function failure(said: string, before: number, now: number): Partial<Kept> & { said: string } {
  const failed = before + 1;
  const text = `${failed} jobs one after the other ended without a result. The last one: ${said}`.slice(
    0,
    600,
  );
  return { said, failed, ...(failed >= MOST_FAILED ? { hold: { at: now, text } } : {}) };
}
