import {
  DEFAULT_CHECK_LABEL,
  DEFAULT_PLAN_LABEL,
  FEATURES,
  type Feature,
  OwnerSchema,
  type Policy,
  type TaskType,
  TEST_PROFILES,
  type TestProfile,
} from '@invitedhands/protocol';
import { defaultOf, type PolicyDraft, type Setting } from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { BY_AI, PROFILE_TEXT } from '../policy/describe.ts';
import { type Choice, safe } from '../terminal.ts';
import { BY_VOLUNTEER, type ProjectSetup } from './project.ts';
import { HINTS, LAW_IN_SHORT } from './words.ts';

/**
 * The first questions, the same ones at a terminal and on the page. The first one is what somebody would like, and nothing
 * is chosen there beforehand. Each of the others belongs to one of these wishes and has a recommended answer. Everything
 * else has a careful default, or comes from the files of the project, and can be changed under "details".
 */

export type Tests = 'found' | 'own' | Exclude<TestProfile, 'custom'>;
export type Which = NonNullable<Policy['checks']>['pull_requests'];
export type Amount = 'one' | 'few' | 'lot';
export type TestedBy = 'volunteer' | 'project';

interface Basics {
  /** Each one works without the others. */
  wants: Feature[];
  /** Only asked for work on issues, like what is sent and how much of it. */
  types: TaskType[];
  /** Only asked for checks of pull requests. */
  checks: Which;
  /** Only asked when something of it needs tests. */
  tested_by: TestedBy;
  submission: Policy['submission']['mode'];
  /** Only asked when something is sent. Null leaves the numbers as they are. */
  amount: Amount | null;
  /** GitHub names of the people whose AI makes the final check. Asked together with the amount, like the next one. */
  last_look: string[];
  /** And of those whose AI does the security review. Nobody in it means any volunteer. */
  security: string[];
}

export const ASK = {
  wants: 'What would you like?',
  types: 'What kind of work?',
  checks: 'Which pull requests?',
  tested_by: 'Who should run your tests?',
  submission: 'Should finished work really be sent to you?',
  amount: 'How much may reach you?',
  last_look: 'Whose AI makes the final check?',
  security: 'Whose AI does the security review?',
  tests: 'How do your tests run?',
  approvers: 'Whose label counts as approval?',
} as const;

type Way = 'hand' | 'ai';
/** Two equal ways to answer everything else. Both end on the same review. */
export const WAYS: Choice<Way>[] = [
  { value: 'hand', label: 'Continue. I decide the rest myself' },
  { value: 'ai', label: 'Continue. My AI reads the project and suggests the rest; I decide' },
];

/** The short ways, for somebody who wants only this. The recommended answers to the rest are taken. */
export type Short = 'only_watch' | 'only_checks';
export const SHORT: { value: Short; feature: Feature; label: string; hint: string }[] = [
  {
    ...{ value: 'only_checks', feature: 'checks', label: 'Only have waiting pull requests checked' },
    hint: 'You put a label on a pull request, whoever made it. The AI of volunteers reads it, and you get a report. Nobody writes changes for you.',
  },
  {
    ...{ value: 'only_watch', feature: 'watch', label: 'Only protect my project' },
    hint: 'You get a warning when a new version looks unusual, because somebody may have taken over your account. Switching it off again takes 14 days.',
  },
];
export const WANTS: Choice<Feature>[] = [
  {
    value: 'work',
    label: 'Volunteers work on issues that I mark',
    // The most important thing to know comes before the yes.
    hint: BY_AI,
  },
  {
    value: 'checks',
    label: 'Volunteers check pull requests before I read them',
    hint: 'Their AI reads the change, whoever made it, and you get a report.',
  },
  {
    value: 'plans',
    label: 'Volunteers suggest how to split large work',
    hint: 'You mark an issue that is too large for one change, and you decide about every part.',
  },
  {
    value: 'watch',
    label:
      'A warning when a new version of my project looks unusual, because somebody may have taken over my account (recommended)',
    hint: HINTS.watch!,
  },
  { value: 'cra', label: 'Help with the EU Cyber Resilience Act', hint: LAW_IN_SHORT },
];

export const TYPES: Choice<TaskType>[] = [
  { value: 'documentation', label: 'Documentation' },
  { value: 'tests', label: 'Writing tests' },
  { value: 'bugfix', label: 'Fixing bugs' },
  { value: 'improvement', label: 'Improving or adding features' },
];

export const WHICH: Choice<Which>[] = [
  {
    value: 'labelled',
    label: 'Those that I mark',
    hint: `You mark one with the label "${DEFAULT_CHECK_LABEL}", whoever made it. It is checked once.`,
  },
  {
    value: 'outside',
    label: 'Every new one from outside, and those that I mark',
    hint: 'From outside means: by people who are not members of your project.',
  },
];
/** An existing file can hold a choice that the question does not offer by itself. */
export const whichChoices = (now: Which): Choice<Which>[] =>
  now === 'all'
    ? [{ value: 'all', label: 'As it is now: every new one, also by members, except by bots' }, ...WHICH]
    : WHICH;

export const TESTED_BY = {
  volunteer: 'A volunteer',
  project: 'My project does it itself on every pull request',
} as const;
/** Whoever leaves the tests to their project should know the price before. */
export const BY_PROJECT_PRICE =
  'It is faster, because each change and each check needs one volunteer less. But volunteers can send you a change that fails your tests, and for new contributors GitHub waits for your click before it runs them.';

/**
 * A check is about a pull request that is there already. When the project has run its tests on it, no volunteer has to
 * do it again.
 */
export const firstTester = (setup: ProjectSetup, wants: readonly Feature[]): TestedBy =>
  !setup.answered && !wants.includes('work') && setup.facts.tests_pull_requests
    ? 'project'
    : basicsNow(setup).tested_by;

/** `first`: the one that stands first. */
export function testedByChoices({ facts }: ProjectSetup, first: TestedBy = 'volunteer'): Choice<TestedBy>[] {
  const runs = facts.on_pull_request;
  const choices: Choice<TestedBy>[] = [
    {
      value: 'volunteer',
      label: TESTED_BY.volunteer,
      hint: 'On their computer, in a closed box without a network. You get no change by volunteers that fails there.',
    },
    {
      value: 'project',
      label: TESTED_BY.project,
      hint: [
        runs
          ? `${safe(runs.path, 200)} runs on pull requests already. Please check that it runs your tests.`
          : 'I found no tests in .github/workflows that run on pull requests. If nothing else runs them, nobody runs any tests.',
        BY_PROJECT_PRICE,
      ].join(' '),
    },
  ];
  return first === 'project' ? choices.reverse() : choices;
}

export const NUMBERS: Record<
  Amount,
  { open: number; week: number; at_once: number; checks_a_week: number | null }
> = {
  one: { open: 1, week: 1, at_once: 1, checks_a_week: null },
  few: { open: 3, week: 5, at_once: 3, checks_a_week: 25 },
  lot: { open: 10, week: 25, at_once: 10, checks_a_week: 100 },
};
export const AMOUNTS: Choice<Amount>[] = [
  {
    value: 'one',
    label: 'One at a time',
    hint: 'While one waits for you, nothing new starts. At most one a week.',
  },
  {
    value: 'few',
    label: 'A few',
    hint: 'While three wait for you, nothing new starts. At most five a week.',
  },
  {
    value: 'lot',
    label: 'A lot, we are a team',
    hint: 'While ten wait for you, nothing new starts. At most 25 a week.',
  },
];
/** An existing file can hold numbers that the question does not offer. */
export const amountChoices = (now: Amount | null): Choice<Amount | null>[] =>
  now === null ? [{ value: null, label: 'As it is now, with my own numbers' }, ...AMOUNTS] : AMOUNTS;

export const SUBMISSIONS: Choice<Basics['submission']>[] = [
  {
    value: 'preview',
    label: 'Only a preview first',
    hint: 'Nothing is sent to you. You read finished changes in a list: on a page of the noticeboard, or with "invitedhands inbox". You can change this at any time.',
  },
  {
    value: 'verified_only',
    label: 'Yes, send it',
    hint: 'It comes as a pull request from the GitHub account of a volunteer. You accept it or not.',
  },
];
/** The same three answers for both checks. */
export type Whose = 'anybody' | 'chosen' | 'me';
const whose = (hints: Record<Whose, string>): Choice<Whose>[] => [
  { value: 'anybody', label: 'Any volunteer', hint: hints.anybody },
  { value: 'chosen', label: 'People I choose', hint: hints.chosen },
  { value: 'me', label: 'Only me', hint: hints.me },
];
/** How the checks begin that a policy gives to this maintainer. `possible`: this computer could do them by itself. */
export type Mine = 'by_itself' | 'possible' | 'typed';
const STARTS: Record<Mine, string> = {
  by_itself: 'It starts by itself, as you allowed. You cannot check your own work.',
  possible:
    'When you have saved your policy, one command lets it start by itself. Without that you type "invitedhands work", and work waits until then. You cannot check your own work.',
  typed:
    'It does not start by itself: you type "invitedhands work". Work waits until then, and you cannot check your own work.',
};
export const lastLooks = (mine: Mine): Choice<Whose>[] =>
  whose({
    anybody: 'Then nothing comes after the reviews by volunteers.',
    chosen:
      'It comes last, when everything else has passed. Their AI does it, and one of them is enough. They take part with this program, too.',
    me: `It comes last, when everything else has passed. Your AI does it with Claude Code, on your computer, and that uses some of your AI plan. ${STARTS[mine]}`,
  });
export const LAST_LOOKS = lastLooks('typed');
/** The same, without a command for each change. Only where this computer can do that, and never chosen beforehand. */
export const myselfAlone = (about: string): Choice<'me_alone'> => ({
  value: 'me_alone',
  label: 'Only me, and my AI does it by itself, in the background',
  hint: `It comes last, when everything else has passed. ${about}`,
});
export const ABOUT_LAST_LOOK =
  'While few people take part, somebody could review their own change with several accounts. This check protects you from that, because you choose who makes it.';
const NO_AI_HERE = 'Claude Code was not found on this computer, so you cannot make it yourself from here.';
export const aboutLastLook = (has_ai: boolean): string =>
  has_ai ? ABOUT_LAST_LOOK : `${ABOUT_LAST_LOOK} ${NO_AI_HERE}`;
export const SECURITY_REVIEWS = whose({
  anybody: 'It is one of the reviews that every change gets.',
  chosen: 'Their AI does it, and one of them is enough. They take part with this program, too.',
  me: 'Your AI does it, on your computer and with your own AI plan. Work waits while you are away.',
});
export const YOUR_NAME = 'Your GitHub name';
export const THEIR_NAMES = 'Their GitHub names, with a space between them';
/** For whoever wanted others and named one person. */
export const ONLY_ONE =
  'That is only one person. Work waits while they are away, and nobody checks their own work. You can name more people later.';

/** `me`: the GitHub name of this person, when the program knows it. */
export function whoseNow(names: readonly string[], me: string | null): Whose {
  const [first, ...others] = names;
  if (first === undefined) return 'anybody';
  return others.length === 0 && (!me || first.toLowerCase() === me.toLowerCase()) ? 'me' : 'chosen';
}

/**
 * What is chosen beforehand for the final check. As long as work stays a preview, nobody was asked. Without an assistant
 * here the own name would only hold everything up.
 */
export function firstLastLook(
  setup: ProjectSetup,
  { submission, last_look }: Basics,
  { me, has_ai }: { me: string | null; has_ai: boolean },
): { whose: Whose; why: 'kept' | 'recommended' } {
  const whose = whoseNow(last_look, me);
  if ((setup.answered && submission !== 'preview') || whose !== 'anybody') return { whose, why: 'kept' };
  return { whose: has_ai ? 'me' : 'anybody', why: 'recommended' };
}

/** Refuses an answer that names nobody. */
export function namesFor(answer: Whose, text: string): string[] {
  if (answer === 'anybody') return [];
  const names = logins(text);
  if (names.length === 0) throw new CliError(EXIT.usage, 'This needs a GitHub name.');
  if (answer === 'me' && names.length > 1)
    throw new CliError(EXIT.usage, 'With "Only me", write one GitHub name.');
  return names;
}

export const APPROVERS_NOTE = 'Labels applied by bots or issue templates never count.';

const valuesOf = (draft: PolicyDraft, setting: 'test_plan.tests' | 'test_plan.checks'): string[] =>
  draft[setting]?.map(({ value }) => value) ?? [];

function foundText(found: PolicyDraft): string {
  const profile = found['quality.test_profile']![0]!.value;
  if (profile !== 'custom') return PROFILE_TEXT[profile as TestProfile];
  const commands = [...valuesOf(found, 'test_plan.tests'), ...valuesOf(found, 'test_plan.checks')];
  const image = found['test_plan.image']?.[0]?.value.replace(/^docker\.io\/library\/|@.*$/g, '');
  return `${commands
    .slice(0, 4)
    .map((run) => `"${safe(run, 80)}"`)
    .join(', ')}${commands.length > 4 ? ' and more' : ''}, in a container with ${image}`;
}

/** Only asked when the wanted help needs tests and none were found. Otherwise it is one of the details. */
export function testChoices(setup: ProjectSetup): Choice<Tests>[] {
  const found = setup.foundTests;
  return [
    ...(found ? [{ value: 'found' as const, label: `As found in your project: ${foundText(found)}` }] : []),
    ...TEST_PROFILES.flatMap((name): Choice<Tests>[] =>
      name === 'custom' || name === 'docs-only' ? [] : [{ value: name, label: PROFILE_TEXT[name] }],
    ),
    { value: 'own', label: 'Another way, in any language: I name the commands' },
    { value: 'docs-only', label: 'There are none. Then volunteers can only help with documentation' },
  ];
}

export function logins(text: string): string[] {
  const names = text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((name) => name.replace(/^@/, ''));
  const bad = names.find((name) => !OwnerSchema.safeParse(name).success);
  if (bad !== undefined) throw new CliError(EXIT.usage, `"${safe(bad, 60)}" is not a GitHub name.`);
  return [...new Set(names)].slice(0, 20);
}

type Wanted = Pick<Basics, 'wants' | 'types'>;
/** Somebody writes or reads code, so it matters what this program found in the project. */
const onCode = ({ wants }: Pick<Basics, 'wants'>): boolean =>
  wants.includes('work') || wants.includes('checks');
export const needsTests = ({ wants, types }: Wanted): boolean =>
  wants.includes('checks') || (wants.includes('work') && types.some((type) => type !== 'documentation'));
/** Whether the AI of anybody works for the project. Otherwise nobody needs to know anything about it. */
export const wantsHelp = ({ wants }: Pick<Basics, 'wants'>): boolean =>
  onCode({ wants }) || wants.includes('plans');
/** That is a page with questions, and needs no file in the project. */
export const onlyLaw = ({ wants }: Pick<Basics, 'wants'>): boolean =>
  wants.length === 1 && wants[0] === 'cra';

const CHECKS: Setting[] = [
  'checks.eligible_labels',
  'checks.pull_requests',
  'checks.max_per_week',
  'checks.max_active',
];
const PLANS: Setting[] = ['plans.eligible_labels', 'plans.max_active'];
const TRUSTED: Setting = 'quality.trusted_reviewers';
const SECURITY: Setting = 'quality.security_reviewers';
/** Everything here is only about work on issues. */
const WORK: Setting[] = [
  'tasks.types',
  'tasks.max_active',
  'submission.mode',
  'submission.max_open_pull_requests',
  'submission.max_pull_requests_per_week',
];
/** What the first questions decide. An assistant cannot bring it up again. */
const SETTLED: Setting[] = [...WORK, BY_VOLUNTEER, ...CHECKS, ...PLANS, 'cra', 'watch'];

/** The answers that fit the setup as it is. For a new one, no wish at all, and the recommended rest. */
export function basicsNow(setup: ProjectSetup): Basics {
  const recommended: Basics = {
    wants: [],
    types: setup.foundTests ? ['documentation', 'tests', 'bugfix'] : ['documentation'],
    ...{ checks: 'labelled', tested_by: 'volunteer', submission: 'preview', amount: 'one' },
    ...{ last_look: [], security: [] },
  };
  if (!setup.answered) return recommended;
  const now = setup.counted();
  const value = (setting: Setting): string => (now[setting] ?? [])[0]?.value ?? defaultOf(setting)[0] ?? '';
  const types = (now['tasks.types'] ?? []).map((entry) => entry.value as TaskType);
  const on: Record<Feature, boolean> = {
    work: types.length > 0,
    // Without checks in the file there is no default for them either.
    checks: CHECKS.some((setting) => now[setting]),
    plans: PLANS.some((setting) => now[setting]),
    cra: setup.asked_about_law || value('cra') === 'true',
    watch: value('watch') === 'true',
  };
  const answers: Basics = {
    ...recommended,
    wants: FEATURES.filter((feature) => on[feature]),
    checks: (value('checks.pull_requests') || 'labelled') as Which,
    tested_by: setup.testedByProject ? 'project' : 'volunteer',
  };
  if (!on.work) return answers;
  const [open, week] = [
    Number(value('submission.max_open_pull_requests')),
    Number(value('submission.max_pull_requests_per_week')),
  ];
  const fits = ({ value: name }: Choice<Amount>): boolean =>
    NUMBERS[name].open === open && NUMBERS[name].week === week;
  return {
    ...answers,
    types,
    submission: value('submission.mode') as Basics['submission'],
    amount: AMOUNTS.find(fits)?.value ?? null,
    last_look: (now[TRUSTED] ?? []).map((entry) => entry.value),
    security: (now[SECURITY] ?? []).map((entry) => entry.value),
  };
}

type Answered = [setting: Setting, values: string[]];
const same = (a: readonly string[], b: readonly string[]): boolean =>
  [...a].sort().join() === [...b].sort().join();
const nothing = (settings: readonly Setting[]): Answered[] => settings.map((setting) => [setting, []]);
const several = (at_once: number): string[] => (at_once > 1 ? [String(at_once)] : []);

/** `before` is null when nothing of the kind was wanted until now, so every answer counts. */
function aboutWork(now: Basics, before: Basics | null): Answered[] {
  const { types, submission, amount, last_look, security } = now;
  const answers: Answered[] = [];
  if (!before || !same(types, before.types)) answers.push(['tasks.types', types]);
  if (amount !== null && amount !== before?.amount) {
    const { open, week, at_once } = NUMBERS[amount];
    answers.push(
      ['submission.max_open_pull_requests', [String(open)]],
      ['submission.max_pull_requests_per_week', [String(week)]],
      ['tasks.max_active', several(at_once)],
    );
  }
  if (submission !== before?.submission) answers.push(['submission.mode', [submission]]);
  if (!same(last_look, before?.last_look ?? [])) answers.push([TRUSTED, last_look]);
  if (!same(security, before?.security ?? [])) answers.push([SECURITY, security]);
  return answers;
}

function aboutChecks(
  setup: ProjectSetup,
  { checks, amount }: Basics,
  before: Pick<Basics, 'checks' | 'amount'> | null,
): Answered[] {
  const answers: Answered[] = [];
  // A label of their own stays.
  if (!setup.counted()['checks.eligible_labels'])
    answers.push(['checks.eligible_labels', [DEFAULT_CHECK_LABEL]]);
  const other = checks !== before?.checks;
  if (other) answers.push(['checks.pull_requests', checks === 'labelled' ? [] : [checks]]);
  if (amount === null || (!other && amount === before?.amount)) return answers;
  const { at_once, checks_a_week } = NUMBERS[amount];
  return [
    ...answers,
    ['checks.max_active', several(at_once)],
    ['checks.max_per_week', checks !== 'labelled' && checks_a_week ? [String(checks_a_week)] : []],
  ];
}

/** Only what differs from the answers before, so that a form nobody touched changes nothing in an existing file. */
export function applyBasics(setup: ProjectSetup, answers: Basics): void {
  const before = setup.answered ? basicsNow(setup) : null;
  const { wants, tested_by, submission } = answers;
  const on = (feature: Feature): boolean => wants.includes(feature);
  const had = (feature: Feature): boolean => before?.wants.includes(feature) === true;
  // A new setup begins with everything that was found.
  if (onCode(answers) !== (before === null || onCode(before))) setup.keepFound(onCode(answers));
  setup.asked_about_law = on('cra');
  setup.wished = true;

  const given: Answered[] = [];
  if (on('work')) given.push(...aboutWork(answers, had('work') ? before : null));
  else if (!before || had('work')) given.push(...nothing([...WORK, TRUSTED, SECURITY]));
  if (on('checks')) given.push(...aboutChecks(setup, answers, had('checks') ? before : null));
  else if (!before || had('checks')) given.push(...nothing(CHECKS));
  if (on('plans') !== had('plans'))
    given.push(...(on('plans') ? [[PLANS[0]!, [DEFAULT_PLAN_LABEL]] satisfies Answered] : nothing(PLANS)));
  if (on('watch') !== had('watch')) given.push(['watch', on('watch') ? ['true'] : []]);
  // These questions are part of a review, so they need one.
  given.push(['cra', on('cra') && onCode(answers) ? ['true'] : []]);

  const [tests, tests_before] = [needsTests(answers), before !== null && needsTests(before)];
  const byProject = tests ? tested_by === 'project' : setup.testedByProject;
  if (byProject !== setup.testedByProject) given.push([BY_VOLUNTEER, byProject ? ['false'] : []]);
  // Documentation needs no tests, and without them every volunteer can help.
  if (onCode(answers) && !tests && (!before || !onCode(before) || tests_before))
    given.push(['quality.test_profile', ['docs-only']], ['test_plan.checks', []]);
  else if (tests && before && !tests_before && !setup.testsKnown) given.push(['quality.test_profile', []]);
  // Nobody is asked about it for a preview, so an assistant may still bring it up.
  setup.settle(given, on('work') && submission === 'preview' ? SETTLED : [...SETTLED, TRUSTED]);
  if (tests && !byProject && !setup.testsKnown) setup.useFoundTests(false);
}

/** What a short way chose, in one sentence when the person has to look at something. */
export function applyShort(setup: ProjectSetup, wants: Feature[]): string | null {
  const tested_by = firstTester(setup, wants);
  applyBasics(setup, { ...basicsNow(setup), wants, tested_by });
  return wants.includes('checks') && tested_by === 'project'
    ? `Your project runs its own tests on pull requests, in ${safe(setup.facts.on_pull_request?.path ?? '', 200)}. So no volunteer runs them, and a check needs two volunteers and not three.`
    : null;
}

/** An unusual project: a volunteer has to run its tests, and nobody knows yet how. */
export function testsMissing(setup: ProjectSetup): boolean {
  if (setup.testedByProject || setup.testsKnown) return false;
  const now = basicsNow(setup);
  if (needsTests({ ...now, wants: now.wants.filter((want) => want === 'work') })) return true;
  return needsTests(now) && !setup.counted()['quality.test_profile'] && !setup.checkedBefore;
}

export function applyTests(setup: ProjectSetup, tests: Tests): void {
  if (tests === 'found') {
    setup.useFoundTests();
    return;
  }
  setup.change('quality.test_profile', [tests === 'own' ? 'custom' : tests]);
  if (tests !== 'docs-only') return;
  setup.change('test_plan.checks', []);
  // Without tests, every other kind of work would wait forever.
  if (testsMissing(setup)) setup.settle([['tasks.types', ['documentation']]], SETTLED);
}

export interface Terms {
  terms: string;
  contributions_per_month: number;
  applies_to: string;
  alternative_url: string | null;
}

export function applyTerms(setup: ProjectSetup, terms: Terms | null): void {
  setup.change('invitation.condition.terms', terms ? [terms.terms] : []);
  setup.change(
    'invitation.condition.contributions_per_month',
    terms ? [String(terms.contributions_per_month)] : [],
  );
  setup.change('invitation.condition.applies_to', terms ? [terms.applies_to] : []);
  setup.change('invitation.condition.alternative_url', terms?.alternative_url ? [terms.alternative_url] : []);
  setup.change('invitation.mode', terms ? ['license_condition'] : []);
}
