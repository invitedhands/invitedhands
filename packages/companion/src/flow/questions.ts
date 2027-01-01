import type { Config } from '../config.ts';
import { CliError, EXIT } from '../errors.ts';
import { type Choice, plural } from '../terminal.ts';
import type { Form } from './person.ts';
import {
  ABOUT_MINUTES,
  ABOUT_PLANS,
  type Agents,
  type Answers,
  ASK_PLANS,
  CONSENT_TEXT,
  PART_NAMES,
  PARTS,
  type Part,
  PLAN_NEEDS,
  PLAN_NOTICE,
  PLANS_BRIEFLY,
  partsOf,
  rolesOf,
  workerName,
} from './setup.ts';

/**
 * What somebody is asked before they can help: how, how much, and one last question that names everything they allow. The
 * others come only when there is something to choose on this computer. Each answer can be changed on its own, before and
 * after. A terminal and an assistant show the same questions.
 */

/** Everything that can be asked, also what is only a setting. */
export const QUESTIONS = [
  ...(['where', 'help', 'plans', 'agent', 'amount', 'network', 'agent_use', 'attribution'] as const),
  'keep_images' as const,
] as const;
export type QuestionName = (typeof QUESTIONS)[number];
const ORDER: QuestionName[] = [...QUESTIONS.filter((name) => name !== 'keep_images')];
/** The last question names all of them, so nobody is asked three times. Whoever refuses one changes that answer. */
const PERMISSIONS = ['network', 'agent_use', 'attribution'] as const;
const isPermission = (name: QuestionName): boolean => (PERMISSIONS as readonly string[]).includes(name);

/** Null is a question that nobody answered. A permission that is null is asked for in the last question. */
export interface Draft {
  where: Where | null;
  /** The switches that are on. Never empty, because no part would mean no job. */
  help: Part[] | null;
  plans: boolean | null;
  /** The name of an assistant, or `LATER`. */
  agent: string | null;
  amount: { jobs: number; minutes: number } | null;
  network: boolean | null;
  agent_use: boolean | null;
  attribution: boolean | null;
  /** Nobody is asked this, because no is right for most. It can be changed afterwards. */
  keep_images: boolean;
}

export const NOT_ALLOWED = { network: null, agent_use: null, attribution: null };
export const NOTHING: Draft = {
  ...{ where: null, help: null, plans: null, agent: null, amount: null },
  ...{ ...NOT_ALLOWED, keep_images: false },
};
type Where = 'any' | 'mine';
const LATER = 'later';
const agentIn = ({ agent }: Draft): string | null => (agent === LATER ? null : agent);

const byAssistant = ({ help }: Draft): boolean => help === null || help.some((part) => part !== 'test');
const withTests = ({ help }: Draft): boolean => help?.includes('test') ?? false;
const writes = ({ help }: Draft): boolean => help?.includes('write') ?? false;
const MATTERS: Partial<Record<QuestionName, (draft: Draft) => boolean>> = {
  plans: writes,
  agent: byAssistant,
  // Nobody has to allow an assistant that will not work.
  agent_use: (draft) => byAssistant(draft) && draft.agent !== LATER,
  keep_images: withTests,
};
const matters = (draft: Draft, name: QuestionName): boolean => MATTERS[name]?.(draft) ?? true;

const withPlans = (draft: Draft): boolean => matters(draft, 'plans') && draft.plans === true;

/** All that matter for this person, answered or not. */
export const questionsFor = (draft: Draft): QuestionName[] => ORDER.filter((name) => matters(draft, name));
/** Null when only the last question is left. */
export const nextQuestion = (draft: Draft): QuestionName | null =>
  questionsFor(draft).find((name) => draft[name] === null && !isPermission(name)) ?? null;
/** For somebody who changes one answer, and does not get the last question. */
export const nextPermission = (draft: Draft): QuestionName | null =>
  questionsFor(draft).find((name) => draft[name] === null && isPermission(name)) ?? null;

export const noneCanWork = ({ choices }: Agents): boolean => choices.every(({ value }) => value === null);
const hasAChoice = (name: QuestionName, agents: Agents): boolean =>
  !isPermission(name) &&
  name !== 'plans' &&
  (name !== 'agent' || (agents.only === null && !noneCanWork(agents)));

/**
 * Answers what nobody has to be asked: the assistant when there is only one or none, and no large work, because that
 * would raise the limit. Both can be changed.
 */
export function withoutAsking(draft: Draft, agents: Agents): Draft {
  if (draft.help === null) return draft;
  const open = (name: QuestionName): boolean =>
    draft[name] === null && matters(draft, name) && !hasAChoice(name, agents);
  return {
    ...draft,
    ...(open('plans') ? { plans: false } : {}),
    ...(open('agent') ? { agent: agents.only ?? LATER } : {}),
  };
}

/** After a yes to the last question. What somebody refused before stays refused. */
export const agreed = (draft: Draft): Draft => ({
  ...draft,
  ...Object.fromEntries(
    PERMISSIONS.filter((name) => matters(draft, name)).map((name) => [name, draft[name] ?? true]),
  ),
});

/** What was answered before. An answer that did not matter then is still open. */
export function draftOf(config: Config): Draft {
  const { roles, write_plans, adapter, budget, consent, keep_images } = config;
  const anywhere = config.wherever ?? config.projects.length === 0;
  const all: Draft = {
    where: anywhere ? 'any' : 'mine',
    help: partsOf(roles),
    plans: write_plans,
    agent: adapter ?? LATER,
    amount: { jobs: budget.max_jobs_per_week, minutes: budget.max_minutes_per_job },
    network: consent.network !== null,
    agent_use: consent.agent_use !== null,
    attribution: consent.attribution !== null,
    keep_images,
  };
  const open = ORDER.filter((name) => !matters(all, name));
  return { ...all, ...Object.fromEntries(open.map((name) => [name, null])) };
}

export function answersOf(draft: Draft): Answers {
  const { help, amount } = draft;
  if (nextQuestion(draft) !== null || nextPermission(draft) !== null || help === null || amount === null)
    throw new CliError(EXIT.usage, 'A question is still open. Nothing was saved.');
  return {
    wherever: draft.where === 'any',
    roles: rolesOf(help),
    plans: withPlans(draft),
    adapter: matters(draft, 'agent') ? agentIn(draft) : null,
    ...amount,
    network: draft.network === true,
    agentUse: matters(draft, 'agent_use') && draft.agent_use === true,
    attribution: draft.attribution === true,
    keepImages: matters(draft, 'keep_images') && draft.keep_images,
  };
}

// ---------------------------------------------------------------- what a person reads

interface SetupQuestion {
  ask: string;
  /** To read before the answer. */
  about: string[];
  /** All that a form shows, when `about` and the hints are too long for its three rows. */
  only?: string[];
  choices: Choice<string>[];
}

const ABOUT_COST =
  'Each job uses some of your AI plan. If an employer or a school pays for it, ask them first.';
export const OWN = 'own';
const AMOUNTS: Record<string, { jobs: number; minutes: number }> = {
  small: { jobs: 1, minutes: 15 },
  medium: { jobs: 2, minutes: 20 },
};
const COUNTS: Record<number, string> = { 1: 'one job', 2: 'two jobs' };
const amountText = ({ jobs, minutes }: { jobs: number; minutes: number }): string =>
  `${COUNTS[jobs] ?? `${jobs} jobs`} a week, ${plural(minutes, 'minute')}${jobs === 1 ? '' : ' each'}`;

const YES_NO: Choice<string>[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];
const NEEDED = 'You can say no. Then no job can start.';
/** Running tests is all that is left without an assistant. */
const without = (draft: Draft): string =>
  withTests(draft) ? 'this computer only runs tests' : 'no job can start';

const listed = (names: string[]): string => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

const START: Record<Part, boolean> = { review: true, write: true, test: false };
/**
 * One switch for each part, in any mix. Running tests starts code that a stranger may have written, so nobody finds it
 * switched on, and nobody sees it where it cannot run.
 */
export function helpForm({ help }: Draft, { containers }: Agents, place: string): Form {
  const shown = PART_NAMES.filter((part) => part !== 'test' || containers || help?.includes(part));
  const about = shown.includes('test')
    ? 'Your assistant does the first two, and you do not need to know how to program. Tests run without an AI, in a closed box without a network. No box is perfectly tight.'
    : 'Your assistant does the work, and you do not need to know how to program.';
  return {
    ask: `${place}How would you like to help?`,
    facts: [`Switch on what you want, at least one. ${about}`],
    fields: shown.map((part) => ({
      ...{ name: part, label: PARTS[part].label, hint: PARTS[part].hint },
      on: help ? help.includes(part) : START[part],
    })),
  };
}

const whichAreHere = ({ found, unusable }: Agents): string[] => [
  found.length > 0
    ? `Found on this computer (by file name only, nothing was started): ${found.join(', ')}.`
    : 'No known AI assistant was found on this computer.',
  ...unusable,
];

/** Said before the last question when there was no assistant to choose from. */
export const whyNoAssistant = (draft: Draft, agents: Agents): string[] =>
  byAssistant(draft) && noneCanWork(agents) ? whichAreHere(agents) : [];

export function questionText(
  name: Exclude<QuestionName, 'help'>,
  draft: Draft,
  agents: Agents,
): SetupQuestion {
  const yesNo = (ask: string, ...about: string[]): SetupQuestion => ({
    ...{ ask, about, choices: YES_NO },
  });
  switch (name) {
    case 'where':
      return {
        ask: 'Whom would you like to help?',
        about: [
          'Your own AI assistant does small jobs for open-source projects that asked for help. It uses some of your AI plan, and you set the limit. You do not need to know how to program.',
        ],
        only: [
          'Your AI assistant does small jobs for open-source projects that asked for help. That uses some of your AI plan, and you set the limit.',
        ],
        choices: [
          {
            value: 'any',
            label: 'Wherever help is needed (recommended)',
            hint: 'You choose nothing. If you add projects later, they come first.',
          },
          {
            value: 'mine',
            label: 'Only projects that I choose',
            hint: 'You name them after these questions.',
          },
        ],
      };
    case 'plans':
      return { ...yesNo(ASK_PLANS, ABOUT_PLANS), only: [PLANS_BRIEFLY] };
    case 'agent':
      return {
        ask: withTests(draft) ? 'What should do the rest, besides the tests?' : 'What should do the work?',
        about: whichAreHere(agents),
        only: [
          agents.found.length > 0
            ? `Found by file name, nothing was started: ${agents.found.join(', ')}.`
            : 'No known AI assistant was found on this computer.',
          ...(agents.blocked.length > 0 ? [`${listed(agents.blocked)} cannot work here yet.`] : []),
          `Until you choose one, ${without(draft)}.`,
        ],
        choices: agents.choices.map(({ value, ...choice }) =>
          value === null
            ? { value: LATER, ...choice, hint: `Until then, ${without(draft)}.` }
            : { value, ...choice },
        ),
      };
    case 'amount':
      return {
        ask: 'How many jobs a week?',
        // In one piece, because a form has three rows for it.
        about: [
          [
            ...(byAssistant(draft) && agentIn(draft) !== null ? [ABOUT_COST] : []),
            ...(writes(draft) && withTests(draft) ? [ABOUT_MINUTES] : []),
          ].join(' '),
        ].filter(Boolean),
        choices: [
          { value: 'small', label: 'One, at most 15 minutes' },
          { value: 'medium', label: 'Two, at most 20 minutes each' },
          { value: OWN, label: 'Choose my own numbers' },
        ],
      };
    case 'network':
      return yesNo('May this program contact the board?', CONSENT_TEXT.network, NEEDED);
    case 'agent_use':
      return {
        ...yesNo(
          `May ${workerName(agentIn(draft))} work on jobs?`,
          CONSENT_TEXT.agentUse,
          ...PLAN_NOTICE,
          `You can say no. Then ${without(draft)}.`,
        ),
        only: [
          `It works under your own account and terms, and uses your allowance or money. If an employer or school pays for it, ask them first. If you say no, ${without(draft)}.`,
        ],
      };
    case 'attribution':
      return yesNo('May your GitHub name be shown?', CONSENT_TEXT.attribution, NEEDED);
    case 'keep_images':
      return yesNo(
        'Do you want to keep what is downloaded for tests?',
        'It is removed after each job. If you keep it, the next job can start sooner, but it takes space on your disk.',
      );
  }
}

const whole = (text: string, min: number, max: number): number | null =>
  /^\d{1,4}$/.test(text.trim()) && Number(text) >= min && Number(text) <= max ? Number(text) : null;

/** A yes to plans raised the limit. Taking it back must not leave the larger one behind, so the amount is open again. */
const lowered = (before: Draft, after: Draft): Draft =>
  withPlans(before) && !withPlans(after) ? { ...after, amount: null } : after;

/** Null when no switch is on. That never means "any". */
export const withParts = (draft: Draft, parts: Part[]): Draft | null =>
  parts.length === 0 ? null : lowered(draft, { ...draft, help: parts });

/** A new draft with this answer in it. Refuses what is not one of the choices. */
export function withAnswer(...given: Parameters<typeof answered>): Draft {
  const after = answered(...given);
  return given[1] === 'amount' ? after : lowered(given[0], after);
}

function answered(
  draft: Draft,
  name: Exclude<QuestionName, 'help'>,
  answer: string,
  own: { jobs: string; minutes: string },
  agents: Agents,
): Draft {
  const { choices } = questionText(name, draft, agents);
  if (!choices.some(({ value }) => value === answer))
    throw new CliError(EXIT.usage, 'Please choose one of the answers.');
  if (name !== 'amount') {
    const yesOrNo = choices.every(({ value }) => value === 'yes' || value === 'no');
    return { ...draft, [name]: yesOrNo ? answer === 'yes' : answer };
  }
  if (answer !== OWN) return { ...draft, amount: AMOUNTS[answer]! };
  const [jobs, minutes] = [whole(own.jobs, 0, 50), whole(own.minutes, 1, 120)];
  if (jobs === null || minutes === null)
    throw new CliError(EXIT.usage, 'Please type two numbers: 0 to 50 jobs a week, 1 to 120 minutes each.');
  return { ...draft, amount: { jobs, minutes } };
}

const SHORT: Record<QuestionName, string> = {
  where: 'You help',
  help: 'You will',
  plans: 'Also suggest how to split large work',
  agent: 'The work is done by',
  amount: 'At most',
  network: 'Contact the board',
  agent_use: 'Your assistant may work on jobs',
  attribution: 'Your GitHub name is shown',
  keep_images: 'Downloads for tests',
};

/** "review and write changes, run tests", in one row of a form together with "You will". */
function helpText(parts: readonly Part[]): string {
  const changes = parts.filter((part) => part !== 'test').join(' and ');
  return [...(changes ? [`${changes} changes`] : []), ...(parts.includes('test') ? ['run tests'] : [])].join(
    ', ',
  );
}

/** Every question has its own line here, so that a new one cannot be shown with the words of another. */
function answerText(name: QuestionName, draft: Draft): string {
  if (draft[name] === null) return isPermission(name) ? 'yes' : 'not answered yet';
  switch (name) {
    case 'where':
      return draft.where === 'any' ? 'wherever help is needed' : 'only projects that you choose';
    case 'help':
      return helpText(draft.help!);
    case 'agent':
      return workerName(agentIn(draft));
    case 'amount': {
      const minutes = Math.max(draft.amount!.minutes, withPlans(draft) ? PLAN_NEEDS.minutes : 0);
      return amountText({ ...draft.amount!, minutes });
    }
    case 'keep_images':
      return draft.keep_images ? 'stay on this computer' : 'removed after each job';
    case 'plans':
    case 'network':
    case 'agent_use':
    case 'attribution':
      return draft[name] ? 'yes' : 'no';
  }
}

/**
 * The answers in the order of the questions, for the last look and for whoever wants to change one. Splitting large work
 * is listed only once it is on, or with `plansToo` for somebody who names it.
 */
export const summaryOf = (
  draft: Draft,
  { plansToo = false } = {},
): { name: QuestionName; title: string; answer: string }[] =>
  [...questionsFor(draft), ...(matters(draft, 'keep_images') ? (['keep_images'] as const) : [])]
    .filter((name) => name !== 'plans' || plansToo || draft.plans === true)
    .map((name) => ({ name, title: SHORT[name], answer: answerText(name, draft) }));

/** False when an answer keeps every job away. Then the last question must not promise a start. */
export const canStart = (draft: Draft): boolean =>
  draft.network !== false &&
  draft.attribution !== false &&
  (withTests(draft) || (agentIn(draft) !== null && draft.agent_use !== false));

const capital = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}`;

function doesText(draft: Draft): string {
  const does = (draft.help ?? []).filter((part) => part !== 'test').map((part) => `${part}s`);
  return withPlans(draft) ? `${does.join(', ')} and splits up changes` : `${does.join(' and ')} changes`;
}

/**
 * What a yes to the last question means. Everything that it allows has to be in here, and has to fit into the three rows
 * that a form shows below the question.
 */
export function whatHappens(draft: Draft, nobodyHere = false): string[] {
  const agent = agentIn(draft);
  const most = `at most ${answerText('amount', draft)}`;
  const tests = 'Tests run projects’ code on this computer';
  const work = !byAssistant(draft)
    ? `${tests}, without an AI, ${most}.`
    : agent === null
      ? `${nobodyHere ? 'No assistant that can do the work is here yet' : 'You have not chosen an assistant yet'}, so ${without(draft)}.`
      : draft.agent_use === false
        ? `You do not allow ${workerName(agent)} to work, so ${without(draft)}.`
        : `${capital(workerName(agent))} ${doesText(draft)}${agent === 'simulated' ? '' : ' on your plan'}, ${most}.`;
  const [network, name] = [draft.network !== false, draft.attribution !== false];
  const refused = [...(network ? [] : ['the noticeboard']), ...(name ? [] : ['your GitHub name'])];
  return [
    [
      work,
      ...(byAssistant(draft) && withTests(draft) ? [`${tests}.`] : []),
      ...(network ? ['The noticeboard is contacted.'] : []),
      ...(name ? ['Your GitHub name is public.'] : []),
      ...(refused.length > 0 ? [`Without ${refused.join(' and ')} no job can start.`] : []),
    ].join(' '),
  ];
}

/**
 * "Question 2 of 4", with the last one counted. The number can change with an answer. Null for one that is only asked when
 * somebody changes it.
 */
export function placeOf(name: QuestionName | 'last', draft: Draft, agents: Agents): string | null {
  const all = [...questionsFor(draft).filter((one) => hasAChoice(one, agents)), 'last' as const];
  if (!all.includes(name as never)) return null;
  return `Question ${all.indexOf(name as never) + 1} of ${all.length}`;
}
