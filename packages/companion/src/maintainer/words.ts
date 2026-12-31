import {
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  PRODUCT,
  type RepoRef,
  type TaskType,
} from '@invitedhands/protocol';
import {
  type Decision,
  defaultOf,
  type Entry,
  infoOf,
  type PolicyDraft,
  type Setting,
  type Source,
} from '../draft/index.ts';
import { DAYS_FOR_VOLUNTEERS, PROFILE_TEXT, runsForVolunteers, TYPE_TEXT } from '../policy/describe.ts';
import { type Choice, plural } from '../terminal.ts';
import { WATCH_ON } from '../watch/here.ts';
import type { Mine } from './basics.ts';
import { FORM_PATH, howToApprove } from './issue-form.ts';
import { isFoundByLabel } from './labels.ts';

/** Everything that a project says about its own tests. */
export const TEST_PLAN: readonly Setting[] = [
  'test_plan.image',
  'test_plan.prepare',
  'test_plan.tests',
  'test_plan.checks',
  'test_plan.timeout_minutes',
];

/** Every setting in plain words, so that nobody has to know the names in the file. */

interface Section {
  title: string;
  settings: Setting[];
}

const KINDS: TaskType[] = ['bugfix', 'tests', 'documentation', 'improvement'];

/** The order in which a person reads a policy. */
export const SECTIONS: Section[] = [
  {
    title: 'What volunteers may work on',
    settings: [
      'enabled',
      'tasks.types',
      'tasks.eligible_labels',
      'tasks.approvers',
      'volunteers.only',
      'tasks.eligible_issues',
      ...KINDS.map((kind): Setting => `tasks.type_labels.${kind}`),
      'tasks.excluded_labels',
      'tasks.max_active',
      'tasks.require_acceptance_criteria',
      'plans.eligible_labels',
      'plans.max_active',
    ],
  },
  {
    title: 'What nobody can see in your code',
    settings: [
      'about.purpose',
      'about.risk',
      'about.threats',
      'about.threat_model',
      'about.stage',
      'about.priorities',
      'about.supports',
      'about.standards',
      'about.not_wanted',
      'about.examples',
    ],
  },
  {
    title: 'How you want the work done',
    settings: [
      'instructions.general',
      ...KINDS.map((kind): Setting => `instructions.${kind}`),
      'instructions.reviews',
      'guidelines',
    ],
  },
  {
    title: 'What reviewers must confirm',
    settings: [
      'review_checklist.correctness',
      'review_checklist.security',
      'cra',
      'watch',
      'checks.eligible_labels',
      'checks.pull_requests',
      'checks.max_per_week',
      'checks.max_active',
      'quality.independent_reviews',
      'quality.security_reviewers',
      'quality.trusted_reviewers',
      'quality.final_checks',
      'quality.own_checks_after_days',
      'quality.suggest_restart_after',
      'quality.ask_me_after',
      'quality.allow_reviewer_test_overlap',
    ],
  },
  {
    title: 'How your project is tested',
    settings: ['quality.require_independent_test_run', 'quality.test_profile', ...TEST_PLAN],
  },
  {
    title: 'What stays off limits',
    settings: [
      'changes.protected_paths',
      'changes.allowed_paths',
      'changes.max_files',
      'changes.max_diff_lines',
    ],
  },
  {
    title: 'What happens with a finished change',
    settings: [
      'submission.mode',
      'submission.max_open_pull_requests',
      'submission.max_pull_requests_per_week',
      'submission.sign_off',
      ...KINDS.map((kind): Setting => `submission.titles.${kind}`),
      'submission.credit',
    ],
  },
  {
    title: 'What you tell people who use your project',
    settings: [
      'invitation.message',
      'invitation.suggested_share_percent',
      'invitation.mode',
      'invitation.condition.terms',
      'invitation.condition.contributions_per_month',
      'invitation.condition.applies_to',
      'invitation.condition.alternative_url',
    ],
  },
];

const KIND: Record<TaskType, string> = {
  bugfix: 'bug fixes',
  tests: 'tests',
  documentation: 'documentation',
  improvement: 'improvements',
};

type ForOneKind = `${'tasks.type_labels' | 'instructions' | 'submission.titles'}.${TaskType}`;

const TITLES: Record<Exclude<Setting, ForOneKind>, string> = {
  enabled: 'Switched on',
  'tasks.types': 'Kind of work',
  'tasks.eligible_labels': 'Label that approves an issue',
  'tasks.approvers': 'Only this person’s label counts',
  'tasks.eligible_issues': 'Issue approved by its number',
  'tasks.excluded_labels': 'Label that keeps volunteers away',
  'tasks.max_active': 'Most issues at the same time',
  'tasks.require_acceptance_criteria': 'An issue needs a list of what must be true at the end',
  'about.purpose': 'What it is for, and who uses it',
  'about.risk': 'How much is at stake',
  'about.threats': 'Who might attack it, and what must never happen',
  'about.threat_model': 'Your threat model',
  'about.stage': 'Stage of the project',
  'about.priorities': 'What wins when two goals conflict, the most important first',
  'about.supports': 'Has to keep working on',
  'about.standards': 'Rule from outside that it has to meet',
  'about.not_wanted': 'Not wanted, however well it is done',
  'about.examples': 'File that shows how you like it',
  'instructions.general': 'Rule for all work',
  'instructions.reviews': 'Rule for reviewers',
  guidelines: 'File that everybody should follow',
  'review_checklist.correctness': 'Must be true for every change',
  'review_checklist.security': 'Must be true for security',
  cra: 'Help with the EU Cyber Resilience Act',
  watch: 'A warning when a new version looks unusual',
  'checks.eligible_labels': 'Label that asks for a check of an existing pull request',
  'checks.pull_requests': 'Which pull requests are checked',
  'checks.max_per_week': 'Most checks a week that start without a label',
  'checks.max_active': 'Most such checks at the same time',
  'quality.independent_reviews': 'Other people who review each change',
  'quality.security_reviewers': 'Person whose AI does the security review of every change',
  'quality.trusted_reviewers': 'Person whose AI makes the final check of every change',
  'quality.final_checks': 'How many of these people have to agree at the end',
  'quality.own_checks_after_days': 'If no volunteer comes, your own AI may finish the checks',
  'quality.suggest_restart_after': 'Reviewers may say that a change should begin again',
  'quality.ask_me_after': 'A change that goes back again and again waits for you',
  'volunteers.only': 'Only these people may help. Everybody can read their names',
  'plans.eligible_labels': 'Label that asks for a way to split large work',
  'plans.max_active': 'Most such requests at the same time',
  'quality.allow_reviewer_test_overlap': 'One person may review and run the tests',
  'quality.require_independent_test_run': 'A volunteer runs your tests before you see a change',
  'quality.test_profile': 'How the tests run',
  'test_plan.image': 'Container image with your tools',
  'test_plan.prepare': 'Command that fetches packages',
  'test_plan.tests': 'Command that runs the tests',
  'test_plan.checks': 'Other check, such as a linter',
  'test_plan.timeout_minutes': 'Most minutes for all tests and checks together, once through',
  'changes.protected_paths': 'Files nobody may change',
  'changes.allowed_paths': 'Only these files may change',
  'changes.max_files': 'Most files in one change',
  'changes.max_diff_lines': 'Most changed lines in one change',
  'submission.mode': 'Pull requests',
  'submission.max_open_pull_requests': 'Most pull requests that wait for you at once',
  'submission.max_pull_requests_per_week': 'Most pull requests a week',
  'submission.sign_off': 'What the person who opens it must certify',
  'submission.credit': 'One line that names us',
  'invitation.message': 'Your sentence to people who use the project',
  'invitation.suggested_share_percent': 'Share of their AI use that you suggest, in percent',
  'invitation.mode': 'How you ask for help',
  'invitation.condition.terms': 'Licence file with the condition',
  'invitation.condition.contributions_per_month': 'Completed jobs a month',
  'invitation.condition.applies_to': 'Who must contribute',
  'invitation.condition.alternative_url': 'Another way to use the project',
};

/** Said wherever this help is offered. */
export const LAW_IN_SHORT =
  'The EU has a new law about the security of software. Open-source projects of private people are usually outside, as long as the software itself earns no money. Two questions show whether that is likely for yours.';

/** Its price. Said once, above the answers. */
export const SECURITY_PRICE =
  'It runs again for every version of a change, so it uses more of their AI than the final check. The final check looks for security problems too, so most projects need only one of the two.';
/** How it is done has its place already. */
export const ABOUT_SECURITY = `${SECURITY_PRICE} What it has to confirm stands in your list "Must be true for security".`;

/** One more sentence next to a setting, for whoever fills it in. */
export const HINTS: Partial<Record<Setting, string>> = {
  'about.purpose': 'For example: The website of a small sports club. Parents use it on their phones.',
  'about.threats': 'The file is public, so name no weakness that is still open.',
  'about.threat_model': 'A file in this project, if you have one. Such as docs/threat-model.md.',
  'about.supports': 'Such as Node 20 and newer, or no internet.',
  'about.standards': 'Such as WCAG 2.2 AA.',
  'about.not_wanted': 'What you would turn down however well it is done, such as new dependencies.',
  'about.examples': 'At most five files of this project. New work follows them.',
  'instructions.general': 'For example: Errors are returned, never thrown, in src/core.',
  'review_checklist.correctness':
    'Each one can be answered with yes or no by reading the change. A "no" stops it.',
  cra: 'Every security review of code then answers seven more questions based on that law. It does not say that the law applies to you, or that you comply.',
  watch: `${WATCH_ON ? '' : 'Not switched on yet. The line in your file counts from the day it is. '}Your own computer and those of volunteers look at the new versions of your packages at npm. Switching it off again takes 14 days.`,
  'submission.credit': 'A pull request then ends with one line that says where the help came from.',
  'quality.security_reviewers': `GitHub names of people whose AI does it. Leave it empty for any volunteer. Work waits until one of them has time. ${ABOUT_SECURITY}`,
  'quality.trusted_reviewers':
    'This helps most against one person with several accounts, because you choose whose AI it is. GitHub names of people whose AI has the last look at every change, after everything else has passed. Then the pull request opens. Your own name is fine. Work waits until one of them has time. Nobody checks their own work, so name a second person if your own AI writes changes, too. They take part with this program, like every volunteer.',
  'quality.final_checks': 'From 1 to 3. Leave it empty for one.',
  'quality.own_checks_after_days':
    'After how many days: a number up to 13, 0 for right away, or never. Leave it empty for 7. The pull request or the report always says who checked.',
  'quality.suggest_restart_after':
    'After how many reviews that found something serious: a number, or never. Leave it empty for 2. It happens only when more than half of the reviewers say so.',
  'quality.ask_me_after':
    'After how many versions: a number, or never. Leave it empty for 10. With never, only you end such a change.',
  'volunteers.only':
    'GitHub names. Leave it empty to let everybody help who takes part. These names are public, and they get no other rights through this.',
  'test_plan.image': 'Such as golang:1.25. Only for your own commands.',
  'test_plan.prepare': 'Such as go mod download. Only these reach the public websites for packages.',
  'test_plan.tests': 'Such as go test ./... Each one works when it ends without an error.',
  'test_plan.checks': 'Such as a linter. Only what passes today is useful.',
  'test_plan.timeout_minutes': 'They run up to three times for one change.',
  'submission.titles.bugfix':
    'Such as fix: {title} (#{issue}). Those two are filled in. Names, addresses, other references and “skip ci” are refused.',
  'changes.protected_paths':
    'Such as migrations or *.sql. Workflows, dependencies, build files and licences are always protected.',
  'tasks.eligible_labels': 'Putting it on an issue approves that one issue.',
};

export function titleOf(setting: Setting): string {
  const known = (TITLES as Partial<Record<Setting, string>>)[setting];
  if (known) return known;
  const kind = KIND[setting.split('.').at(-1) as TaskType];
  if (setting.startsWith('tasks.type_labels.')) return `Your label for ${kind}`;
  if (setting.startsWith('instructions.')) return `Rule for ${kind}`;
  return `Title of a pull request with ${kind}`;
}

const VALUES: Partial<Record<Setting, Record<string, string>>> = {
  'tasks.types': TYPE_TEXT,
  'quality.test_profile': PROFILE_TEXT,
  'about.risk': {
    low: 'not much happens if something goes wrong',
    normal: 'it would be annoying for many people',
    high: 'a lot, and somebody may really try to break in',
  },
  'about.stage': {
    experiment: 'an experiment that may change completely',
    growing: 'growing, and new things are welcome',
    stable: 'stable, so nothing that works may break',
    maintenance: 'only fixes, as small as possible',
  },
  'about.priorities': {
    security: 'security',
    privacy: 'privacy',
    reliability: 'that it always works',
    compatibility: 'that nothing breaks for people who use it today',
    performance: 'speed',
    accessibility: 'that everybody can use it, also with a disability',
    simplicity: 'simple code',
  },
  'submission.mode': {
    preview: 'none. Finished changes are in your list',
    verified_only: 'from the GitHub account of a volunteer, after other people’s AI checked the change',
  },
  'submission.sign_off': {
    none: 'nothing',
    dco: 'the Developer Certificate of Origin (a Signed-off-by line). Only a person can sign, so less help comes',
    cla: 'your contributor licence agreement. Only a person can sign, so less help comes',
  },
  'checks.pull_requests': {
    labelled: 'only those with your label',
    outside: 'every new one by somebody outside the project, and those with your label',
    all: 'every new one, also by members, except by bots',
  },
  'invitation.mode': {
    voluntary: 'as a voluntary invitation',
    license_condition: 'as a condition in your own licence',
  },
};

/** Settings that say after how much of something else happens. The format has no defaults for them either. */
export const AFTER: Partial<Record<Setting, { usual: number; noun: string }>> = {
  'quality.own_checks_after_days': { usual: DAYS_FOR_VOLUNTEERS, noun: 'day' },
  'quality.suggest_restart_after': { usual: PLATFORM_LIMITS.suggestRestartAfter, noun: 'review' },
  'quality.ask_me_after': { usual: PLATFORM_LIMITS.askMeAfter, noun: 'version' },
};

/** On or off, and nothing else. */
export const isSwitch = (setting: Setting): boolean => infoOf(setting).holds === 'yes_no';

/** Of a switch, when the file says nothing. The format has no default for the line that names us: missing means on. */
export const usualOf = (setting: Setting): string =>
  defaultOf(setting)[0] ?? String(setting === 'submission.credit');

/** A number, or "never". */
function afterText(value: string, noun: string): string {
  if (value === '0') return 'right away';
  return /^\d+$/.test(value) ? `after ${plural(Number(value), noun)}` : value;
}

/** For settings where only some values are possible. Null when any text may be typed. */
export function choicesOf(setting: Setting): Choice<string>[] | null {
  const known = isSwitch(setting) ? { true: 'yes', false: 'no' } : VALUES[setting];
  return known ? Object.entries(known).map(([value, label]) => ({ value, label })) : null;
}

/** A value as a person says it. Rules lose the dash that they have in the file. */
export function valueText(setting: Setting, value: string): string {
  const { form, holds } = infoOf(setting);
  if (form === 'lines') return value.replace(/^\s*[-*]\s+/, '');
  if (holds === 'yes_no') return value === 'true' ? 'yes' : 'no';
  const after = AFTER[setting];
  if (after) return afterText(value, after.noun);
  const known: Record<string, string> = VALUES[setting] ?? {};
  return Object.hasOwn(known, value) ? known[value]! : value;
}

export const placeOf = ({ path, line }: Source): string => `${path}, line ${line}`;

/** Where a value comes from. What an assistant thought up itself is always called that. */
export function originOf({ by, reason, source }: Pick<Entry, 'by' | 'reason' | 'source'>): string {
  const why = reason ? ` ${reason.replace(/(?<![.\s])[.\s]+$/, '')}.` : '';
  if (source) return `From ${placeOf(source)}: “${source.quote}”${by === 'assistant' ? why : ''}`;
  if (by === 'assistant') return `Your AI’s own idea. It names no place in your files.${why}`;
  return by === 'files' ? `Found in your project.${why}` : 'Your own answer.';
}

/** The same for a question, which can be about several values with a line of the project for each. */
export const originsOf = ({ by, reason, source, entries = [] }: Decision): string[] =>
  entries.length > 1
    ? entries.map((entry) => `${entry.value}: ${originOf(entry)}`)
    : [originOf({ by, reason, source })];

/** Headings of what an assistant suggested. */
export const FROM_AI = {
  project: 'What your own files say, found by your AI',
  idea: 'Ideas of your AI. Read them before you accept them',
} as const;

const OFFICIAL_IMAGE = /^docker\.io\/library\//;

/** What a suggestion can do that nobody sees in its words. Somebody else may have written the file that it comes from. */
export function effectOf(setting: Setting, { value, literal }: Entry): string | null {
  if (literal) return null;
  if (setting === 'instructions.reviews')
    return 'Every reviewer’s assistant gets this sentence, so a wrong one can make all reviews worthless.';
  if (setting === 'test_plan.image' && !OFFICIAL_IMAGE.test(value))
    return 'This is not one of Docker’s official images. Whoever makes it decides what your test commands really do.';
  return null;
}

/** What applies while a setting has no value of its own. */
export function currentText(draft: PolicyDraft, setting: Setting): string {
  const after = AFTER[setting];
  const usual = isSwitch(setting) ? [usualOf(setting)] : after ? [String(after.usual)] : defaultOf(setting);
  const values = draft[setting]?.map(({ value }) => value) ?? usual;
  return values.length > 0 ? values.map((value) => valueText(setting, value)).join(', ') : 'nothing';
}

/** Whether exactly these tests ran once in a container. */
export type Tried = 'works' | 'fails' | 'not_tried';

/** One thing to do by hand. Where a button or a page does the same as the command, people on the page never see it. */
export interface Step {
  text: string;
  command?: string;
  /** For a terminal. One command in each line, because Windows PowerShell cannot join them with "&&". */
  paste?: string[];
  does?: 'try' | 'ask' | 'inbox';
}

/** Said plainly, because a plan that only looks right would waste the time of every volunteer. */
function aboutTests(tried: Tried): Step[] {
  if (tried === 'works') return [];
  return [
    {
      text:
        tried === 'fails'
          ? 'Your tests did not work when you tried them. Change them before you publish the file, and try again'
          : 'Your tests were not tried yet, so nobody knows whether they work for others. Try them before you publish the file',
      command: 'policy try',
      does: 'try',
    },
  ];
}

/** For somebody who does not use GitHub every day. */
export const GITHUB_WORDS = [
  'An issue is a page on GitHub that describes one problem or wish.',
  'A pull request is a finished change that somebody offers you. Nothing changes until you accept it.',
  'A label is a coloured tag that you can put on both.',
];

export const onGitHub = (repo: RepoRef, page: string): string =>
  `https://github.com/${repo.owner}/${repo.name}/${page}`;

export const labelsPage = (repo: RepoRef): string => onGitHub(repo, 'labels');

/** GitHub's own list of what we sent. The protocol gives every branch this beginning, and GitHub searches by it. */
export const sentPage = (repo: RepoRef): string =>
  onGitHub(repo, `pulls?q=${encodeURIComponent('is:pr is:open head:ai-contribution/')}`);

/** Said where a label is needed, so that nobody has to create one before. */
const newLabel = (repo: RepoRef | null): string =>
  `If GitHub does not know the label yet, create it first: ${repo ? labelsPage(repo) : 'under Issues, then Labels'}`;

export const MINE_BY_ITSELF = 'schedule mine';

/** Whoever is named for a check has to run this program. On this computer `work` knows the project, see `noteNamed`. */
function toCheckYourself({ quality }: Policy, repo: RepoRef | null, mine: Mine): Step[] {
  const { security_reviewers: security, trusted_reviewers: trusted } = quality;
  const checks = [
    ...(security ? ['do the security review'] : []),
    ...(trusted ? ['make the final check'] : []),
  ].join(' and ');
  if (checks === '') return [];
  const others = Math.max(security?.length ?? 0, trusted?.length ?? 0) > 1;
  const add = `projects add ${repo ? `${repo.owner}/${repo.name}` : '<owner/name>'}`;
  const set_up = `To ${checks} yourself, set up this program (${PRODUCT.bin} setup) and choose to review changes. Without that, nothing is ever finished.`;
  const own: Step[] =
    mine === 'by_itself'
      ? []
      : mine === 'possible'
        ? [
            {
              text: `Your AI can ${checks} by itself. For that, type this in the folder of your project, or nothing is ever finished`,
              command: MINE_BY_ITSELF,
            },
          ]
        : [
            repo
              ? { text: `${set_up} When your list says that one waits for you, type`, command: 'work' }
              : { text: `${set_up} Then add your project`, command: add },
          ];
  return [
    ...own,
    ...(others
      ? [{ text: 'The others whom you named set it up as well, and add your project', command: add }]
      : []),
  ];
}

/** What is left to do by hand, because this program changes nothing but the one file. */
export function nextSteps(
  policy: Policy,
  tried: Tried,
  repo: RepoRef | null,
  { form: withForm, mine }: { form: boolean; mine: Mine },
): Step[] {
  const { checks, plans } = policy;
  const name = repo ? `${repo.owner}/${repo.name}` : '<owner/name>';
  const helped = checks !== undefined || plans !== undefined || policy.tasks.types.length > 0;
  const summary = helped ? 'Welcome volunteers' : 'Ask for a warning about unusual versions';
  return [
    ...(runsForVolunteers(policy) ? aboutTests(tried) : []),
    {
      text: `Put the file on GitHub, on the main branch. In GitHub Desktop: write "${summary}" as the summary, press Commit, then Push. In a terminal, paste these lines:`,
      paste: [
        `git add ${POLICY_PATH}`,
        ...(withForm ? [`git add ${FORM_PATH}`] : []),
        `git commit -m "${summary}"`,
        'git push',
      ],
    },
    ...toCheckYourself(policy, repo, mine),
    ...(policy.tasks.types.length > 0
      ? [
          {
            text: `Ask for something. This writes a good issue with you${isFoundByLabel(policy) ? '' : ', and offers to put your project on the list where volunteers find it'}`,
            command: `ask ${name}`,
            does: 'ask' as const,
          },
        ]
      : []),
    ...(withForm
      ? [
          {
            text: `Or ask on GitHub alone: choose "New issue" there, and then the new form. ${howToApprove(policy)} ${newLabel(repo)}`,
          },
        ]
      : []),
    ...(checks?.pull_requests === 'labelled'
      ? [
          {
            text: `To have a pull request checked, put the label "${checks.eligible_labels[0]}" on it. One label asks for one check. ${newLabel(repo)}`,
          },
        ]
      : []),
    ...(plans
      ? [
          {
            text: `To have large work split, put the label "${plans.eligible_labels[0]}" on its issue. One label asks for one suggestion. ${newLabel(repo)}`,
          },
        ]
      : []),
    ...(helped
      ? [
          {
            text:
              policy.tasks.types.length > 0 || isFoundByLabel(policy)
                ? `See what waits for you${checks ? ', and read the reports' : ''}, whenever you like`
                : 'Put your project on the list where volunteers find it. Later, the same command shows you what they found',
            command: `inbox ${name}`,
            does: 'inbox' as const,
          },
        ]
      : []),
    ...(repo && policy.tasks.types.length > 0 && policy.submission.mode !== 'preview'
      ? [
          {
            text: `Finished changes come as pull requests. GitHub shows all that are open: ${sentPage(repo)}`,
          },
        ]
      : []),
  ];
}

/** It speaks to somebody who uses the project and may never have programmed, so it leads to their guide. */
const README_LINE = `Do you pay for Claude? It can [help this project for 15 minutes a week](${PRODUCT.home}/blob/main/docs/guides/supporters.md).`;

/**
 * For the README of a project that has just invited volunteers. Offered once and never written by us, because a project
 * that advertises something without having decided it would be angry, and rightly so.
 */
export const readmeOffer = ({
  checks,
  plans,
  submission,
  tasks,
}: Policy): { text: string; line: string } | null =>
  submission.credit !== false && (checks !== undefined || plans !== undefined || tasks.types.length > 0)
    ? {
        text: 'Only if you like: this line in your README tells the people who use your project. Nothing depends on it, and we never add it ourselves.',
        line: README_LINE,
      }
    : null;

/** The last sentence after saving. */
export function howToStop({ checks, plans, tasks, watch }: Policy): string {
  const helped = checks !== undefined || plans !== undefined || tasks.types.length > 0;
  if (!helped && watch)
    return `To switch it off again, run "${PRODUCT.bin} policy init" once more. It goes on for 14 days after that.`;
  return `To stop at any time, remove the label or delete the file.${watch ? ' The warning about unusual versions goes on for 14 days after that.' : ''}`;
}

/** Whoever took over an account would switch the watch off first. So it is said in full, and a click is not enough. */
export const WATCH_OFF = [
  'You are about to switch off the warning about unusual versions. That is a critical change, because somebody who took over your account would do it first.',
  'It goes on for 14 days after the file is on GitHub. Everybody who watches your project sees that somebody switched it off, and in these days one unusual sign is enough for a warning.',
];
export const typeToSwitchOff = (name: string): string =>
  `To switch it off, type the name of your project, ${name}`;
