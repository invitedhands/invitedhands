import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { Cancelled } from '../errors.ts';
import { plural } from '../terminal.ts';
import type { Form, Question, Typist } from './person.ts';
import {
  agreed,
  answersOf,
  canStart,
  type Draft,
  draftOf,
  helpForm,
  NOT_ALLOWED,
  NOTHING,
  nextPermission,
  nextQuestion,
  noneCanWork,
  OWN,
  placeOf,
  type QuestionName,
  questionText,
  summaryOf,
  whatHappens,
  whyNoAssistant,
  withAnswer,
  withoutAsking,
  withParts,
} from './questions.ts';
import {
  ABOUT_PLANS,
  type Agents,
  type Answers,
  agentsHere,
  CONSENT_TEXT,
  KEEPS_LOG,
  needsAssistant,
  PART_NAMES,
  PLAN_NEEDS,
  PLAN_NOTICE,
  partsText,
  runsTests,
  workerName,
} from './setup.ts';

/** Asks the questions of `setup`, at a terminal and in the forms of an assistant, in the same order and words. */

export const setupStop = (): Cancelled => new Cancelled('Nothing was saved.');

async function choose<T extends string>(person: Typist, question: Question<T>): Promise<T> {
  const answer = await person.choose(question);
  if (answer === null) throw setupStop();
  return answer;
}

const AMOUNT: Form = {
  facts: ['How much at most? You can change it at any time.'],
  fields: [
    { name: 'jobs', label: 'Jobs a week', whole: { min: 0, max: 50 } },
    { name: 'minutes', label: 'Minutes for each job', whole: { min: 1, max: 120 } },
  ],
};

const MOST_TRIES = 5;

async function askHelp(person: Typist, draft: Draft, agents: Agents, place: string): Promise<Draft> {
  const form = helpForm(draft, agents, place);
  for (let tries = 0; tries < MOST_TRIES; tries++) {
    const typed = await person.fill(
      tries === 0 ? form : { ...form, facts: ['Nothing is switched on. Please choose at least one.'] },
    );
    const next =
      typed &&
      withParts(
        draft,
        PART_NAMES.filter((part) => typed[part] === 'yes'),
      );
    if (next) return next;
    if (!typed) break;
  }
  throw setupStop();
}

async function askOne(
  person: Typist,
  name: QuestionName,
  draft: Draft,
  agents: Agents,
  { place = '', first = [] }: { place?: string; first?: string[] } = {},
): Promise<Draft> {
  if (name === 'help') return askHelp(person, draft, agents, place);
  const { ask, about, only = about, choices } = questionText(name, draft, agents);
  const facts = [...first, ...about];
  const answer = await choose(person, {
    facts: facts.length > 0 ? ['', ...facts] : [],
    only,
    ask: `${place}${ask}`,
    choices,
  });
  if (answer !== OWN) return withAnswer(draft, name, answer, { jobs: '', minutes: '' }, agents);
  const own = await person.fill(AMOUNT);
  if (own === null) throw setupStop();
  return withAnswer(draft, name, answer, { jobs: own.jobs!, minutes: own.minutes! }, agents);
}

/**
 * Whatever is open and has something to choose here. Only the last question is left then. The first setup counts its
 * questions, and `about` is there only then. A terminal shows it before them, and an assistant says it before its forms.
 */
async function askOpen(person: Typist, start: Draft, agents: Agents, about?: string[]): Promise<Draft> {
  let draft = withoutAsking(start, agents);
  for (let name = nextQuestion(draft); name !== null; name = nextQuestion(draft)) {
    const place = about && placeOf(name, draft, agents);
    const first = name === 'where' && about ? { first: about } : {};
    draft = await askOne(person, name, draft, agents, {
      ...(place ? { place: `${place}. ` } : {}),
      ...first,
    });
    draft = withoutAsking(draft, agents);
  }
  return draft;
}

const NO_MORE = 'nothing';

async function whichOne(person: Typist, draft: Draft): Promise<QuestionName | null> {
  const picked = await choose<QuestionName | typeof NO_MORE>(person, {
    ...{ facts: [], only: [] },
    ask: 'What do you want to change?',
    choices: [
      ...summaryOf(draft).map(({ name, title, answer }) => ({ value: name, label: `${title}: ${answer}` })),
      { value: NO_MORE, label: 'Nothing more' },
    ],
  });
  return picked === NO_MORE ? null : picked;
}

/** Only what the person wants to change, and what became a question because of it. */
async function askChanges(person: Typist, start: Draft, agents: Agents): Promise<Draft> {
  let draft = start;
  for (;;) {
    const name = await whichOne(person, draft);
    if (name === null) return askOpen(person, draft, agents);
    draft = await askOpen(person, await askOne(person, name, draft, agents), agents);
  }
}

/** Nothing is saved, and nothing is allowed, before a yes to this last question. */
async function askLast(person: Typist, start: Draft, agents: Agents, isFirst: boolean): Promise<Answers> {
  let draft = start;
  for (;;) {
    const only = whatHappens(draft, noneCanWork(agents));
    const next = await choose(person, {
      ...{ facts: ['', ...whyNoAssistant(draft, agents), ...only], only },
      ask: `${isFirst ? `${placeOf('last', draft, agents)}. ` : ''}Is this right?`,
      choices: [
        { value: 'save', label: isFirst && canStart(draft) ? 'Yes, start helping' : 'Yes, save it' },
        { value: 'change', label: 'Change an answer' },
        { value: 'stop', label: 'Stop without saving' },
      ],
    });
    if (next === 'save') return answersOf(agreed(draft));
    if (next === 'stop') throw setupStop();
    draft = await askChanges(person, draft, agents);
  }
}

export async function askAnswers(
  ctx: Context,
  person: Typist,
  before: Config | null,
  { about, moved = false }: { about: string[]; moved?: boolean },
): Promise<Answers> {
  const agents = await agentsHere(ctx);
  const draft = before
    ? await askChanges(person, { ...draftOf(before), ...(moved ? NOT_ALLOWED : {}) }, agents)
    : await askOpen(person, NOTHING, agents, about);
  return askLast(person, draft, agents, before === null);
}

/** For another board. The answers stay, and everything that somebody allowed is asked for again. */
export async function askAgain(ctx: Context, person: Typist, before: Config): Promise<Answers> {
  const agents = await agentsHere(ctx);
  const draft = await askOpen(person, { ...draftOf(before), ...NOT_ALLOWED }, agents);
  return askLast(person, draft, agents, false);
}

/** One answer, with the one of now above it, and whatever becomes a question because of it. */
export async function askOneChange(
  ctx: Context,
  person: Typist,
  before: Config,
  wanted: QuestionName | null,
): Promise<Answers> {
  const agents = await agentsHere(ctx);
  const draft = draftOf(before);
  // Also what the list leaves out, for somebody who asks for it by name.
  const listed = summaryOf(draft, { plansToo: true });
  const known = listed.find(({ name }) => name === wanted);
  const name = known ? known.name : await whichOne(person, draft);
  if (name === null) throw setupStop();
  const { answer } = listed.find((item) => item.name === name)!;
  const changed = await askOne(person, name, draft, agents, { place: `Now: ${answer}. ` });
  let all = await askOpen(person, changed, agents);
  // There is no last question here, so a new permission is asked for on its own.
  for (let open = nextPermission(all); open !== null; open = nextPermission(all))
    all = await askOne(person, open, all, agents);
  return answersOf(all);
}

/** Every answer and every permission in full. `file` is where it is saved. */
export function summary(answers: Answers, board: string | null, file: string): string[] {
  const { roles, plans, adapter, agentUse, minutes } = answers;
  const permission = (given: boolean, text: string): string => `  ${given ? 'yes' : 'no '}  ${text}`;
  return [
    `  You will: ${partsText(roles, plans)}`,
    `  For: ${answers.wherever === false ? 'only projects that you choose' : 'any project that asks for help'}`,
    ...(needsAssistant(roles) ? [`  Work is done by: ${workerName(adapter)}`] : []),
    `  At most: ${plural(answers.jobs, 'job')} a week, ${plural(plans ? Math.max(minutes, PLAN_NEEDS.minutes) : minutes, 'minute')} each`,
    ...(plans
      ? [permission(true, `Suggest how large work can be split into small parts. ${ABOUT_PLANS}`)]
      : []),
    ...(needsAssistant(roles)
      ? [permission(runsTests({ roles }), 'Run tests of projects on this computer.')]
      : []),
    ...(runsTests({ roles })
      ? [
          permission(
            answers.keepImages,
            'Keep what is downloaded for tests, instead of removing it after each job.',
          ),
        ]
      : []),
    permission(answers.network, CONSENT_TEXT.network),
    ...(agentUse || (needsAssistant(roles) && adapter !== null)
      ? [permission(agentUse, [CONSENT_TEXT.agentUse, ...PLAN_NOTICE].join(' '))]
      : []),
    permission(answers.attribution, CONSENT_TEXT.attribution),
    `  ${KEEPS_LOG}`,
    ...(board ? [`  Noticeboard: ${board}`] : []),
    `  Saved in: ${file}`,
    '  You can change each answer at any time.',
  ];
}
