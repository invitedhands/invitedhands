import { PRODUCT } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { MOST_OWN, ownProjects } from '../flow/last-look.ts';
import type { Person, Question } from '../flow/person.ts';
import { rolesAlone, saidYes, workerName } from '../flow/setup.ts';
import { plural } from '../terminal.ts';
import { LONGEST_DAYS } from './presence.ts';
import { aboutTheirPlan, isPossible, NOBODY_NEEDS_YOU, planBriefly } from './ready.ts';
import { switchOff, switchOn, whyNotHere, type Yes } from './switch.ts';
import { Timer } from './timer.ts';

/** The questions that decide whether jobs start by themselves. The terminal and the forms of an assistant show the same ones. */

const { bin } = PRODUCT;
const writes = (config: Config): boolean => rolesAlone(config).includes('implementer');
const namesOf = ({ projects, ignored_projects: ignored }: Config): string[] =>
  projects
    .map(({ owner, name }) => `${owner}/${name}`)
    .filter((name) => !ignored.includes(name.toLowerCase()));

/** Everything that follows from the yes, for a screen with room for it. `own`: null when it does not cover those checks. */
export function aboutAlone(
  ctx: Context,
  config: Config,
  { plan, own }: { plan: string | null; own: string[] | null },
): string[] {
  const { max_jobs_per_week: jobs, max_minutes_per_job: minutes } = config.budget;
  const usd = config.budget.max_estimated_usd_per_job;
  return [
    `If you say yes, this program looks for a job a few times a day while you are logged in. It does at most ${plural(jobs, 'job')} a week, one at a time. It waits while the computer is busy, runs on battery or is online through a phone, and rests when you have not opened your assistant for ${LONGEST_DAYS} days.`,
    ...(own === null
      ? []
      : [
          `Only checks in your own projects${own.length === 0 ? ', if you have any,' : ''} come on top of that: those that no volunteer did in time, and the security review and the final check if your policy names you for them. At most ${MOST_OWN} a week${own.length === 0 ? '' : `, in ${listed(own)}`}.`,
        ]),
    `Each job uses your own account at ${workerName(config.adapter)}, for at most ${plural(minutes, 'minute')}${usd === null ? '' : ` and about ${usd} US dollars`}.`,
    'You are not asked before a job starts, and not before its result is sent. Every job is in a list, with a link and with the text that was sent. You can stop everything at once at any time.',
    ...(writes(config)
      ? [
          'A finished change goes to the project as a pull request under your GitHub name. Its first line says that AI did every step.',
        ]
      : []),
    NOBODY_NEEDS_YOU,
    ...(plan === null ? [] : [plan]),
    `For this, one entry is added to ${new Timer(ctx).where}. It is removed again when you take back your yes or uninstall this program.`,
  ];
}

function whether(
  ctx: Context,
  config: Config,
  { plan, own }: { plan: string | null; own: string[] },
): Question<'alone' | 'ask'> {
  const { max_jobs_per_week: jobs } = config.budget;
  const usd = config.budget.max_estimated_usd_per_job;
  return {
    facts: ['', ...aboutAlone(ctx, config, { plan, own })],
    // All that follows from the yes. Only the entry in the timer is said afterwards.
    only: [
      [
        `Up to ${plural(jobs, 'job')} a week ${plan === null ? `on your account, ${usd === null ? 'which costs money' : `about ${plural(usd, 'US dollar')} each`}` : 'on your plan and any paid credits'}, started and sent without asking you.`,
        ...(plan === null ? [] : [planBriefly(plan)]),
        `Plus up to ${MOST_OWN} checks in your own projects.`,
        ...(writes(config) ? ['Pull requests are under your GitHub name.'] : []),
      ].join(' '),
    ],
    ask: 'Should this computer help by itself?',
    choices: [
      { value: 'alone', label: 'Yes, help by itself' },
      { value: 'ask', label: 'No, ask me before each job' },
    ],
  };
}

const MOST_NAMES = 5;
/** One row of a form. */
const inARow = (names: string[]): string => {
  const text = `You chose: ${names.join(', ')}.`;
  return text.length <= 70 ? text : `You chose ${plural(names.length, 'project')}.`;
};
const listed = (names: string[]): string => {
  const more = names.length - MOST_NAMES;
  return `${names.slice(0, MOST_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** A yes of its own, because nobody sees the names of the others beforehand. */
function whichProjects(config: Config): Question<'any' | 'mine' | 'later'> {
  const names = namesOf(config);
  const about =
    'Only projects that asked for help take part. With "any project" you do not see their names before a job starts.';
  return {
    facts: ['', about],
    only: [about, ...(names.length > 0 ? [inARow(names)] : [])],
    ask: 'Which projects may it help?',
    choices:
      names.length > 0
        ? [
            { value: 'mine', label: 'Only the ones that I chose', hint: listed(names) },
            { value: 'any', label: 'Any project that asks for help, mine first' },
          ]
        : [
            { value: 'any', label: 'Any project that asks for help' },
            { value: 'later', label: 'Only ones that I choose. I do that first' },
          ],
  };
}

const LOGIN: Question<'program' | 'person'> = {
  facts: [
    '',
    'The program "gh" by GitHub is on this computer. If you agree, this program asks it to open your finished pull requests. It works with your own login there, and this program never sees that login.',
    'If you have no copy of the project at GitHub, one is made in your account, and automatic programs (GitHub Actions) are switched off in it. GitHub is told not to mail you about these pull requests.',
    'If you say no, a finished change waits in your list until you open it yourself.',
  ],
  only: [
    'GitHub\'s program "gh" opens them with your login, which this program never sees. It makes a copy of the project in your account if you have none, and asks GitHub not to mail you about them.',
  ],
  ask: 'May it open pull requests with your GitHub login?',
  choices: [
    { value: 'program', label: 'Yes, open them for me' },
    { value: 'person', label: 'No, I open them myself' },
  ],
};

/** Not covered by the yes above, because their account stands next to the work of a stranger here. */
const FOR_OTHERS: Question<'others' | 'mine'> = {
  facts: [
    '',
    'Some people do not come back to open the pull request of a change that they finished. After a day, the account of somebody else can do it.',
    'It stands under your name at GitHub, and says that you did not write it, and who did. First this program looks at GitHub whether the project still asks for it and who wrote and checked it.',
    'If another service builds every project in your account, it builds these changes too.',
    `To take only this back later: ${bin} schedule on`,
  ],
  only: [
    'They stand under your name at GitHub, and say that you did not write them. If another service builds every project in your account, it builds these changes too.',
  ],
  ask: 'May your account also open finished changes that somebody else wrote?',
  choices: [
    { value: 'others', label: 'Yes, those too' },
    { value: 'mine', label: 'No, only what my own AI wrote' },
  ],
};

const ASKED = 'You are asked before each job.';

/** Nothing is preselected, and no answer means no. Says what came of it, and whether it is on now. */
export async function askToHelpAlone(ctx: Context, person: Person): Promise<boolean> {
  const config = ctx.requireConfig();
  if (!isPossible(ctx)) {
    person.tell('', `${ASKED} This version cannot help by itself yet.`);
    return false;
  }
  const barred = await whyNotHere(ctx);
  if (barred) {
    if (saidYes(config)) await switchOff(ctx);
    person.tell('', `${ASKED} This computer cannot help by itself yet. ${barred}`);
    return false;
  }
  const stayOff = async (...why: string[]): Promise<boolean> => {
    await switchOff(ctx);
    person.tell('', ...why);
    return false;
  };
  const plan = await aboutTheirPlan(ctx, config);
  const own = (await ownProjects(ctx, config)).map(({ owner, name }) => `${owner}/${name}`);
  if ((await person.choose(whether(ctx, config, { plan, own }))) !== 'alone')
    return stayOff(`${ASKED} To change that later: ${bin} schedule on`);
  const which = await person.choose(whichProjects(config));
  if (which !== 'any' && which !== 'mine')
    return stayOff(
      `${ASKED} To choose projects: ${bin} projects`,
      `After that, let it help by itself: ${bin} schedule on`,
    );
  const github_login =
    writes(config) && ctx.deps.gh !== undefined && (await person.choose(LOGIN)) === 'program';
  const yes: Yes = {
    ...{ any_project: which === 'any', github_login },
    open_for_others: github_login && (await person.choose(FOR_OTHERS)) === 'others',
    ...{ own_checks: true, with_plan: plan !== null },
  };
  await letItHelp(ctx, person, yes);
  return true;
}

/** After the yes. It ends with a reason when it does not work here, and then nothing stays switched on. */
export async function letItHelp(ctx: Context, person: Person, yes: Yes): Promise<void> {
  person.tell('', 'Trying it once, started by the timer. No job is taken yet. This can take a minute ...');
  await switchOn(ctx, yes);
  person.tell(
    `It works. ${worksNow(ctx)}`,
    `To see what it did: ${bin} history`,
    `To stop everything at once: ${bin} stop`,
    `To be asked before each job again: ${bin} schedule off`,
  );
}

/** What a yes has changed on this computer, and from when on it counts. */
export const worksNow = (ctx: Context): string =>
  `From now on this computer helps by itself. For that, one entry was added to ${new Timer(ctx).where}. It goes away with your yes. The first job can start within the next hour.`;
