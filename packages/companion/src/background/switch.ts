import { randomInt } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { PRODUCT } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { saidYes } from '../flow/setup.ts';
import type { Notices } from '../state/notices.ts';
import { looksByItself, watchStore } from '../watch/here.ts';
import { hasProjects, whyNotReady } from './ready.ts';
import { Timer } from './timer.ts';

/** Turns on and off what the timer starts: the help, and the watch. Only for an answer that a person just gave. */

export interface Yes {
  /** Also projects that the person did not choose. */
  any_project: boolean;
  /** Finished pull requests are opened with the GitHub login of this computer. */
  github_login: boolean;
  /** Also those of changes that somebody else wrote. Only together with the one above. */
  open_for_others: boolean;
  /** Checks in their own projects come on top of the jobs a week. */
  own_checks: boolean;
  /** The question said that a plan pays for the jobs, or else that each one costs money. */
  with_plan: boolean;
}

type Background = Notices['background'];
const NOTHING_YET: Background = {
  ...{ looked_at: null, asked_at: null, said: null, trial: null, hold: null, waits: null },
  ...{ seen: null, left_at: null, not_before: null, failed: 0, not_opened: {} },
};

const PATIENCE_MS = 90_000;
const LOOK_MS = 500;
const { bin } = PRODUCT;

/** Why it cannot be switched on here, or null. Changes nothing. */
export async function whyNotHere(ctx: Context): Promise<string | null> {
  const config = ctx.requireConfig();
  // Whoever is asked now reads how the jobs are paid today, whatever an older yes was about.
  const anew = { ...config, consent: { ...config.consent, unattended: null, with_plan: null } };
  return (await whyNotReady(ctx, anew)) ?? (await new Timer(ctx).whyNot());
}

/**
 * Saves the yes, adds the entry and lets the timer start us once. A terminal knows more than a timer does, for example
 * the key of an assistant, so only a real try shows whether it works. When it does not, nothing stays switched on.
 */
export async function switchOn(ctx: Context, yes: Yes): Promise<void> {
  const barred = await whyNotHere(ctx);
  if (barred) throw new CliError(EXIT.blocked, `This stays off. ${barred}`);
  if (!hasProjects({ ...ctx.requireConfig(), any_project: yes.any_project }))
    throw new CliError(EXIT.blocked, 'This stays off, because you have not chosen a project.');
  const now = ctx.deps.now();
  const timer = new Timer(ctx);
  try {
    ctx.configs.update((old) => ({
      ...old,
      any_project: yes.any_project,
      schedule: { enabled: true },
      consent: {
        ...old.consent,
        ...{ unattended: now, github_login: yes.github_login ? now : null },
        open_for_others: yes.github_login && yes.open_for_others ? now : null,
        ...{ own_checks: yes.own_checks ? now : null, with_plan: yes.with_plan },
      },
    }));
    ctx.notices.update((notices) => {
      notices.background = { ...NOTHING_YET, trial: 'waiting' };
    });
    await timer.add(randomInt(60));
    const problem = await tryOnce(ctx, timer, 'schedule on', true);
    if (problem) throw new CliError(EXIT.problem, `It was switched off again. ${problem}`);
  } catch (error) {
    await switchOff(ctx);
    throw error;
  }
}

/** Null when the timer started this program, and it found there what a job needs, if one is meant. */
async function tryOnce(ctx: Context, timer: Timer, again: string, for_jobs: boolean): Promise<string | null> {
  const never = `The timer of this computer did not start this program. On battery it never does, so plug the computer in and try again: ${bin} ${again}`;
  return (await timer.once()) ? outcome(ctx, never, for_jobs) : never;
}

async function outcome(ctx: Context, never: string, for_jobs: boolean): Promise<string | null> {
  const { sleep = wait } = ctx.deps;
  for (let waited = 0; waited < PATIENCE_MS; waited += LOOK_MS) {
    const { trial, said } = ctx.notices.load().background;
    if (trial === 'works' || (trial === 'fails' && !for_jobs)) return null;
    if (trial === 'fails') return `Started by the timer, it did not work. ${said ?? ''}`.trim();
    await sleep(LOOK_MS);
  }
  return never;
}

/** A file that cannot be read says neither yes nor no. Then the entry stays, and every screen says what is wrong. */
export function watchNeedsTimer(ctx: Context): boolean {
  try {
    return looksByItself(ctx);
  } catch {
    return true;
  }
}

/**
 * The watch looks once an hour: no job, no assistant, no login. Returns why that does not work here, or null. The entry
 * is the same as the one for jobs. What they wait for stays, and they need not be ready.
 */
export async function watchByItself(ctx: Context, again: string): Promise<string | null> {
  const timer = new Timer(ctx);
  const barred = await timer.whyNot();
  if (barred) return barred;
  watchStore(ctx).lookByItself(ctx.deps.now(), true);
  ctx.notices.update((notices) => {
    notices.background.trial = 'waiting';
  });
  const problem = await timer
    .add(randomInt(60))
    .then(() => tryOnce(ctx, timer, again, false))
    .catch((error: Error) => error.message);
  if (problem) await watchOnlyWhenAsked(ctx);
  return problem;
}

export async function watchOnlyWhenAsked(ctx: Context): Promise<void> {
  watchStore(ctx).lookByItself(ctx.deps.now(), false);
  await removeEntry(ctx);
}

/** It is one entry for the jobs and for the watch, so it goes when neither of them needs it. */
export async function removeEntry(ctx: Context): Promise<boolean> {
  return saidYesHere(ctx) || watchNeedsTimer(ctx) ? false : new Timer(ctx).remove();
}

/**
 * Takes the yes to jobs back first, so that nothing starts any more even if the entry cannot be removed. `all`: whoever
 * removes this program watches nothing any more either.
 */
export async function switchOff(ctx: Context, all = false): Promise<boolean> {
  const config = ctx.configs.load();
  const was = config?.schedule.enabled === true;
  if (config)
    ctx.configs.update((old) => ({
      ...old,
      any_project: false,
      schedule: { enabled: false },
      consent: {
        ...old.consent,
        ...{ unattended: null, github_login: null, open_for_others: null, own_checks: null },
        with_plan: null,
      },
    }));
  if (was || ctx.notices.load().background.left_at !== null)
    ctx.notices.update((notices) => {
      notices.background = NOTHING_YET;
    });
  const removed = all ? await new Timer(ctx).remove() : await removeEntry(ctx);
  return was || removed;
}

/** For somebody who removed this program the way it came. What it saved here stays, and nothing starts any more. */
export async function leaveWithProgram(ctx: Context): Promise<void> {
  const [helped, watched] = [saidYesHere(ctx), watchNeedsTimer(ctx)];
  await switchOff(ctx, true);
  if (watched) watchStore(ctx).lookByItself(ctx.deps.now(), false);
  if (helped)
    ctx.notices.update((notices) => {
      notices.background.left_at = ctx.deps.now();
    });
}

/** After a new Node.js. The yes is about the help and not about the folder of a program, so nobody is asked again. */
export async function mendEntry(ctx: Context): Promise<void> {
  const timer = new Timer(ctx);
  try {
    if (!timer.isDead || !(saidYesHere(ctx) || watchNeedsTimer(ctx)) || (await timer.whyNot())) return;
    await timer.add(randomInt(60));
    ctx.term.note(
      'Node.js was in another folder before, so the entry in the timer of this computer is written anew.',
    );
  } catch {
    // `status` says it when the entry is missing now.
  }
}

function saidYesHere(ctx: Context): boolean {
  const config = ctx.configs.load();
  return config !== null && saidYes(config);
}

/** After the answers of the setup were saved. Another assistant, for example, needs another yes. */
export async function endedBySetup(ctx: Context, before: Config | null, after: Config): Promise<string[]> {
  if (!before || !saidYes(before) || saidYes(after)) return [];
  await switchOff(ctx);
  return [
    'Your answers changed, so this computer does not help by itself any more until you say yes to it again.',
  ];
}
