import { commandRunning, globProblem, oneLine, protectedBy, shorten } from '@invitedhands/protocol';
import { Folder } from '../discovery/folder.ts';
import { alwaysProtected, NOTHING_EXTRA } from './already.ts';
import { MAX_PROTECTED, valuesOf, withEntries } from './edit.ts';
import { ProjectFiles } from './files.ts';
import type { Drop } from './fit.ts';
import { ProjectCommands } from './project.ts';
import type { CommandStage, Entry, FileBehind, PolicyDraft, Source } from './types.ts';
import { quoted, type RanLine, START, Walk } from './walk.ts';

/**
 * Finds the files that decide what a command reports. The protocol protects those that the text of a command names. It
 * cannot see that `npm run lint` runs `tools/lint.mjs`, and a contributor could change that file so that it always succeeds.
 */

const STAGES: readonly CommandStage[] = ['prepare', 'tests', 'checks'];

/** Whether the protocol sees that this command runs this file or takes its settings from it. */
const runs = (run: string, stage: CommandStage, file: string): boolean =>
  commandRunning({ ...NOTHING_EXTRA, test_plan: { [stage]: [run] } }, file) !== null;

export const namedByCommand = (draft: PolicyDraft, file: string): boolean =>
  STAGES.some((stage) => valuesOf(draft, `test_plan.${stage}`).some((run) => runs(run, stage, file)));

/** The files behind a command that its own text does not show. */
export function filesBehind(command: string, stage: CommandStage, project: ProjectCommands): FileBehind[] {
  const found = new Map<string, FileBehind>();
  for (const line of new Walk(project).line(command, START))
    for (const file of filesOf(line, stage, project))
      if (!found.has(file.path) && !(line.from === null && runs(command, stage, file.path)))
        found.set(file.path, file);
  return [...found.values()];
}

/** The files that a step of a workflow runs. */
export function filesRunIn(
  { lines, from, folder }: { lines: readonly string[]; from: string; folder: string },
  project: ProjectCommands,
  tell: (line: RanLine) => void = () => {},
): FileBehind[] {
  const found = new Map<string, FileBehind>();
  for (const line of new Walk(project).shell(lines, { ...START, from, folder })) {
    tell(line);
    for (const file of filesOf(line, 'tests', project)) if (!found.has(file.path)) found.set(file.path, file);
  }
  return [...found.values()];
}

/** The files that decide what one line reports. */
const filesOf = (
  { text, from, folder, commands, guesses }: RanLine,
  stage: CommandStage,
  project: ProjectCommands,
): readonly FileBehind[] =>
  project.once(`behind ${stage} ${from} ${folder}\n${text}`, () =>
    [...commands, ...guesses].flatMap(({ named, files }) => {
      const run = named.map(({ word }) => quoted(word)).join(' ');
      // The protocol decides what running a file means. It gets the full name of the one that is really there. A script
      // that was opened runs in any case, also with options that the protocol does not know.
      const direct = named.filter(
        ({ file }) => file !== null && (files.includes(file) || runs(run, stage, file)),
      );
      const found = direct.map(
        ({ file, name }): FileBehind => ({
          path: file!,
          source: from === null ? null : naming(project.files, from, name),
        }),
      );
      const others = files.filter((file) => !direct.some((one) => one.file === file));
      return [...found, ...others.map((file): FileBehind => ({ path: file, source: null }))].filter(
        ({ path: file }) => !alwaysProtected(file),
      );
    }),
  );

function naming(files: ProjectFiles, from: string, name: string): Source | null {
  const text = name.replace(/^\.\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return files.find(from, new RegExp(text));
}

/** From this number on, one line with a pattern is easier to read than a line for each file. */
const MANY = 3;

/** `a/one/lint.js`, `a/two/lint.js` and `a/three/lint.js` become `a/<any>/lint.js`. Each file is only in one pattern. */
function together(files: readonly FileBehind[]): FileBehind[] {
  const patterns = ({ path: file }: FileBehind): string[] => {
    const parts = file.split('/');
    return parts.slice(0, -1).map((_, index) => parts.with(index, '*').join('/'));
  };
  const groups = Map.groupBy(
    files.flatMap((file) => patterns(file).map((pattern) => ({ pattern, file }))),
    ({ pattern }) => pattern,
  );
  const size = (pattern: string): number => groups.get(pattern)!.length;
  const result = new Map<string, FileBehind>();
  for (const file of files) {
    const [best = ''] = patterns(file).sort((a, b) => size(b) - size(a));
    const name = best !== '' && size(best) >= MANY && globProblem(best) === null ? best : file.path;
    if (!result.has(name)) result.set(name, { ...file, path: name });
  }
  return [...result.values()];
}

/** How many of the lines that these files need find no room in a policy. */
export const withoutRoom = (files: readonly FileBehind[]): number =>
  Math.max(0, together(files).length - MAX_PROTECTED);

/** Adds what the workflows of the project run. That counts most when nobody else runs any tests. */
export function withWorkflowFiles(draft: PolicyDraft, files: readonly FileBehind[]): PolicyDraft {
  const setting = 'changes.protected_paths';
  const own = draft[setting] ?? [];
  const globs = own.map(({ value }) => value);
  const more = together(files.filter(({ path: file }) => protectedBy(globs, file) === null)).map(
    ({ path: file, source }): Entry => ({ value: file, by: 'files', reason: RUN_BY_WORKFLOWS, source }),
  );
  return withEntries(draft, setting, [...own, ...more].slice(0, Math.max(own.length, MAX_PROTECTED)));
}
const RUN_BY_WORKFLOWS = 'your workflows run this file, so a change to it could make them always succeed';

/** Adds what stands behind the commands of a draft to the protected files. `behind` knows the files of one command. */
export function withFilesBehind(
  draft: PolicyDraft,
  behind: (run: string, stage: CommandStage) => FileBehind[],
  drop: Drop = () => undefined,
): PolicyDraft {
  const setting = 'changes.protected_paths';
  const entries: Entry[] = [...(draft[setting] ?? [])];
  const done = new Set<string>();
  let more = 0;
  const add = (run: string, stage: CommandStage): void => {
    const globs = entries.map(({ value }) => value);
    const open = behind(run, stage).filter(({ path: file }) => {
      if (done.has(file)) return false;
      done.add(file);
      return protectedBy(globs, file) === null && !namedByCommand(draft, file);
    });
    for (const { path: file, source } of together(open)) {
      if (entries.length < MAX_PROTECTED)
        entries.push({ value: file, by: 'files', reason: whyProtected(run, stage), source });
      else more++;
    }
  };
  // This profile runs the test script of the project, whatever that one does.
  if (valuesOf(draft, 'quality.test_profile')[0] === 'npm-test') add('npm test', 'tests');
  for (const stage of STAGES) for (const run of valuesOf(draft, `test_plan.${stage}`)) add(run, stage);
  if (more > 0)
    drop(setting, `${more} more files that these commands run`, `there is only room for ${MAX_PROTECTED}`);
  return withEntries(draft, setting, entries);
}

function whyProtected(run: string, stage: CommandStage): string {
  const name = `"${shorten(oneLine(run), 80)}"`;
  return stage === 'prepare'
    ? `${name} runs this file before the tests, so a change to it could make them always succeed`
    : `a change to this file could make ${name} always succeed`;
}

export function protectedIn(draft: PolicyDraft, project: ProjectCommands, drop?: Drop): PolicyDraft {
  const result = withFilesBehind(draft, (run, stage) => filesBehind(run, stage, project), drop);
  if (project.files.late())
    drop?.(
      'changes.protected_paths',
      'files that your commands run',
      'there was not enough time to find them all',
    );
  return result;
}

/** Call this after somebody changed the commands of a draft. Doing it twice changes nothing more. */
export function withProtectedScripts(draft: PolicyDraft, named: string | Folder): PolicyDraft {
  const files = new ProjectFiles(typeof named === 'string' ? new Folder(named) : named);
  return protectedIn(draft, new ProjectCommands(files));
}
