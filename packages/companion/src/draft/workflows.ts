import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Scalar, visit, type YAMLMap } from 'yaml';
import { EXPRESSION, moved } from './parts.ts';
import type { ProjectCommands } from './project.ts';

/** Reads workflows of GitHub, GitLab and CircleCI. Whoever wants to know what they run goes through their parts here. */

export const CI_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$|^\.gitlab-ci\.ya?ml$|^\.circleci\/config\.ya?ml$/;
/** What stands there is run. */
export const RUN_KEYS: ReadonlySet<string> = new Set(['run', 'script', 'before_script', 'command']);

interface Yaml {
  root: unknown;
  lineOf(node: Scalar): number;
  /** `*name` repeats another part of the file. Nobody looks there a second time. */
  repeats: boolean;
  /** As plain values, with every repeated part filled in. */
  values(): unknown;
}

/** Null when it cannot be understood. */
export function readYaml(text: string): Yaml | null {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, logLevel: 'silent' });
  if (doc.errors.length > 0) return null;
  let repeats = false;
  visit(doc, {
    Alias: () => {
      repeats = true;
    },
  });
  return {
    root: doc.contents,
    lineOf: ({ range }) => lineCounter.linePos(range?.[0] ?? 0).line,
    repeats,
    values: () => {
      try {
        return doc.toJS();
      } catch {
        // Such as names that stand for each other until the memory is full.
        return null;
      }
    },
  };
}

export interface CiFile extends Yaml {
  path: string;
  lines: readonly string[];
}

/** Null when it cannot be read, 'broken' when it is no YAML. */
export const openCi = (project: ProjectCommands, path: string): CiFile | 'broken' | null =>
  project.once(`ci ${path}`, () => {
    const lines = project.files.lines(path);
    if (!lines) return null;
    const yaml = readYaml(lines.join('\n'));
    return yaml ? { ...yaml, path, lines } : 'broken';
  });

export const under = (node: unknown, name: string): unknown =>
  isMap(node) ? node.items.find(({ key }) => isScalar(key) && key.value === name)?.value : undefined;

export const textOf = (node: unknown): string | null =>
  isScalar(node) && typeof node.value === 'string' ? withoutExpressions(node.value) : null;

/** `${{ github.action_path }}/check.sh` is looked up like `$FOLDER/check.sh`: only the end of the name is known. */
const withoutExpressions = (text: string): string =>
  text
    .replace(/\$\{\{\s{0,9}github\.workspace\s{0,9}\}\}/g, () => '$GITHUB_WORKSPACE')
    .replace(/\$\{\{[^{}]{0,500}\}\}/g, () => EXPRESSION);

/** One part of a workflow, with what the parts around it say about it. */
export interface Part {
  node: YAMLMap;
  /** Where its commands run. `ANYWHERE` when only the workflow knows. */
  folder: string;
  /** The minutes after which it is stopped. */
  limit: Scalar<number> | null;
  /** The workflow goes on when it fails. */
  optional: boolean;
  /** Something around it says `if`, so it may never run on a pull request. */
  sometimes: boolean;
  /** What is inside of it was not looked at. */
  too_deep: boolean;
}
type Around = Omit<Part, 'node' | 'too_deep'>;
const ALONE: Around = { folder: '', limit: null, optional: false, sometimes: false };
const MAX_DEPTH = 20;

/** All parts from the outside in, in the order of the file. */
export function* partsOf(node: unknown, outer: Around = ALONE, depth = 0): Generator<Part> {
  if (isSeq(node)) for (const item of node.items) yield* partsOf(item, outer, depth + 1);
  if (!isMap(node)) return;
  const limit = under(node, 'timeout-minutes');
  const around: Around = {
    folder: folderOf(node, outer.folder),
    limit: isMinutes(limit) ? limit : outer.limit,
    optional:
      outer.optional || ['continue-on-error', 'allow_failure'].some((name) => isTrue(under(node, name))),
    sometimes: outer.sometimes || under(node, 'if') !== undefined,
  };
  const too_deep = depth >= MAX_DEPTH;
  yield { node, ...around, too_deep };
  if (!too_deep) for (const { value } of node.items) yield* partsOf(value, around, depth + 1);
}

function folderOf(node: YAMLMap, outer: string): string {
  const usual = under(under(node, 'defaults'), 'run');
  // The folder that a job of CircleCI names is the one into which it puts the project.
  if (under(node, 'working_directory') && under(node, 'steps')) return '';
  const named = [
    under(usual, 'working-directory'),
    under(node, 'working-directory'),
    under(node, 'working_directory'),
  ].map(textOf);
  return named.reduce<string>((now, to) => (to === null ? now : moved('', to)), outer);
}

/** An expression most often lets only one new version fail, and the others have to pass. */
const isTrue = (node: unknown): boolean => isScalar(node) && node.value === true;

const isMinutes = (node: unknown): node is Scalar<number> =>
  isScalar(node) && Number.isInteger(node.value) && Number(node.value) > 0 && Number(node.value) <= 10_000;
