import { TASK_TYPES, type TaskType } from '@invitedhands/protocol';
import { alwaysProtected, understoodAnyway } from './already.ts';
import { withFilesBehind, withWorkflowFiles } from './behind.ts';
import { withEntries } from './edit.ts';
import { fitted } from './fit.ts';
import type { Setting } from './settings.ts';
import { INSTALL_WITH, missingIn } from './tools.ts';
import type {
  CommandKind,
  DocumentKind,
  Entry,
  FileBehind,
  FoundCommand,
  PolicyDraft,
  Source,
  Survey,
} from './types.ts';
import { folderIn, inFolder } from './words.ts';
import { guidelineRoom } from './written-policy.ts';

/**
 * Starting values for somebody who fills in everything by hand. Only what the project itself shows, and nothing that
 * allows more than the careful defaults: which work to accept and whether pull requests are opened stays open.
 */

const entry = (value: string, reason: string | null, source: Source | null = null): Entry => ({
  value,
  by: 'files',
  reason,
  source,
});

export function manualDefaults(survey: Survey): PolicyDraft {
  let draft: PolicyDraft = {};
  const put = (setting: Setting, entries: Entry[]): void => {
    draft = withEntries(draft, setting, entries);
  };
  for (const type of TASK_TYPES) put(`tasks.type_labels.${type}`, ownLabels(survey, type));
  put(
    'changes.protected_paths',
    survey.protect
      .filter(({ glob }) => !alwaysProtected(glob))
      .map(({ glob, reason, source }) => entry(glob, reason, source)),
  );
  put('submission.sign_off', signOff(survey));
  put(
    'about.supports',
    survey.supports.map(({ value, source }) => entry(value, null, source)),
  );
  if (survey.threat_model) put('about.threat_model', [entry(survey.threat_model, null)]);
  for (const [type, title] of titles(survey)) put(`submission.titles.${type}`, [title]);
  for (const [setting, entries] of testing(survey)) put(setting, entries);
  put(
    'guidelines',
    guidelines(survey).map((path) => entry(path, null)),
  );
  const behind = (run: string): FileBehind[] =>
    survey.commands.find((command) => command.run === run)?.files ?? [];
  // Also when volunteers run tests: a green workflow is what a maintainer sees first.
  const complete = withWorkflowFiles(withFilesBehind(draft, behind), survey.workflow_files);
  return fitted(complete, () => undefined);
}

/** Every volunteer's agent reads all of them, so files that say the same to different agents are named once. */
function guidelines({ documents }: Survey): string[] {
  const paths = (wanted: DocumentKind): string[] =>
    documents.filter(({ kind }) => kind === wanted).map(({ path }) => path);
  const agents = paths('agent_instructions');
  const forAgents = agents.includes('AGENTS.md') ? ['AGENTS.md'] : agents.slice(0, 1);
  return [...paths('contributing'), ...paths('style_guide'), ...forAgents].slice(
    0,
    guidelineRoom(paths('ai_policy').length),
  );
}

function ownLabels(survey: Survey, type: TaskType): Entry[] {
  return survey.labels
    .filter((label) => label.type === type && !understoodAnyway(label.name))
    .slice(0, 10)
    .map(({ name, source }) => entry(name, null, source));
}

function signOff({ sign_off, commits }: Survey): Entry[] {
  if (sign_off) return [entry(sign_off.kind, null, sign_off.source)];
  if (!commits || commits.read < 10 || commits.signed_off < commits.read * 0.8) return [];
  return [
    entry('dco', `${commits.signed_off} of the last ${commits.read} commits have a Signed-off-by line`),
  ];
}

function titles({ commits }: Survey): [TaskType, Entry][] {
  if (!commits || commits.read < 5 || commits.conventional < commits.read * 0.6) return [];
  const reason = `${commits.conventional} of the last ${commits.read} commits look like this`;
  const often = (words: string[]): string =>
    words.reduce((best, word) => ((commits.words[word] ?? 0) > (commits.words[best] ?? 0) ? word : best));
  const word: Record<TaskType, string> = {
    bugfix: 'fix',
    tests: often(['test', 'tests']),
    documentation: often(['docs', 'doc']),
    improvement: often(['refactor', 'feat', 'perf', 'chore']),
  };
  return TASK_TYPES.map((type) => [type, entry(`${word[type]}: {title}`, reason)]);
}

/** How each language usually works when a project does not show its own way. */
interface Language {
  name: string;
  manifests: string[];
  image: string;
  prepare: string;
  /** What fetches the packages of the project itself, and not only a tool. */
  fetches: RegExp;
  tests: string;
  /** Programs that belong to this language, so that commands for a second one stay out. */
  programs: RegExp;
}
const LANGUAGES: Language[] = [
  {
    name: 'Go',
    manifests: ['go.mod'],
    image: 'golang',
    prepare: 'go mod download',
    fetches: /^go (?:mod|get)\b/,
    tests: 'go test ./...',
    programs: /^(?:go|gofmt|gofumpt|goimports|golangci-lint|staticcheck|gosec|gotestsum|test|make)\b/,
  },
  {
    name: 'Rust',
    manifests: ['Cargo.toml'],
    image: 'rust',
    prepare: 'cargo fetch',
    fetches: /^cargo (?:fetch|vendor)\b/,
    tests: 'cargo test',
    programs: /^(?:cargo|rustfmt|make)\b/,
  },
  {
    name: 'Python',
    manifests: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'],
    image: 'python',
    prepare: 'python -m pip install .',
    fetches: /\b(?:install|sync)\b/,
    tests: 'python -m pytest',
    programs:
      /^(?:python3?|pip3?|pytest|ruff|black|isort|flake8|pylint|mypy|pyright|bandit|uv|poetry|pdm|hatch|pipenv|coverage|make)\b/,
  },
  {
    name: 'Ruby',
    manifests: ['Gemfile'],
    image: 'ruby',
    prepare: 'bundle install',
    fetches: /^bundle install\b/,
    tests: 'bundle exec rake test',
    programs: /^(?:bundle|rake|rspec|rubocop|brakeman|ruby|make)\b/,
  },
  {
    name: 'Node.js',
    manifests: ['package.json'],
    image: 'node',
    prepare: 'npm install --ignore-scripts',
    fetches: /\b(?:ci|i|install)\b/,
    tests: 'npm test',
    programs: /^(?:npm|npx|node|pnpm|yarn|corepack|bun|make)\b/,
  },
];
/** The usual command for a tool that is set up but never called in a file we can read. */
const USUAL: Record<string, string> = {
  ESLint: 'npx eslint .',
  Prettier: 'npx prettier --check .',
  Biome: 'npx biome check .',
  TypeScript: 'npx tsc --noEmit',
  Ruff: 'ruff check .',
  Black: 'black --check .',
  isort: 'isort --check .',
  Flake8: 'flake8',
  mypy: 'mypy .',
  Bandit: 'bandit -r . -x ./tests',
  RuboCop: 'bundle exec rubocop',
};
/** Such tests need a browser or a running service, and there is none. */
const NEEDS_MORE =
  /(?:^|[^a-z])(?:e2e|end-to-end|integration|browsers?|smoke|acceptance|playwright|cypress)(?:[^a-z]|$)/i;
const CHECKS: CommandKind[] = ['lint', 'format', 'types', 'security'];

interface Home {
  language: Language;
  /** The top folder, or the one in which CI runs its commands when the project itself lies there. */
  folder: string;
}

function homeOf(survey: Survey): Home | null {
  for (const folder of new Set(['', ...survey.commands.map(({ run }) => folderIn(run).folder)])) {
    const language = mainLanguage(survey, folder);
    if (language) return { language, folder };
  }
  return null;
}

const hasIn = (survey: Survey, folder: string, file: string): boolean =>
  survey.manifests.includes(folder === '' ? file : `${folder}/${file}`);

function mainLanguage(survey: Survey, folder: string): Language | null {
  const possible = LANGUAGES.filter(({ manifests }) => manifests.some((file) => hasIn(survey, folder, file)));
  const files = ({ name }: Language): number =>
    survey.languages
      .filter(
        (item) =>
          item.name === name ||
          (name === 'Node.js' && /^(?:Type|Java)Script$|^Vue$|^Svelte$/.test(item.name)),
      )
      .reduce((sum, item) => sum + item.files, 0);
  return possible.sort((a, b) => files(b) - files(a))[0] ?? null;
}

const fromCommand = ({ run, source }: FoundCommand): Entry => entry(run, null, source);

function testing(survey: Survey): [Setting, Entry[]][] {
  const home = homeOf(survey);
  if (!home) return [];
  const { language } = home;
  const usable = survey.commands.filter(
    ({ run, problem }) => problem === null && language.programs.test(folderIn(run).run),
  );
  /** What CI runs is what the maintainer relies on. Scripts are the second choice. */
  const pick = (kind: CommandKind, max: number): Entry[] => {
    const ofKind = usable.filter((command) => command.kind === kind);
    const ci = ofKind.filter(({ from }) => from === 'ci');
    return (ci.length > 0 ? ci : ofKind).slice(0, max).map(fromCommand);
  };
  const checks = CHECKS.flatMap((kind) => {
    const found = pick(kind, 3);
    return found.length > 0 ? found : usualFor(survey, home, kind);
  }).slice(0, 10);

  if (language.name === 'Node.js') {
    const script = survey.commands.find(({ run, problem }) => run === 'npm test' && problem === null);
    if (script && survey.npm_test === null) {
      const reason = 'the test script is a plain "node --test", and there is a package-lock.json';
      return [
        ['quality.test_profile', [entry('npm-test', reason, script.source)]],
        ['test_plan.checks', checks],
        [
          'test_plan.timeout_minutes',
          checks.length > 0 ? timeLimit(survey, ['npm test', ...values(checks)]) : [],
        ],
      ];
    }
  }
  const found = pick('test', 10)
    .filter(({ value }) => !NEEDS_MORE.test(value))
    .slice(0, 3);
  // Without any sign of tests or checks there is nothing to run, and documentation needs nothing.
  if (found.length === 0 && checks.length === 0 && survey.test_folders.length === 0) return [];
  const usual = `the usual command for ${language.name}, because no file here shows another one`;
  const tests = found.length > 0 ? found : [entry(inFolder(home.folder, language.tests), usual)];
  return [
    [
      'quality.test_profile',
      [entry('custom', `runs your own commands in a container with ${language.name}`)],
    ],
    ['test_plan.image', [versionOf(survey, language)]],
    ['test_plan.prepare', preparing(survey, home, pick('install', 5), [...tests, ...checks])],
    ['test_plan.tests', tests],
    ['test_plan.checks', checks],
    ['test_plan.timeout_minutes', timeLimit(survey, values([...tests, ...checks]))],
  ];
}

const values = (entries: Entry[]): string[] => entries.map(({ value }) => value);

/** What applies without a value. Less than this would only stop slower computers. */
const USUAL_MINUTES = 10;
const MOST_MINUTES = 30;

/**
 * CI gives each job a limit, and here one person does the work of all of them, so the limits add up. Without a limit for
 * every command nothing is known, and nothing is suggested.
 */
function timeLimit(survey: Survey, runs: string[]): Entry[] {
  const limits = runs.map((run) => survey.commands.find((command) => command.run === run)?.limit ?? null);
  const jobs = new Map(
    limits.flatMap((limit) => (limit ? [[`${limit.source.path}:${limit.source.line}`, limit]] : [])),
  );
  const minutes = [...jobs.values()].reduce((sum, limit) => sum + limit.minutes, 0);
  if (limits.includes(null) || minutes <= USUAL_MINUTES) return [];
  const more = minutes > MOST_MINUTES ? `, and ${MOST_MINUTES} is the most here` : '';
  const reason = `CI allows ${minutes} minutes for the same commands${more}`;
  return [entry(String(Math.min(minutes, MOST_MINUTES)), reason, [...jobs.values()][0]!.source)];
}

/** The project's own packages first. A tool is only installed when one of the commands uses it. */
function preparing(survey: Survey, home: Home, found: Entry[], commands: Entry[]): Entry[] {
  const { language } = home;
  // Another workflow may install the same things in another way.
  const file = commands.find(({ source }) => source)?.source?.path;
  const near = found.filter(({ source }) => source?.path === file);
  const used = (near.length > 0 ? near : found).filter(({ value }) => {
    const tool = /^(?:go|cargo) install \S*?([\w-]+)(?:@\S*)?(?: .*)?$/
      .exec(folderIn(value).run)?.[1]
      ?.replace(/^cargo-/, '');
    return !tool || commands.some((command) => command.value.includes(tool));
  });
  const fetched = used.some(({ value }) => language.fetches.test(folderIn(value).run));
  const all = fetched ? used : [prepareFor(survey, home, commands), ...used];
  const runs = [...all, ...commands].map(({ value }) => value);
  const missing = missingIn(language.image, runs, runs);
  if (!missing || !Object.hasOwn(INSTALL_WITH, missing)) return all;
  return [
    entry(INSTALL_WITH[missing]!, `the official image ${language.image} does not have ${missing}`),
    ...all,
  ];
}

function usualFor(survey: Survey, { language, folder }: Home, kind: CommandKind): Entry[] {
  return survey.tools.flatMap(({ name, kind: own, source }) => {
    const run = own === kind && Object.hasOwn(USUAL, name) ? USUAL[name] : undefined;
    return run && language.programs.test(run)
      ? [entry(inFolder(folder, run), `the usual command for ${name}, which is set up here`, source)]
      : [];
  });
}

/** Python tools are packages, so whatever the commands need has to be installed first. */
function prepareFor(survey: Survey, { language, folder }: Home, commands: Entry[]): Entry {
  const usual = (run: string): Entry =>
    entry(inFolder(folder, run), `the usual way to fetch packages for ${language.name}`);
  const has = (file: string): boolean => hasIn(survey, folder, file);
  if (language.name === 'Rust' && has('Cargo.lock')) return usual('cargo fetch --locked');
  if (language.name === 'Node.js')
    return usual(NODE_LOCKS.find(([file]) => has(file))?.[1] ?? language.prepare);
  if (language.name !== 'Python') return usual(language.prepare);
  const words = new Set(commands.flatMap(({ value }) => value.split(/\s+/)));
  const tools = PYTHON_TOOLS.filter((name) => words.has(name));
  const lists = PYTHON_LISTS.filter(has).map((path) => `-r ${path}`);
  return usual(`python -m pip install ${[...(lists.length > 0 ? lists : ['.']), ...tools].join(' ')}`);
}
const PYTHON_LISTS = ['dev-requirements.txt', 'requirements-dev.txt', 'requirements.txt'];
const NODE_LOCKS: [file: string, run: string][] = [
  ['package-lock.json', 'npm ci --ignore-scripts'],
  ['npm-shrinkwrap.json', 'npm ci --ignore-scripts'],
  ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile --ignore-scripts'],
  ['yarn.lock', 'yarn install --frozen-lockfile --ignore-scripts'],
];
const PYTHON_TOOLS = ['pytest', 'ruff', 'black', 'isort', 'flake8', 'mypy', 'bandit', 'pylint', 'pyright'];

function versionOf(survey: Survey, language: Language): Entry {
  const order = (version: string): number =>
    version.split('.').reduce((sum, part, index) => sum + Number(part) / 1000 ** index, 0);
  const found = survey.versions.filter((item) => item.language === language.name);
  // A file that fixes the version comes first in the list. Among those that CI tries, the newest is taken.
  const fixed = found.find(({ source }) => !source.path.includes('/'));
  const newest = found.toSorted((a, b) => order(b.version) - order(a.version))[0];
  const best = fixed ?? newest;
  const name = (version: string): string => `docker.io/library/${language.image}:${version}`;
  if (best) return entry(name(best.version), null, best.source);
  return entry(
    name(language.name === 'Node.js' ? 'lts' : language.name === 'Python' ? '3' : '1'),
    'no file here names a version',
  );
}
