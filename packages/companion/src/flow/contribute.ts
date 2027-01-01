import { type RepoEntry, repoKey } from '@invitedhands/protocol';
import {
  type Conditional,
  type ConditionView,
  conditionDigest,
  hasCondition,
  licenceLink,
  otherWay,
  viewConditions,
  WAIVED,
} from '../conditions.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { addProject, ignoreProject, isChosen, isIgnored, nameInRow } from '../repositories.ts';
import type { Notices } from '../state/notices.ts';
import { type Choice, plural, safe } from '../terminal.ts';
import type { Question } from './person.ts';
import { noneChosenAnyMore, onlyRunsTests, runsTests, saidYes } from './setup.ts';

/** How a project is brought up, once and politely, and what each answer changes. */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Between two projects, so that somebody with many dependencies is not asked every day. */
const QUIET_MS = 7 * DAY;
/** Before the same project is brought up again. */
const PROJECT_QUIET_DAYS = 90;
/** After a job or a "skip", an assistant does not bring one up by itself for this long. */
const JOB_QUIET_MS = 20 * HOUR;

/** Used to turn a share into jobs. No provider tells us how much somebody really uses. */
const ASSUMED_HOURS = 10;
const MOST_JOBS = 10;

/** Jobs a week for a suggested share, or null when the maintainer suggested nothing. */
export function jobsFor(share: number | null, minutes: number): number | null {
  if (share === null) return null;
  const jobs = Math.round((share / 100) * ASSUMED_HOURS * (60 / minutes));
  return Math.min(MOST_JOBS, Math.max(1, jobs));
}

function shareInJobs(share: number, minutes: number): string {
  const jobs = jobsFor(share, minutes)!;
  return `${share}% is roughly ${plural(jobs, 'job')} of ${minutes} minutes a week for you, if you use your assistant about ${ASSUMED_HOURS} hours a week. That is a guess, because providers give no reliable number. You choose.`;
}

type OfferAnswer = 'once' | 'weekly' | 'later' | 'alternative' | 'remove' | 'never_project' | 'never_any';

export interface Offer {
  entry: RepoEntry;
  view: ConditionView | null;
  /** What "regularly" means for this person. */
  weekly: number;
}

export async function offersFrom(ctx: Context, config: Config, entries: RepoEntry[]): Promise<Offer[]> {
  const views = new Map(
    (await viewConditions(ctx, config, entries)).map((view) => [repoKey(view.entry), view]),
  );
  const { max_jobs_per_week: limit, max_minutes_per_job: minutes } = config.budget;
  return entries.map((entry) => {
    const asked = entry.condition
      ? Math.ceil((entry.condition.contributions_per_month * 12) / 52)
      : (jobsFor(entry.suggested_share_percent, minutes) ?? 1);
    return { entry, view: views.get(repoKey(entry)) ?? null, weekly: Math.max(limit, asked) };
  });
}

const orOf = (words: string[]): string => words.join(', ').replace(/, ([^,]+)$/, ' or $1');

/** What a job means for this person, who may have no assistant at all. */
const ALONE = 'This computer helps by itself, so a job there can start and be sent without asking you.';
function aboutJobs(config: Config): string[] {
  const seen = saidYes(config)
    ? `${ALONE} You see a job that you start yourself before it begins, and its result before it is sent.`
    : 'You see the job before it starts, and the result before it is sent.';
  const does = [
    'reviews',
    ...(runsTests(config) ? ['tests'] : []),
    ...(config.roles.includes('implementer') ? ['writes'] : []),
  ];
  if (onlyRunsTests(config))
    return [
      `- In a job this computer runs the tests of one small change. ${seen}`,
      '- No assistant is started, so nothing of an AI plan is used.',
    ];
  return [
    `- In a job your assistant ${orOf(does)} one small change. ${seen}`,
    '- It uses your own AI plan.',
    ...(runsTests(config) ? [] : ['- Nothing of the project is run on this computer.']),
  ];
}

/** The same words in a form of an assistant and in the terminal. None of the choices is preselected. */
export function offerQuestion(offer: Offer, config: Config): Question<OfferAnswer> {
  const { entry, weekly } = offer;
  const { max_jobs_per_week: limit, max_minutes_per_job: minutes } = config.budget;
  const name = `${entry.owner}/${entry.name}`;
  const share = entry.suggested_share_percent;
  const regular =
    weekly === limit
      ? `Regularly, within my ${plural(limit, 'job')} a week`
      : `${plural(weekly, 'job')} a week`;
  const never: Choice<OfferAnswer>[] = [{ value: 'never_project', label: `Never ask about ${name}` }];
  if (!hasCondition(entry)) never.push({ value: 'never_any', label: 'Never ask about any project' });
  return {
    facts: [
      ...(hasCondition(entry)
        ? conditionFacts(entry)
        : [
            share === null
              ? `${name} asks people who use it for some help with their AI assistant.`
              : `${name} asks people who use it to give about ${share}% of their AI use.`,
          ]),
      ...(entry.invitation ? ['The project says:', `  | ${safe(entry.invitation, 280)}`] : []),
      ...(share === null || onlyRunsTests(config) ? [] : [shareInJobs(share, minutes)]),
      '',
      'Good to know first:',
      ...aboutJobs(config),
      ...(entry.own_commands && runsTests(config)
        ? ['- This project brings its own test commands. They run only in a container, never directly here.']
        : []),
      '- Your GitHub name is public next to what you do.',
      '- You can stop at any time, and saying no has no consequences here.',
    ],
    brief: briefly(entry, config),
    ask: 'Would you like to help?',
    choices: [
      { value: 'once', label: 'One job now' },
      {
        value: 'weekly',
        label: hasCondition(entry) ? `${plural(weekly, 'job')} a week, as the licence asks` : regular,
      },
      ...(entry.condition?.alternative_url
        ? [{ value: 'alternative' as const, label: 'Use the other way that the project offers' }]
        : []),
      ...(entry.condition ? [{ value: 'remove' as const, label: 'Stop using this project' }] : []),
      { value: 'later', label: 'Not now' },
      ...never,
    ],
  };
}

/** What it is, what it costs, and what others see. */
function briefly(entry: RepoEntry, config: Config): string[] {
  const name = nameInRow(entry);
  const share = entry.suggested_share_percent;
  return [
    hasCondition(entry)
      ? `${entry.condition.status === 'declared' ? `The licence of ${name} asks some users` : `${name} asks`} for ${plural(entry.condition.contributions_per_month, 'completed job')} a month.${entry.condition.status === 'declared' ? '' : ' You may use it without that.'}`
      : share === null
        ? `${name} asks people who use it for some help with their AI assistant.`
        : `${name} asks people who use it to give about ${share}% of their AI use.`,
    `${onlyRunsTests(config) ? 'It uses no AI plan' : 'It uses your AI plan'}, and your GitHub name is public next to your work.`,
    ...(saidYes(config) ? ['If you choose it, jobs there can start and be sent without asking you.'] : []),
  ];
}

function conditionFacts(entry: Conditional): string[] {
  const { condition } = entry;
  const asks = plural(condition.contributions_per_month, 'completed job');
  return [
    ...(condition.status === 'declared'
      ? [
          `The licence of ${entry.owner}/${entry.name} asks for ${asks} a month. In the words of the project, it applies to:`,
          `  | ${safe(condition.applies_to, 140)}`,
        ]
      : [
          `${entry.owner}/${entry.name} asks for ${asks} a month. Its licence already allows use without that, so this is a request.`,
        ]),
    WAIVED,
    `Licence text: ${licenceLink(entry)}`,
    ...otherWay(condition),
  ];
}

// ---------------------------------------------------------------- when to stay silent

/** Why an assistant must not bring up anything at the moment, or null. */
export function quietReason(config: Config, notices: Notices, now: number): string | null {
  if (config.paused) return 'The person stopped everything.';
  if (notices.never_ask) return 'The person does not want to be asked.';
  if (notices.offered_at !== null && now - notices.offered_at < QUIET_MS)
    return 'A project was brought up less than a week ago.';
  return null;
}

/** Why an assistant must not bring up this project, or null. Projects that were answered are never repeated. */
export function silentAbout(offer: Offer, config: Config, notices: Notices, now: number): string | null {
  const { entry, view } = offer;
  const key = repoKey(entry);
  const last = Object.hasOwn(notices.invited, key) ? notices.invited[key]! : null;
  if (isIgnored(config, entry)) return 'The person does not want to hear about this project.';
  if (!entry.accepting) return 'The project does not accept help at the moment.';
  if (view ? ['accepted', 'alternative', 'remove'].includes(view.decision) : isChosen(config, entry))
    return 'The person already decided about this project.';
  if (!entry.condition && !entry.by_invitation && config.any_project && saidYes(config))
    return 'This computer helps any project that asks by itself already.';
  if (last !== null && now - last < PROJECT_QUIET_DAYS * DAY)
    return `The person was asked about this project less than ${PROJECT_QUIET_DAYS} days ago.`;
  return null;
}

/** The waiting time starts when the question appears, whatever the answer is. */
export function markOffered(ctx: Context, offer: Offer): void {
  const now = ctx.deps.now();
  ctx.notices.update((notices) => {
    notices.offered_at = now;
    notices.invited[repoKey(offer.entry)] = now;
    if (offer.view && !offer.view.shown)
      notices.conditions[repoKey(offer.entry)] = {
        digest: offer.view.digest,
        shown_at: now,
        decision: null,
      };
  });
}

/**
 * Why an assistant must not offer a job, or null. `insist` is false when it brings it up by itself. When the person asks
 * for one, an earlier job or "skip" is not in the way, and `Patience` stops an assistant that keeps asking.
 */
export function jobQuiet(notices: Notices, now: number, insist: boolean): string | null {
  if (insist) return null;
  const { session } = notices;
  if (session === null || now - session.at >= JOB_QUIET_MS) return null;
  return session.accepted
    ? 'There was a job less than a day ago.'
    : 'The person said no to a job less than a day ago.';
}

// ---------------------------------------------------------------- what an answer changes

type Stored = NonNullable<Notices['conditions'][string]['decision']>;

function rememberDecision(ctx: Context, key: string, digest: string | null, decision: Stored): void {
  ctx.notices.update((notices) => {
    const before = Object.hasOwn(notices.conditions, key) ? notices.conditions[key] : undefined;
    const known = digest ?? before?.digest;
    if (known)
      notices.conditions[key] = { digest: known, shown_at: before?.shown_at ?? ctx.deps.now(), decision };
  });
}

const withoutCommitment = (config: Config, key: string): Config => ({
  ...config,
  commitments: config.commitments.filter((item) => repoKey(item) !== key),
});

/** Accepting never raises a limit and starts nothing. */
export async function acceptCondition(ctx: Context, entry: Conditional): Promise<Config> {
  const condition_digest = await conditionDigest(entry.condition);
  rememberDecision(ctx, repoKey(entry), condition_digest, 'accepted');
  return ctx.configs.update((old) => ({
    ...old,
    commitments: [
      ...withoutCommitment(old, repoKey(entry)).commitments,
      {
        owner: entry.owner,
        name: entry.name,
        number: entry.number,
        contributions_per_month: entry.condition.contributions_per_month,
        condition_digest,
        accepted_at: ctx.deps.now(),
      },
    ],
  }));
}

/** Ends an acceptance and records what the person does instead. */
export function endCondition(ctx: Context, key: string, digest: string | null, decision: Stored): void {
  ctx.configs.update((old) => withoutCommitment(old, key));
  rememberDecision(ctx, key, digest, decision);
}

/** Saves an answer and says what was saved. "Once" only remembers the project; the job asks for itself. */
export async function saveAnswer(ctx: Context, offer: Offer, answer: OfferAnswer): Promise<string> {
  const { entry, view, weekly } = offer;
  const name = `${entry.owner}/${entry.name}`;
  if (answer === 'later') return 'Fine. Nothing was changed.';
  if (answer === 'never_any') {
    ctx.notices.update((notices) => {
      notices.never_ask = true;
    });
    return 'Nobody will ask you about projects again. You can still look at them yourself.';
  }
  if (answer === 'never_project') {
    const before = ctx.requireConfig();
    const after = ctx.configs.update((old) => ignoreProject(old, entry));
    return [`${name} will not be mentioned again.`, ...noneChosenAnyMore(before, after)].join(' ');
  }
  if (answer === 'alternative' || answer === 'remove') {
    endCondition(ctx, repoKey(entry), view?.digest ?? null, answer);
    return answer === 'remove'
      ? `Saved: you want to stop using ${name}. Nothing was removed yet, and nothing here does that for you.`
      : `Saved: you use the other way that ${name} describes.`;
  }
  if (answer === 'once') return 'One job.';
  if (hasCondition(entry)) await acceptCondition(ctx, entry);
  const after = ctx.configs.update((old) => ({
    ...addProject(old, entry, 'dependency'),
    budget: { ...old.budget, max_jobs_per_week: weekly },
  }));
  return `Saved: ${name}, and at most ${plural(weekly, 'job')} a week for all your projects together. ${saidYes(after) ? 'They start by themselves, as you chose.' : 'You are asked before each one.'}`;
}
