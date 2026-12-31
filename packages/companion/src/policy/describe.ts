import {
  accountsNeeded,
  andList,
  FEATURES,
  type Feature,
  featuresOf,
  ownChecksAfter,
  PLATFORM_LIMITS,
  type Policy,
  PRODUCT,
  plannedCommands,
  type TaskType,
  type TestProfile,
  untested,
} from '@invitedhands/protocol';
import { plural } from '../terminal.ts';

export const TYPE_TEXT: Record<TaskType, string> = {
  documentation: 'documentation',
  tests: 'tests',
  bugfix: 'bug fixes with a test that proves them',
  improvement: 'other improvements, such as a small feature or clearer code',
};

export const PROFILE_TEXT: Record<TestProfile, string> = {
  'docs-only': 'No tests are run. Only documentation files can change.',
  'node-test': 'Tests run with "node --test".',
  'npm-test': 'Tests run with "npm test", after an install from package-lock.json without install scripts.',
  'python-unittest': 'Tests run with "python -m unittest".',
  'python-pytest': 'Tests run with "pytest".',
  custom: 'Tests run with your own commands.',
};
/** For all tests and checks together, once through, when the policy names no limit. The runner keeps the same number. */
export const DEFAULT_MINUTES = 10;
/** For writing alone, when tests run as well. With less left, the runner starts no assistant, and it keeps the same number. */
export const MINUTES_TO_WRITE = 10;

/** Any one of them is enough. */
const either = (labels: string[]): string => labels.map((label) => `"${label}"`).join(' or ');

/** What a file can switch on, in the words of its owner. */
const FEATURE_TEXT: Record<Feature, string> = {
  work: 'work on issues that you mark',
  checks: 'checks of pull requests',
  plans: 'suggestions how to split large work',
  cra: 'questions based on the Cyber Resilience Act in every security review of code',
  watch: 'a warning when a new version looks unusual',
};
export const NOTHING_ON = 'This file switches nothing on yet.';

/** Whoever reads the file sees what they have and what they do not have. A pause is said somewhere else. */
export function describeSwitches(policy: Policy): string[] {
  const on = featuresOf({ ...policy, enabled: true });
  const off = FEATURES.filter((feature) => !on.includes(feature));
  const named = (features: readonly Feature[]): string => andList(features.map((one) => FEATURE_TEXT[one]));
  return [
    on.length > 0 ? `Switched on: ${named(on)}.` : NOTHING_ON,
    ...(on.length > 0 && off.length > 0 ? [`Not switched on: ${named(off)}.`] : []),
  ];
}

const isPaused = ({ enabled, watch }: Policy): string[] =>
  enabled
    ? []
    : [
        `Everything is paused, because "enabled" is false.${watch ? ' Only the warning about unusual versions goes on.' : ''}`,
      ];

const aboutWatch = ({ watch }: Policy): string[] =>
  watch
    ? [
        'Your own computer and those of volunteers look at the new versions of your packages at npm, and warn when one looks unusual. Switching this off takes 14 days.',
      ]
    : [];

/** Which pull requests are checked, and how one is marked. */
function aboutChecks(checks: NonNullable<Policy['checks']>): string {
  const label = `the label ${either(checks.eligible_labels)}`;
  if (checks.pull_requests === 'labelled')
    return `When you put ${label} on an existing pull request, volunteers check it once, whoever wrote it. Nothing is posted on GitHub.`;
  const which =
    checks.pull_requests === 'outside'
      ? 'every new pull request by somebody who is not a member of your project'
      : 'every new pull request, except those by bots';
  return `Volunteers check ${which}, at most ${checks.max_per_week} a week. ${label[0]!.toUpperCase()}${label.slice(1)} asks for one more. Nothing is posted on GitHub.`;
}

export const aboutAmount = ({ submission }: Policy): string =>
  `While ${plural(submission.max_open_pull_requests, 'pull request')} of ours ${submission.max_open_pull_requests === 1 ? 'waits' : 'wait'} for you, nothing new starts. At most ${submission.max_pull_requests_per_week} a week.`;

/** Said with its price, because everything waits for these people. */
function aboutNamed({
  quality: { security_reviewers: security, trusted_reviewers: trusted, final_checks: finals = 1 },
}: Policy): string[] {
  const whose = (names: readonly string[], wanted: number): [who: string, wait: string] => {
    const some = wanted === 1 ? 'one' : String(wanted);
    return names.length === 1
      ? [names[0]!, 'Work waits until that person has time.']
      : [
          `${some} of these people: ${andList([...names])}`,
          `Work waits until ${some} of them ${wanted === 1 ? 'has' : 'have'} time.`,
        ];
  };
  const take = 'They take part with this program, like every volunteer.';
  const lines: string[] = [];
  if (security) {
    const [who, wait] = whose(security, 1);
    lines.push(
      `The security review of every change is done by the AI of ${who}, again for each version. ${wait} ${take}`,
    );
  }
  if (trusted) {
    const [who, wait] = whose(trusted, finals);
    lines.push(
      `The final check of every change is made by the AI of ${who}, after everything else has passed. Nobody checks their own work. ${wait} ${take}`,
    );
  }
  return lines;
}

/** As long as the file does not say it. */
export const DAYS_FOR_VOLUNTEERS = PLATFORM_LIMITS.ownChecksAfterDays;

/** People of the project can merge what they want anyway. So what counts is that nobody takes it for a look by strangers. */
function aboutOwnChecks(policy: Policy): string {
  const days = ownChecksAfter(policy);
  if (days === null) return 'Only volunteers check. If nobody comes, a change waits for at most 14 days.';
  const from =
    days === 0
      ? 'You need not wait for volunteers: your own AI may do the checks right away.'
      : `If no volunteer comes within ${plural(days, 'day')}, your own AI may finish the checks.`;
  const { security_reviewers: security, trusted_reviewers: trusted } = policy.quality;
  const stays = [...(security ? ['security review'] : []), ...(trusted ? ['final check'] : [])];
  const people =
    stays.length > 0
      ? `the owner of the project, whoever put the label on, and the people whom you named. The ${stays.join(' and the ')} ${stays.length > 1 ? 'stay' : 'stays'} with those whom you named for ${stays.length > 1 ? 'them' : 'it'}`
      : 'the owner of the project and whoever put the label on';
  return `${from} That holds for ${people}. The pull request or the report always says who checked.`;
}

/** Only for somebody who chose other numbers. The usual ones stand in the guide. */
function aboutRounds({ quality }: Policy): string[] {
  const { suggest_restart_after: restart, ask_me_after: ask } = quality;
  return [
    ...(restart === undefined
      ? []
      : restart === 'never'
        ? ['Reviewers cannot say that a change should begin again.']
        : [
            `After ${plural(restart, 'review')} with something serious, the reviewers may say that a change should begin again, or ask you.`,
          ]),
    ...(ask === undefined
      ? []
      : ask === 'never'
        ? ['A change can go back as often as it takes. Only you end it.']
        : [`After ${plural(ask, 'version')} of one change, it waits for you.`]),
  ];
}

const aboutOnly = ({ volunteers }: Policy): string[] =>
  volunteers
    ? [
        `Only people whom you named may help: ${andList(volunteers.only.slice(0, 20))}${volunteers.only.length > 20 ? ` and ${volunteers.only.length - 20} more` : ''}. Everybody can read these names.`,
      ]
    : [];

const aboutPlans = ({ plans }: Policy): string[] =>
  plans
    ? [
        `When you put the label ${either(plans.eligible_labels)} on an issue that is too large for one change, volunteers suggest how to split it. You decide about every part.`,
      ]
    : [];

/** Something of the project runs on the computers of volunteers. */
export const runsForVolunteers = ({ quality }: Policy): boolean =>
  quality.require_independent_test_run && quality.test_profile !== 'docs-only';

const byProject = ({ tasks }: Policy): string =>
  `No volunteer runs your tests. Your project does it itself on every pull request${tasks.types.length > 0 ? ', so a change can reach you that fails them' : ''}.`;

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
const inWords = (value: number): string => NUMBERS[value] ?? String(value);

/** How many volunteers one change needs, which says how long it can take to find them. */
function aboutPeople(policy: Policy): string {
  const { independent_reviews: reviews, allow_reviewer_test_overlap: overlap } = policy.quality;
  const tested = runsForVolunteers(policy);
  const roles = [
    'one writes it',
    reviews === 1 ? 'one reviews it' : `${inWords(reviews)} review it`,
    ...(tested && !overlap ? ['one runs your tests'] : []),
  ];
  const also = tested && overlap ? ' One of the reviewers also runs your tests.' : '';
  return `Each change needs ${inWords(accountsNeeded(policy).volunteers)} different accounts: ${andList(roles)}.${also}`;
}

/** Said before anybody publishes a file. It has to be true for a change that a person submitted by hand as well. */
export const BY_AI =
  'AI does every step: it writes the change, and other people’s AI checks it. Maybe no person has read it before you.';
export const BY_HAND_ONLY =
  'Only a person can do that. So help comes only from volunteers who submit by hand, and there will be less of it.';

const aboutSigning = ({ submission: { sign_off } }: Policy): string[] =>
  sign_off === 'none'
    ? []
    : [
        `Whoever opens the pull request ${sign_off === 'dco' ? 'certifies the Developer Certificate of Origin' : 'signs your contributor licence agreement'}. ${BY_HAND_ONLY}`,
      ];

/** The answers to the first questions in a few sentences. Everything else is one step further away. */
export function describeShort(policy: Policy): string[] {
  const { tasks, quality, submission, checks, plans, invitation } = policy;
  const tests = plannedCommands(policy).filter(({ kind }) => kind === 'test');
  const works = tasks.types.length > 0;
  const lines = isPaused(policy);
  if (works)
    lines.push(
      `Volunteers may help with: ${andList(tasks.types.map((type) => TYPE_TEXT[type]))}.`,
      `They only work on an issue after somebody of yours gave it the label ${either(tasks.eligible_labels)}.`,
      submission.mode === 'preview'
        ? `Nothing is sent to you yet. You read finished changes on a page of the noticeboard, or with: ${PRODUCT.bin} inbox`
        : `It comes as a pull request from the GitHub account of a volunteer. ${aboutAmount(policy)}`,
      BY_AI,
      ...aboutSigning(policy),
    );
  lines.push(...aboutOnly(policy), ...aboutNamed(policy));
  if (checks) lines.push(aboutChecks(checks));
  lines.push(...aboutPlans(policy));
  if (works || checks)
    lines.push(
      !quality.require_independent_test_run
        ? byProject(policy)
        : quality.test_profile === 'custom'
          ? `Your tests run with ${andList(tests.map(({ run }) => `"${run}"`))}, in a container without a network.`
          : PROFILE_TEXT[quality.test_profile],
    );
  lines.push(...aboutWatch(policy));
  if (invitation.condition)
    lines.push('You announce that your licence asks for contributions. This program enforces nothing.');
  const [, off] = describeSwitches(policy);
  if (off) lines.push(off);
  if (works || checks || plans) lines.push('Only you decide what gets into your project.');
  return lines;
}

/** What `runner/about.ts` makes of it. */
const STAKES = {
  low: 'You say that not much happens if something goes wrong, so they keep the work simple. Whoever looks for security holes is never told that.',
  normal: null,
  high: 'You say that a lot is at stake, so they expect skilled attackers with time and money.',
} as const;
function aboutProject({ risk = 'normal' }: NonNullable<Policy['about']>): string[] {
  const stakes = STAKES[risk];
  return [
    'Every assistant that works for you learns what you wrote about the project itself. It switches no check off.',
    ...(stakes ? [stakes] : []),
  ];
}

const aboutLabels = ({ tasks }: Policy): string =>
  tasks.approvers.length > 0
    ? `Only labels applied by ${andList(tasks.approvers)} count. Bots and issue templates never count.`
    : 'A label counts when a person with the right to label applied it. Bots and issue templates never count.';

/** Everything that is only about work on issues. */
function aboutWork(policy: Policy): string[] {
  const { tasks, changes } = policy;
  const labels = andList(tasks.eligible_labels.map((label) => `"${label}"`));
  const numbers = tasks.eligible_issues.map((number) => `#${number}`);
  return [
    `Volunteers may only work on issues with the label ${labels}${numbers.length > 0 ? `, and on ${andList(numbers)}` : ''}.`,
    aboutLabels(policy),
    'On an issue you wrote yourself, wait two minutes after you opened it before you put the label on. In a project of your own account you need not wait.',
    `Accepted work: ${andList(tasks.types.map((type) => TYPE_TEXT[type]))}.`,
    `At most ${plural(tasks.max_active, 'issue')} at a time, and at most ${plural(changes.max_files, 'file')} and ${plural(changes.max_diff_lines, 'changed line')} each.`,
    changes.allowed_paths.length === 1 && changes.allowed_paths[0] === '**'
      ? 'Workflows, dependencies, build files, licences and instructions for AI assistants are always off limits.'
      : `Only these files: ${andList(changes.allowed_paths)}. Workflows, dependencies and build files stay off limits.`,
    ...(changes.protected_paths.length > 0 ? [`Also off limits: ${andList(changes.protected_paths)}.`] : []),
    ...(tasks.require_acceptance_criteria
      ? ['An issue needs a list under the heading "Acceptance criteria".']
      : []),
  ];
}

function aboutTests(policy: Policy): string[] {
  const { quality, test_plan } = policy;
  return [
    ...(quality.require_independent_test_run
      ? [PROFILE_TEXT[quality.test_profile]]
      : [byProject(policy), 'For new contributors, GitHub waits for your click before it runs them.']),
    ...plannedCommands(policy).map(
      ({ kind, run }) => `${kind === 'test' ? 'Test' : 'Check'} command: ${run}`,
    ),
    ...(test_plan
      ? [
          ...(quality.require_independent_test_run
            ? [
                `All your tests and checks together may take ${plural(test_plan.timeout_minutes ?? DEFAULT_MINUTES, 'minute')}, once through. They run up to three times for one change.`,
              ]
            : ['Volunteers only read these commands. Nobody runs them.']),
          'Files named in these commands are off limits too, except test files.',
        ]
      : []),
  ];
}

/**
 * What a policy means, for somebody who will never read the format. A valid policy holds only visible text, and
 * filtering it again would take emoji apart.
 */
export function describePolicy(policy: Policy): string[] {
  const { tasks, submission, invitation, checks, plans } = policy;
  const works = tasks.types.length > 0;
  const lines = [
    ...isPaused(policy),
    ...(works ? aboutWork(policy) : []),
    ...(works || checks ? aboutTests(policy) : []),
    ...(works ? [aboutPeople(policy)] : []),
    ...aboutOnly(policy),
    ...aboutNamed(policy),
    ...(works || checks ? [aboutOwnChecks(policy)] : []),
    ...(works ? aboutRounds(policy) : []),
  ];
  if (works)
    lines.push(
      submission.mode === 'preview'
        ? `You receive no pull request. You read finished changes on a page of the noticeboard, or with: ${PRODUCT.bin} inbox`
        : `You receive pull requests, each from the GitHub account of a volunteer. ${aboutAmount(policy)}`,
      ...aboutSigning(policy),
      `${BY_AI} Every pull request says so, and only you decide about merging.`,
    );
  if (policy.about) lines.push(...aboutProject(policy.about));
  if (policy.instructions)
    lines.push('Every assistant that writes or reviews a change for you gets your instructions.');
  if (policy.review_checklist)
    lines.push(
      'Reviewers answer each point of your checklist. A "no" is an objection, and a point that does not apply needs a reason.',
    );
  if (policy.cra)
    lines.push(
      checks || tasks.types.some((type) => type !== 'documentation')
        ? 'Every security review of code also answers seven questions based on the Cyber Resilience Act of the EU. That shows how changes are checked, not that the project complies.'
        : 'The questions based on the Cyber Resilience Act of the EU are only asked about code. With this file volunteers neither change nor check code, so they are not asked.',
    );
  if (checks) lines.push(aboutChecks(checks));
  if (checks && untested(policy))
    lines.push('A pull request that changes code cannot pass that check, because no tests are run.');
  lines.push(...aboutPlans(policy));
  if (!works && (checks || plans)) lines.push(aboutLabels(policy));
  lines.push(...aboutWatch(policy));
  if (featuresOf({ ...policy, enabled: true }).length === 0) lines.push(NOTHING_ON);
  if (invitation.message) lines.push(`People who use your project see your message: "${invitation.message}"`);
  if (invitation.suggested_share_percent !== undefined)
    lines.push(
      `You suggest that people give about ${invitation.suggested_share_percent}% of their AI use. They choose for themselves.`,
    );
  if (invitation.condition) {
    const { condition } = invitation;
    lines.push(
      `You announce that your licence (${condition.terms}) asks for ${plural(condition.contributions_per_month, 'completed job')} a month from: ${condition.applies_to}. A month without available work is waived.`,
      'This program informs people about that. It enforces nothing.',
    );
  }
  return lines;
}

/** For everyone who chooses "a condition in my own licence". Not legal advice, and no licence text from us. */
export const CONDITION_NOTICE = [
  'This file does not create the condition. Your licence text must contain it, and you need to write that yourself.',
  'With such a condition the project is probably no longer open source under the Open Source Definition. Versions',
  'you already released stay under their old licence, and code by other contributors may need their agreement.',
  'It is probably not open source in the sense of the Cyber Resilience Act of the EU either, so you could have the',
  'duties of a manufacturer. Ask a lawyer before you use it.',
];
