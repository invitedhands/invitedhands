import { aboutAlone } from '../background/ask.ts';
import {
  aboutTheirPlan,
  isPossible,
  loginOf,
  planBriefly,
  whyNotThisAssistant,
} from '../background/ready.ts';
import { Timer } from '../background/timer.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { askAnswers, setupStop } from './ask-setup.ts';
import type { Question, Typist } from './person.ts';
import { agreed, answersOf, type Draft, NOTHING } from './questions.ts';
import { type Answers, agentsHere, configFor, workerName } from './setup.ts';

/**
 * The first question of the setup. Nearly everybody would give the same answers, so one yes covers them, and exactly
 * what its text says. Whoever wants something else gets the questions one by one.
 */

const USUAL: Draft = {
  ...NOTHING,
  ...{ where: 'any', help: ['review', 'write'], plans: false, amount: { jobs: 1, minutes: 15 } },
};

type Login = Awaited<ReturnType<typeof loginOf>>;

export interface FirstAnswers {
  answers: Answers;
  /** Whether jobs may start without a question. Null when that was no choice yet. */
  alone: boolean | null;
}

function question(
  name: string,
  { warning, uses, about, facts }: { warning: string | null; uses: string; about: string[]; facts: string[] },
): Question<'alone' | 'ask' | 'details' | 'no'> {
  const alone = warning !== null;
  const only = `Writes and reviews for any project that asked: one job a week, 15 minutes${uses} Your GitHub name is public. ${warning ?? 'You are asked before each job.'}`;
  return {
    facts: ['', ...about, '', only, ...facts],
    only: [only],
    // An entry in the timer is a change on their computer, so the question itself says it.
    ask: `Let ${name} help open source${alone ? ' by itself, in the background' : ''}?`,
    choices: [
      ...(alone ? [{ value: 'alone' as const, label: 'Yes, help by itself without asking me' }] : []),
      { value: 'ask', label: alone ? 'Yes, but ask me before each job' : 'Yes' },
      { value: 'details', label: 'Let me choose the details first' },
      { value: 'no', label: 'No' },
    ],
  };
}

/** What has to be said about their plan when jobs start by themselves, or null when that is not possible here. */
async function whyCareful(ctx: Context, config: Config, login: Login): Promise<string | null> {
  if (!isPossible(ctx)) return null;
  const plan = await aboutTheirPlan(ctx, config, login);
  if (plan === null || (await whyNotThisAssistant(ctx, config)) || (await new Timer(ctx).whyNot()))
    return null;
  return plan;
}

const NOT_FOR_THEM = 'not_for_them';

/** Also for somebody who is not signed in yet, or whose company pays a cloud for each job. */
const paidBy = (agent: string, login: Login): string => {
  if (agent === 'simulated') return '.';
  // Short, because the form has four rows, and the last sentence is the one that matters most.
  const cost = login === 'plan' ? 'on your plan and any paid credits' : 'which can cost money';
  return `, ${cost}. If an employer or school pays, ask them first.`;
};

/** Null when the person wants the details. `NOT_FOR_THEM` when one text would not be true for this computer. */
async function askOnce(
  ctx: Context,
  person: Typist,
  about: string[],
): Promise<FirstAnswers | null | typeof NOT_FOR_THEM> {
  const { only: agent } = await agentsHere(ctx);
  if (agent === null) return NOT_FOR_THEM;
  const answers = answersOf(agreed({ ...USUAL, agent }));
  const config = configFor(ctx, answers);
  // Each job costs money then, and how much is a question of its own.
  const login = await loginOf(ctx, config).catch(() => 'unknown' as const);
  if (login === 'api_key') return NOT_FOR_THEM;
  const plan = await whyCareful(ctx, config, login);
  const answer = await person.choose(
    question(workerName(agent), {
      warning: plan && planBriefly(plan),
      uses: paidBy(agent, login),
      about,
      facts: plan === null ? [] : ['', ...aboutAlone(ctx, config, { plan, own: null })],
    }),
  );
  if (answer === 'details') return null;
  if (answer !== 'alone' && answer !== 'ask') throw setupStop();
  return { answers, alone: plan === null ? null : answer === 'alone' };
}

/** All answers of somebody new, or the changed ones of somebody who has some already. */
export async function askSetup(
  ctx: Context,
  person: Typist,
  before: Config | null,
  { about, moved }: { about: string[]; moved?: boolean },
): Promise<FirstAnswers> {
  const once = before === null ? await askOnce(ctx, person, about) : NOT_FOR_THEM;
  if (once !== null && once !== NOT_FOR_THEM) return once;
  // Whoever asked for the details has read the rest already.
  const left = once === null ? [] : about;
  return {
    answers: await askAnswers(ctx, person, before, { about: left, ...(moved ? { moved } : {}) }),
    alone: null,
  };
}
