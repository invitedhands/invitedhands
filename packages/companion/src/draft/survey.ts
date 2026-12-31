import { Folder } from '../discovery/folder.ts';
import { localLicence } from '../policy/licence.ts';
import { lintNpmProject } from '../sandbox/npm-project.ts';
import { filesBehind, withoutRoom } from './behind.ts';
import { ciFiles, MOST_LINES, type Run, readWorkflows, type Workflows } from './ci.ts';
import { commandProblem, installs, kindByName, reaches, simpleCommands } from './commands.ts';
import { findDocuments, signOff } from './documents.ts';
import {
  commitStyle,
  labels,
  languages,
  MANIFESTS,
  protect,
  TEST_FOLDER,
  unknownLicence,
  versionFiles,
} from './facts.ts';
import { ProjectFiles, type ReadLimits } from './files.ts';
import { lastCommits } from './git-log.ts';
import { placeOf } from './parts.ts';
import { ProjectCommands } from './project.ts';
import { supported, threatModel } from './supported.ts';
import { configuredTools, INSTALL_WITH, missingIn, toolOf } from './tools.ts';
import type { CommandKind, FoundCommand, Source, Survey } from './types.ts';
import { distinct, namesIn, programOf } from './words.ts';
import { workflowFiles } from './workflow-files.ts';

/** Reads a checkout and says what is in it. Nothing is run, nothing is sent, and no judgement is made about quality. */

const MAX_COMMANDS = 150;
const MAX_FACTS = 60;
const COMMITS = 50;

export function survey(
  named: string | Folder,
  options: { limits?: Partial<ReadLimits>; clock?: () => number } = {},
): Survey {
  const folder = typeof named === 'string' ? new Folder(named) : named;
  const files = new ProjectFiles(folder, options.limits, options.clock);
  const project = new ProjectCommands(files);
  const { tree } = project;
  const documents = findDocuments(files, tree);
  const workflows = readWorkflows(project);
  // A step that has to pass says more than the same command in another one that may fail.
  const inCi = workflows.runs.toSorted((a, b) => Number(a.optional) - Number(b.optional));
  const all = distinct([...inCi, ...scripts(files, project)], ({ run }) => run);
  const runs = all.slice(0, MAX_COMMANDS);
  if (all.length > runs.length || inCi.length >= MOST_LINES)
    files.notes.push(
      `Your workflows and scripts name very many commands. Only the first ${MAX_COMMANDS} were judged.`,
    );
  const commits = commitStyle(lastCommits(folder, COMMITS, () => files.late()).map(({ message }) => message));
  const licence = localLicence(folder) ?? unknownLicence(tree);
  const facts = {
    documents,
    actions: distinct(workflows.uses, ({ uses }) => uses).slice(0, MAX_FACTS),
    tools: configuredTools(files, tree.files),
    versions: [...versionFiles(files), ...workflows.versions].slice(0, MAX_FACTS),
    manifests: tree.files
      .filter((path) => MANIFESTS.has(path.slice(path.lastIndexOf('/') + 1)))
      .slice(0, MAX_FACTS),
    npm_test: npmTestProblem(files),
    languages: languages(tree),
    test_folders: tree.folders.filter((path) => TEST_FOLDER.test(path)).slice(0, 20),
    protect: protect(files, tree),
    labels: distinct(labels(files, tree), ({ name }) => name.toLowerCase()).slice(0, MAX_FACTS),
    licence: licence && { path: licence.file, name: licence.name },
    sign_off: signOff(files, documents),
    commits,
    threat_model: threatModel(files, tree),
  };
  // The commands come last. Following them takes the longest, and nothing else shall be missing because of that.
  const commands = judged(runs, project);
  const workflow_files = workflowFiles(ciFiles(tree), project);
  const more = withoutRoom(workflow_files);
  if (more > 0) files.notes.push(NO_ROOM(more));
  return {
    ...facts,
    commands,
    supports: supported(files, commands),
    ...onPullRequest(workflows, commands),
    workflow_files,
    coverage: {
      files: tree.files.length,
      bytes: files.bytes,
      complete: files.complete,
      notes: files.notes.slice(0, 40),
    },
  };
}

/** The judgement of the program that runs the tests, so that nothing is suggested which it refuses later. */
export const npmTestProblem = (files: ProjectFiles): string | null =>
  files.has('package-lock.json')
    ? (lintNpmProject(files.text('package.json'), files.lockFile('package-lock.json')).problems[0] ?? null)
    : 'there is no package-lock.json';

const NO_ROOM = (more: number): string =>
  `Your workflows run very many scripts. The list of files that volunteers may not change is full, and ${more} more stay open. A pattern for a whole folder takes one line.`;

function onPullRequest(
  { starts, runs, for_some_files }: Workflows,
  commands: readonly FoundCommand[],
): Pick<Survey, 'on_pull_request' | 'tests_pull_requests'> {
  const tests = new Set(commands.filter(({ kind }) => kind === 'test').map(({ run }) => run));
  const testsIn = ({ path }: Source): Run[] =>
    runs.filter(({ run, source }) => source.path === path && tests.has(run));
  const always = starts.find(
    (start) =>
      !for_some_files.has(start.path) &&
      testsIn(start).some(({ optional, sometimes }) => !optional && !sometimes),
  );
  const some = starts.find((start) => testsIn(start).length > 0);
  return { on_pull_request: always ?? some ?? starts[0] ?? null, tests_pull_requests: always !== undefined };
}

function judged(runs: readonly Run[], project: ProjectCommands): FoundCommand[] {
  const prepare = runs.map(({ run }) => run).filter(installs);
  const commands: FoundCommand[] = [];
  for (const { optional, sometimes: _, ...found } of runs) {
    const { run } = found;
    const kind = kindOf(run, project);
    const stage = kind === 'install' ? 'prepare' : kind === 'test' ? 'tests' : 'checks';
    const problem =
      commandProblem(run, kind === 'install' ? 'prepare' : 'checks', project) ??
      (optional ? 'your CI goes on when it fails, so it may be failing today' : null) ??
      missing(run, prepare, project);
    const behind = problem ? [] : filesBehind(run, stage, project);
    // Whatever was found out after the time was over may be wrong.
    if (project.files.late()) break;
    commands.push({ ...found, kind, problem, files: behind });
  }
  return commands;
}

function missing(run: string, prepare: string[], project: ProjectCommands): string | null {
  const simple = reaches(run, project);
  for (const image of ['golang', 'rust', 'python', 'node']) {
    const name = missingIn(image, simple, prepare);
    if (name && !Object.hasOwn(INSTALL_WITH, name))
      return `${name} is not part of the official images. Install it first, or choose another image`;
  }
  return null;
}

/** Every place in which CI or the project itself names a command that has to pass. */
export const requiredRuns = (project: ProjectCommands): readonly Run[] =>
  project.once('required runs', () =>
    [...readWorkflows(project).runs, ...scripts(project.files, project)].filter(({ optional }) => !optional),
  );

/** Short names for work that a project has already prepared: npm scripts and make targets. */
function scripts(files: ProjectFiles, project: ProjectCommands): Run[] {
  const found: Run[] = [];
  const add = (run: string, source: Source | null): void =>
    void (
      source && found.push({ run, source, from: 'script', limit: null, optional: false, sometimes: false })
    );
  const start = files.find('package.json', /^\s*"scripts"\s*:/)?.line ?? 1;
  for (const name of project.scripts?.keys() ?? []) {
    if (kindByName(name) === 'other' || !/^[\w:.-]{1,80}$/.test(name)) continue;
    const pattern = new RegExp(`"${name.replaceAll('.', '\\.')}"\\s*:`);
    add(
      name === 'test' ? `${packageManager(files)} test` : `${packageManager(files)} run ${name}`,
      files.find('package.json', pattern, start),
    );
  }
  const { makefile } = project;
  for (const name of project.targets?.keys() ?? []) {
    if (!makefile || kindByName(name) === 'other' || !/^[\w.-]{1,60}$/.test(name)) continue;
    add(
      `make ${name}`,
      files.find(makefile, new RegExp(`^(?:[^:#=]*\\s)?${name.replaceAll('.', '\\.')}(?:\\s[^:#=]*)?:`)),
    );
  }
  return found;
}

function packageManager(files: ProjectFiles): string {
  if (files.has('package-lock.json')) return 'npm';
  if (files.has('pnpm-lock.yaml')) return 'pnpm';
  return files.has('yarn.lock') ? 'yarn' : 'npm';
}

const HAVE_NAMES = new Set(['npm', 'pnpm', 'yarn', 'bun', 'make', 'just', 'composer']);

/** What a command does, judged by the tools it reaches and then by its name. */
function kindOf(run: string, project: ProjectCommands): CommandKind {
  if (installs(run)) return 'install';
  const reached = reaches(run, project);
  const names = (simpleCommands(run) ?? []).flatMap((words) => {
    if (!HAVE_NAMES.has(programOf(words[0]!))) return [];
    // Without the `docs` of `make -C docs check`.
    const [, ...args] = placeOf(words, '', project)?.rest ?? words;
    return namesIn(args).filter((name) => !/^run(?:-script)?$/.test(name));
  });
  const kindsByName = names.map(kindByName).filter((kind) => kind !== 'other');
  const named = kindsByName.find((kind) => kind === 'test') ?? kindsByName[0] ?? 'other';
  const kinds = new Set(reached.flatMap((simple) => toolOf(simple)?.kind ?? []));
  // A script called "test" may also run a linter first. What people call it says what it is for.
  if (named === 'test' || kinds.has('test')) return 'test';
  if (named !== 'other') return named;
  return (
    [...kinds][0] ??
    (reached.some((simple) => /^(?:go|cargo|npm run|make|mvn|gradlew?) (?:build|compile)/.test(simple))
      ? 'build'
      : 'other')
  );
}
