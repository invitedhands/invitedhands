import { join } from 'node:path';
import type { Changeset, Policy } from '@invitedhands/protocol';
import type { FileRead, Folder } from '../discovery/folder.ts';
import { ProjectFiles, type Tree as Survey } from '../draft/files.ts';
import { ProjectCommands } from '../draft/project.ts';
import { programOf } from '../draft/words.ts';
import { type ReadWorkflows, whatRuns } from '../draft/workflow-files.ts';
import { neutralFolder } from '../platform/index.ts';
import { waysToSecrets } from '../policy/reaches-secrets.ts';
import { isWorkflow } from '../policy/workflows.ts';
import { asText, type Tree } from '../workspace/index.ts';
import { loader } from './loads.ts';
import { isLikeAnOption, isListFor, isOffLimits } from './off-limits.ts';
import type { LookFirst } from './types.ts';
import { factsOf, understand } from './understood.ts';

/**
 * Names the files of a change that can run something by themselves: workflows, what they start, settings of tools, and
 * instructions for AI programs. A script of the release can do damage only after the merge, and no lock stops that, so
 * the maintainer has to know where to look first.
 */

const LIMITS = { file_bytes: 256 * 1024, total_bytes: 32 * 1024 * 1024, ms: 10_000 };
const MOST_WORKFLOWS = 60;

/** Of these, only the changed ones matter here. No list of commands and no part of a Makefile has such a name. */
const CODE_OR_PAGE =
  /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|scala|swift|[ch](?:pp|c|h)?|cs|php|md|mdx|rst|adoc|html?|s?css|svg|png|jpe?g|gif|webp|snap|map)$/i;

/** The project with the change, read like a folder, although nothing of it is on the disk. */
class FilesInMemory extends ProjectFiles {
  readonly #sizes: ReadonlyMap<string, number>;
  readonly #changed: ReadonlySet<string>;

  constructor(
    texts: ReadonlyMap<string, string | null>,
    sizes: ReadonlyMap<string, number>,
    changed: ReadonlySet<string>,
  ) {
    const folder: Pick<Folder, 'root' | 'read'> = {
      // For whatever would look at the disk all the same: there is nothing.
      root: join(neutralFolder(), 'nonexistent', 'nothing'),
      read: (path): FileRead => {
        const text = texts.get(path) ?? null;
        if (text !== null) return { ok: true, text };
        return sizes.has(path)
          ? { ok: false, reason: 'refused', why: 'it is too large or no text' }
          : { ok: false, reason: 'missing' };
      },
    };
    super(folder, { ...LIMITS, files: Number.MAX_SAFE_INTEGER });
    this.#sizes = sizes;
    this.#changed = changed;
  }

  /** Without the files that nobody asks about, because each of them is compared with every command. */
  override walk(): Survey {
    const files = [...this.#sizes.keys()]
      .filter((path) => this.#changed.has(path) || !CODE_OR_PAGE.test(path))
      .sort();
    const folders = new Set<string>();
    for (const file of files)
      for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
        if (folders.has(file.slice(0, end))) break;
        folders.add(file.slice(0, end));
      }
    return { files, folders: [...folders].sort(), copied: [] };
  }

  override has(path: string): boolean {
    return this.#sizes.has(path);
  }

  override size(path: string): number {
    return this.#sizes.get(path) ?? 0;
  }
}

interface Version {
  sizes: ReadonlyMap<string, number>;
  texts: ReadonlyMap<string, string | null>;
}

async function versionOf(tree: Tree): Promise<Version> {
  const { files } = await tree.walk();
  const sizes = new Map([...files].map(([path, { size }]) => [path, size]));
  const texts = new Map<string, string | null>();
  for (const [path, size] of sizes)
    texts.set(path, size > LIMITS.file_bytes ? null : asText(await tree.read(path)));
  return { sizes, texts };
}

/** What the main branch has after the merge, as long as both sides did not change the same file. */
function merged(today: Version, after: Version, changed: ReadonlySet<string>): Version {
  const take = <T>(from: ReadonlyMap<string, T>, to: ReadonlyMap<string, T>): Map<string, T> =>
    new Map([
      ...[...from].filter(([path]) => !changed.has(path)),
      ...[...to].filter(([path]) => changed.has(path)),
    ]);
  return { sizes: take(today.sizes, after.sizes), texts: take(today.texts, after.texts) };
}

const reachesSecrets = (workflow: string | null): boolean => waysToSecrets(workflow).length > 0;

export interface Found {
  look_first: LookFirst[];
  /**
   * True only when every command of every workflow with secrets is known to start nothing, or was followed to its end.
   * For most releases that is not so.
   */
  complete: boolean;
  /** Workflows with secrets that run tests. All code of the change runs there. */
  tests_run_in: string[];
}

/** For each file, the workflows that run it, and whether they reach a secret. */
type Runs = Map<string, Map<string, boolean>>;
/** For each workflow that reaches a secret, the names of the programs in it. */
type Programs = Map<string, Set<string>>;

const programsOf = ({ lines }: ReadWorkflows): string[] =>
  lines.flatMap(({ commands }) =>
    commands.flatMap(({ words, wrappers }) => [programOf(words[0] ?? ''), ...wrappers]),
  );

/** Returns whether everything could be followed. */
function findRuns(
  { texts, sizes }: Version,
  changed: ReadonlySet<string>,
  runs: Runs,
  programs: Programs,
  tests_run_in: Set<string>,
): boolean {
  const files = new FilesInMemory(texts, sizes, changed);
  const project = new ProjectCommands(files);
  const workflows = project.tree.files.filter(isWorkflow);
  const loadedBy = loader({
    text: (path) => files.text(path),
    has: (path) => files.has(path),
    isOwnPackage: (name) => factsOf(project).packages.has(name),
  });
  let complete = workflows.length <= MOST_WORKFLOWS;
  for (const workflow of workflows.slice(0, MOST_WORKFLOWS)) {
    const text = files.text(workflow);
    if (text === null) complete = false;
    const reaches_secrets = reachesSecrets(text);
    const read = whatRuns([workflow], project);
    const started = read.files.map(({ path }) => path);
    let paths: Iterable<string> = started;
    // What a workflow without secrets loads is most of the project, and it can take nothing.
    if (reaches_secrets) {
      const { sure, tests, scripts } = understand(read, project);
      if (!sure || !loadedBy(scripts).sure) complete = false;
      if (tests) tests_run_in.add(workflow);
      programs.set(workflow, new Set([...(programs.get(workflow) ?? []), ...programsOf(read)]));
      paths = [...loadedBy([...started, ...scripts]).paths, ...[...changed].filter(isLikeAnOption)];
    }
    for (const path of paths) {
      const known = runs.get(path) ?? new Map<string, boolean>();
      runs.set(path, known.set(workflow, reaches_secrets || (known.get(workflow) ?? false)));
    }
  }
  return complete && files.complete;
}

/**
 * `after`: the project with the change. `today`: the main branch, where a pull request began earlier. Its workflows are
 * the ones that run after the merge, and whoever opens a pull request chooses how old its start is.
 */
export async function findLookFirst(
  changeset: Changeset,
  after: Tree,
  policy: Policy,
  today?: Tree,
): Promise<Found> {
  const changed = new Set(changeset.files.map(({ path }) => path));
  const now = await versionOf(after);
  const main = today && (await versionOf(today));
  const runs: Runs = new Map();
  const programs: Programs = new Map();
  const tests_run_in = new Set<string>();
  let complete = true;
  // The main branch alone as well: where both sides changed package.json, nobody knows here how they will be put together.
  for (const version of main ? [now, main, merged(main, now, changed)] : [now])
    complete = findRuns(version, changed, runs, programs, tests_run_in) && complete;
  const look_first = changeset.files
    .map(({ path }): LookFirst => {
      const itself = isWorkflow(path)
        ? [{ workflow: path, reaches_secrets: reachesSecrets(now.texts.get(path) ?? null) }]
        : [];
      const others = [...(runs.get(path) ?? [])].map(([workflow, reaches_secrets]) => ({
        ...{ workflow, reaches_secrets },
      }));
      const runs_in = [...itself, ...others]
        .toSorted((a, b) => Number(b.reaches_secrets) - Number(a.reaches_secrets))
        .slice(0, 20);
      const installed_in = [...programs]
        .filter(([, names]) => isListFor(path, names))
        .map(([workflow]) => workflow)
        .slice(0, 20);
      return { path, is_off_limits: isOffLimits(policy, path), runs_in, installed_in };
    })
    .filter((one) => one.is_off_limits || one.runs_in.length + one.installed_in.length > 0)
    .toSorted((a, b) => rank(b) - rank(a));
  return { look_first, complete, tests_run_in: [...tests_run_in].slice(0, MOST_WORKFLOWS) };
}

const rank = ({ is_off_limits, runs_in, installed_in }: LookFirst): number =>
  (installed_in.length > 0 || runs_in.some(({ reaches_secrets }) => reaches_secrets) ? 2 : 0) +
  (is_off_limits ? 1 : 0);

/** What a person has to know next to the list, as whole sentences. Empty when nothing is missing on it. */
export function aboutTheList({ complete, tests_run_in }: Pick<Found, 'complete' | 'tests_run_in'>): string[] {
  if (tests_run_in.length > 0) {
    const [many, names] = [tests_run_in.length > 1, inWords(tests_run_in)];
    return [
      `${names} can use secrets of your project and ${many ? 'run' : 'runs'} its tests, so all code of this change runs there.`,
    ];
  }
  return complete
    ? []
    : [
        'Other files of this change may run there too: a workflow with secrets starts something that this program cannot follow.',
      ];
}

const inWords = (workflows: readonly string[]): string => {
  const names = workflows.map((file) => file.slice(file.lastIndexOf('/') + 1));
  const more = names.length - 3;
  return more > 0 ? `${names.slice(0, 3).join(', ')} and ${more} more` : names.join(' and ');
};
