import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import { PRIORITIES, TASK_TYPES } from '@invitedhands/protocol';
import { NOTHING_EXTRA } from './already.ts';

/** Every setting of the policy format in the order of the file, and who may propose a value for it. */

export interface SettingInfo {
  /** `one`: a single value. `list`: several values. `lines`: several that together become one text. */
  form: 'one' | 'list' | 'lines';
  holds: 'text' | 'number' | 'yes_no';
  /** What an assistant is told about this setting. Without it, an assistant may not propose anything here. */
  ask?: string;
  /** Asked before a proposed value counts, because the value allows more than our defaults or is a personal choice. */
  question?: string;
  /** Limits the question to values that allow more. Without it, every proposed value needs a yes. */
  allows_more?: (value: string) => boolean;
  /** All proposed values are one question, because a yes to only the first of them would mean something else. */
  together?: true;
}

const one = (info: Partial<SettingInfo> = {}): SettingInfo => ({ form: 'one', holds: 'text', ...info });
const list = (info: Partial<SettingInfo> = {}): SettingInfo => ({ form: 'list', holds: 'text', ...info });
const above = (limit: number) => (value: string) => !(Number(value) <= limit);
const WORK = {
  bugfix: 'bug fixes',
  tests: 'tests',
  documentation: 'documentation',
  improvement: 'other improvements',
} as const;

const TYPE_LABEL = (kind: string): SettingInfo =>
  list({ ask: `A label that this project already uses for ${kind}, exactly as written.` });
const TITLE = (kind: string): SettingInfo =>
  one({
    ask: `How pull request titles for ${kind} look here, such as "fix: {title}". Must contain {title} once. May contain #{issue}, the issue number. No other "#", no "@", no address, and nothing that tells CI to skip.`,
  });
const LINES = (what: string): SettingInfo => ({
  form: 'lines',
  holds: 'text',
  ask: `${what} One rule in each proposal, in plain words.`,
});

export const SETTINGS = {
  enabled: one({ holds: 'yes_no' }),
  'invitation.message': one(),
  'invitation.suggested_share_percent': one({ holds: 'number' }),
  'invitation.mode': one(),
  'invitation.condition.terms': one(),
  'invitation.condition.contributions_per_month': one({ holds: 'number' }),
  'invitation.condition.applies_to': one(),
  'invitation.condition.alternative_url': one(),
  'volunteers.only': list(),
  'tasks.eligible_labels': list({
    ask: 'A label by which the maintainer approves an issue. Propose one only if the project already has a label for exactly this.',
    question: 'Should every issue with this label count as approved for volunteers?',
  }),
  'tasks.eligible_issues': list({ holds: 'number' }),
  'tasks.approvers': list({
    ask: 'A GitHub login whose label counts as approval. Propose one only if the project names its maintainers.',
    question: 'Should only labels applied by the people named here count as approval?',
  }),
  'tasks.types': list({
    ask: `Which help the project can take in well: ${TASK_TYPES.join(', ')}. bugfix, tests and improvement need tests that run.`,
    question: 'May volunteers also do this kind of work?',
    allows_more: (value) => value !== 'documentation',
  }),
  'tasks.type_labels.bugfix': TYPE_LABEL(WORK.bugfix),
  'tasks.type_labels.tests': TYPE_LABEL(WORK.tests),
  'tasks.type_labels.documentation': TYPE_LABEL(WORK.documentation),
  'tasks.type_labels.improvement': TYPE_LABEL(WORK.improvement),
  'tasks.max_active': one({ holds: 'number' }),
  'tasks.excluded_labels': list({
    ask: 'A label that marks issues which volunteers must leave alone, such as a design discussion.',
  }),
  'tasks.require_acceptance_criteria': one({ holds: 'yes_no' }),
  'changes.max_files': one({
    holds: 'number',
    ask: 'The most files that one change may touch, if the project says so. The default is 5.',
    question: 'May one change touch this many files?',
    allows_more: above(5),
  }),
  'changes.max_diff_lines': one({
    holds: 'number',
    ask: 'The most changed lines in one change, if the project says so. The default is 200.',
    question: 'May one change have this many changed lines?',
    allows_more: above(200),
  }),
  'changes.allowed_paths': list({
    ask: 'Only if volunteers should stay inside some folders: a pattern such as "src/**". Leave it out to allow all files that are not protected.',
  }),
  'changes.protected_paths': list({
    ask: 'Files that volunteers must not change: generated code, database migrations, legal texts, cryptography, anything the project calls sensitive. "migrations" and "*.sql" apply in every folder, "src/legal" covers a folder. Workflows, dependency files, build files, settings of linters and licences are protected already, and so is every script that a command in test_plan runs.',
  }),
  'quality.independent_reviews': one({ holds: 'number' }),
  'quality.require_independent_test_run': one({
    holds: 'yes_no',
    ask: 'Leave this out, or propose "false" when a workflow of this project runs its tests on every pull request, with the line that starts it as the source. Then no volunteer runs anything, and bugfix, tests and improvement need no commands in the policy.',
    question:
      'Should your project run the tests itself on every pull request, instead of a volunteer before you see the change?',
    allows_more: (value) => value !== 'true',
  }),
  // Without an "ask": whose AI does it is for the maintainer alone.
  'quality.security_reviewers': list({ together: true }),
  'quality.allow_reviewer_test_overlap': one({ holds: 'yes_no' }),
  'quality.trusted_reviewers': list({
    ask: 'A GitHub login of a person whom the project itself names as an owner, maintainer or reviewer, with that line as the source: CODEOWNERS, a list of maintainers, or a sentence that says so. No teams, no bots, no e-mail addresses, nobody who only wrote code or left. All work then waits for these people, so leave this out unless the project shows that they review what comes in.',
    question:
      'Should the AI of these people have the last look at every finished change? It becomes a pull request only after that, so work waits until they have time.',
    together: true,
  }),
  'quality.final_checks': one({ holds: 'number' }),
  // Without an "ask": whether they wait for volunteers is for the people of the project alone. Also holds "never".
  'quality.own_checks_after_days': one({ holds: 'number' }),
  // The next two also hold "never", and no assistant proposes them: they decide when the maintainer is needed.
  'quality.suggest_restart_after': one({ holds: 'number' }),
  'quality.ask_me_after': one({ holds: 'number' }),
  'quality.test_profile': one({
    ask: 'How the tests run. "npm-test" for a project with a package-lock.json whose test script is a plain "node --test" command, but not with workspaces, "node-test" for "node --test" without packages, "python-unittest" or "python-pytest" for Python without other packages. For everything else "custom", together with test_plan.image and test_plan.tests.',
  }),
  'submission.mode': one({
    ask: 'Leave this out. Only the maintainer decides whether pull requests are opened.',
    question:
      'May a pull request arrive here after the AI of other people checked the change? AI does every step, and nobody on our side has read it before you.',
    allows_more: (value) => value !== 'preview',
  }),
  'submission.max_pull_requests_per_week': one({
    holds: 'number',
    ask: 'Leave this out unless the project states a number. The default is 1.',
    question: 'May you receive this many pull requests a week?',
    allows_more: above(1),
  }),
  'submission.max_open_pull_requests': one({
    holds: 'number',
    ask: 'Leave this out unless the project states how many open pull requests its maintainers can handle. The default is 1.',
    question: 'May this many finished pull requests wait for you at once?',
    allows_more: above(1),
  }),
  'submission.sign_off': one({
    ask: 'What a person must certify: "dco" if the project asks for a Signed-off-by line, "cla" if it has a contributor licence agreement, otherwise leave it out.',
  }),
  'submission.titles.bugfix': TITLE(WORK.bugfix),
  'submission.titles.tests': TITLE(WORK.tests),
  'submission.titles.documentation': TITLE(WORK.documentation),
  'submission.titles.improvement': TITLE(WORK.improvement),
  // Without an "ask": whether we are named is for the maintainer alone.
  'submission.credit': one({ holds: 'yes_no' }),
  'checks.eligible_labels': list({
    ask: 'Leave this out. Only the maintainer decides whether volunteers check pull requests that already exist.',
    question: 'Should volunteers check existing pull requests that carry this label? Nothing is posted.',
  }),
  // Without an "ask": only the maintainer can want checks that start by themselves.
  'checks.pull_requests': one(),
  'checks.max_per_week': one({ holds: 'number' }),
  'checks.max_active': one({ holds: 'number' }),
  // Without an "ask": nothing carries this out yet, so nobody shall be told to switch it on.
  'plans.eligible_labels': list(),
  'plans.max_active': one({ holds: 'number' }),
  'instructions.general': LINES(
    'What every agent has to know before it works here: structure, naming, style, error handling, what the maintainer always asks for.',
  ),
  'instructions.bugfix': LINES('Only what is special about bug fixes.'),
  'instructions.tests': LINES('How tests are written here.'),
  'instructions.documentation': LINES('How documentation is written here.'),
  'instructions.improvement': LINES('What an improvement must respect, such as a stable public interface.'),
  'instructions.reviews': LINES('Only for reviewers: what the maintainer looks at first.'),
  'about.purpose': LINES('What the project is for, who uses it and where it runs.'),
  'about.risk': one({
    ask: 'low, normal or high: what happens to people when this project fails or is broken into. Only from what the project says about its use.',
    question: 'Is this how much is at stake in your project?',
  }),
  'about.threats': LINES(
    'Who might attack this project, or what must never happen in it. Never name a weakness that is still open.',
  ),
  'about.threat_model': one({ ask: 'The path of a threat model that exists in this project.' }),
  'about.stage': one({
    ask: 'experiment, growing, stable or maintenance. Only from what the project says about itself.',
    question: 'Is this the stage that your project is in?',
  }),
  'about.priorities': list({
    ask: `What wins here when two goals conflict, the most important first: ${PRIORITIES.join(', ')}.`,
    question: 'Is this the order of what matters to you?',
    together: true,
  }),
  'about.supports': list({
    ask: 'What the project has to keep working on, such as "Node 20 and newer", from its own settings or its CI.',
  }),
  'about.standards': list({
    ask: 'A rule from outside that the project says it meets, such as "WCAG 2.2 AA" or "GDPR".',
  }),
  'about.not_wanted': list({
    ask: 'What the maintainer turns down however well it is done, such as new dependencies. Only what the project says.',
  }),
  'about.examples': list({
    ask: 'A file that shows well how code or tests are written here. At most 5.',
  }),
  'review_checklist.correctness': list({
    ask: 'A statement that must be true for every change and that a reviewer can answer with yes or no by reading the code. A "no" stops the change, so leave out matters of taste.',
  }),
  'review_checklist.security': list({
    ask: 'The same for security: what must never happen in this project, seen from what it handles, such as user input, files, keys or network.',
  }),
  // Whether a law matters to a project is for its maintainer to say, so no assistant proposes it.
  cra: one({ holds: 'yes_no' }),
  watch: one({ holds: 'yes_no' }),
  'test_plan.image': one({
    ask: 'A public container image with the right language and version, such as "golang:1.25". Only for test_profile: custom. Without a digest: a program adds it.',
  }),
  'test_plan.prepare': list({
    ask: 'A command that fetches dependencies, such as "go mod download". Only this one reaches a network, and there only the public package registries. Only for test_profile: custom.',
  }),
  'test_plan.tests': list({
    ask: 'A command that runs the tests. Only for test_profile: custom.',
  }),
  'test_plan.checks': list({
    ask: 'A linter, format check, type check or security scanner that the project really uses, as a command that changes no files and ends with an error when it finds something.',
  }),
  'test_plan.timeout_minutes': one({
    holds: 'number',
    ask: 'How many minutes all tests and checks together may take, once through, 1 to 30. Only from a fact with its source, such as timeout-minutes in CI. Otherwise leave it out.',
  }),
  guidelines: list({
    ask: 'A file in this project that every contributor should read, such as CONTRIBUTING.md. At most 10.',
    question:
      'Do both hold together: this AI policy in your own words, and help in which AI does every step and nobody on our side has read the change?',
    // Naming such a file opens a project that is closed because of it.
    allows_more: (value) => PROSE_FILES.some((path) => path.toLowerCase() === value.toLowerCase()),
  }),
} satisfies Record<string, SettingInfo>;

export type Setting = keyof typeof SETTINGS;
export const SETTING_NAMES = Object.keys(SETTINGS) as Setting[];
export const infoOf = (setting: Setting): SettingInfo => SETTINGS[setting];
/** What an assistant may propose. */
export const PROPOSABLE = SETTING_NAMES.filter((setting) => infoOf(setting).ask !== undefined);

/** What applies when a setting is left out, as text. Empty when it then means "nothing". */
export function defaultOf(setting: Setting): string[] {
  let value: unknown = NOTHING_EXTRA;
  for (const part of setting.split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

export const isSetting = (name: string): name is Setting => Object.hasOwn(SETTINGS, name);
