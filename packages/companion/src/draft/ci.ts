import { hidesText } from '@invitedhands/protocol';
import { isMap, isScalar, isSeq, type Scalar } from 'yaml';
import { installs, simpleCommands } from './commands.ts';
import { sourceAt, type Tree } from './files.ts';
import { moved } from './parts.ts';
import type { ProjectCommands } from './project.ts';
import type { FoundCommand, Source, Survey } from './types.ts';
import { inFolder } from './words.ts';
import { CI_FILE, type CiFile, openCi, type Part, partsOf, RUN_KEYS, under } from './workflows.ts';

/** What CI runs: each command as it would be written in the top folder, with the line where it stands. */

/** Before those that say the same are put together. */
export const MOST_LINES = 2000;

/** Lines of one block, with `\` at the end of a line joined to the next one. */
function* blockCommands(
  lines: readonly string[],
  first: number,
  last: number,
): Generator<{ run: string; line: number }> {
  let run = '';
  let start = first;
  for (let line = first; line <= last; line++) {
    const text = lines[line - 1]?.trim() ?? '';
    if (run === '') start = line;
    if (text.endsWith('\\')) {
      run += `${text.slice(0, -1).trim()} `;
      continue;
    }
    run = (run + text).trim();
    if (run !== '' && !run.startsWith('#')) yield { run, line: start };
    run = '';
  }
}

/** `optional`: CI goes on when it fails. `sometimes`: only when something else is true as well. */
export type Run = Pick<FoundCommand, 'run' | 'source' | 'from' | 'limit'> &
  Pick<Part, 'optional' | 'sometimes'>;
export interface Workflows {
  runs: Run[];
  uses: Survey['actions'];
  versions: Survey['versions'];
  /** For each GitHub workflow that runs a command on pull requests, the line that starts it. */
  starts: Source[];
  /** Those of them that start only when certain files were changed. */
  for_some_files: ReadonlySet<string>;
}

const VERSION_KEYS: Record<string, string> = {
  'node-version': 'Node.js',
  'python-version': 'Python',
  'go-version': 'Go',
  'ruby-version': 'Ruby',
  'php-version': 'PHP',
  'java-version': 'Java',
  'dotnet-version': '.NET',
};
/** Lines that only make sense together with their neighbours. */
const NEEDS_CONTEXT =
  /^(?:cd|export|set|source|\.|if|for|while|case|fi|done|then|else|\[|\w+=)(?:\s|$|[^\s=]*$)/;

/** The number of a version, without words such as `lts`. */
export const VERSION = /^\d{1,4}(?:\.\d{1,4}){0,2}$/;

export const ciFiles = ({ files }: Tree): string[] => files.filter((path) => CI_FILE.test(path));

export function readWorkflows(project: ProjectCommands): Workflows {
  const some = new Set<string>();
  const out: Workflows = { runs: [], uses: [], versions: [], starts: [], for_some_files: some };
  for (const path of ciFiles(project.tree)) {
    const file = openCi(project, path);
    if (file === 'broken') project.files.notes.push(`${path} could not be understood.`);
    if (file === null || file === 'broken') continue;
    for (const part of partsOf(file.root)) readPart(part, file, out);
    const runs = path.startsWith('.github/') && runsSomething(file.root);
    const trigger = runs ? startOnChange(file.root) : null;
    const source = trigger && sourceAt(path, file.lines, file.lineOf(trigger));
    if (source) out.starts.push(source);
    if (under(under(under(file.root, 'on'), 'pull_request'), 'paths')) some.add(path);
  }
  return out;
}

/** The word that starts this workflow on a pull request. `pull_request_target` runs without the code of the change. */
function startOnChange(workflow: unknown): Scalar | null {
  const on = under(workflow, 'on');
  const words = isMap(on) ? on.items.map(({ key }) => key) : isSeq(on) ? on.items : [on];
  const word = words.filter(isScalar).find(({ value }) => value === 'pull_request');
  const types = under(under(on, 'pull_request'), 'types');
  // Such as a workflow that only cleans up after a pull request was closed.
  const named = isSeq(types) ? types.items : types === undefined ? [] : [types];
  const later =
    named.length > 0 && !named.some((type) => isScalar(type) && ON_CHANGE.has(String(type.value)));
  return word && !later ? word : null;
}
const ON_CHANGE = new Set(['opened', 'synchronize']);

function runsSomething(workflow: unknown): boolean {
  const jobs = under(workflow, 'jobs');
  return (
    isMap(jobs) &&
    jobs.items.some(({ value: job }) => {
      const steps = under(job, 'steps');
      return isSeq(steps) && steps.items.some((step) => isCommand(under(step, 'run')));
    })
  );
}
const isCommand = (node: unknown): boolean =>
  isScalar(node) && typeof node.value === 'string' && node.value.trim() !== '';

function readPart({ node, folder, limit, optional, sometimes }: Part, file: CiFile, out: Workflows): void {
  const sourceOf = (line: number): Source | null => sourceAt(file.path, file.lines, line);
  const time = limit && sourceOf(file.lineOf(limit));
  const around = {
    limit: limit && time ? { minutes: limit.value, source: time } : null,
    optional,
    sometimes,
  };
  for (const { key, value } of node.items) {
    const name = String(key);
    const scalars = isScalar(value) ? [value] : isSeq(value) ? value.items.filter(isScalar) : [];
    if (RUN_KEYS.has(name) && out.runs.length < MOST_LINES) {
      // One shell reads all of them, so a `cd` counts for those after it.
      const lines = scalars.flatMap((scalar) => linesOf(scalar, file));
      for (const { run, line } of commandsIn(lines, folder)) {
        const source = sourceOf(line);
        if (source && run.length <= 500 && !hidesText(run))
          out.runs.push({ run, source, from: 'ci', ...around });
      }
    } else if (name === 'uses' && isScalar(value) && typeof value.value === 'string') {
      const source = sourceOf(file.lineOf(value));
      const uses = value.value.split('@')[0]!.slice(0, 120);
      if (source && /^[\w./-]+$/.test(uses)) out.uses.push({ uses, source });
    } else if (Object.hasOwn(VERSION_KEYS, name)) {
      for (const scalar of scalars) {
        const version = scalar.source ?? String(scalar.value);
        const source = sourceOf(file.lineOf(scalar));
        if (source && VERSION.test(version))
          out.versions.push({ language: VERSION_KEYS[name]!, version, source });
      }
    }
  }
}

interface Line {
  run: string;
  line: number;
}

/** What a shell gets, line by line, and where each line starts. */
function linesOf(scalar: Scalar, { lines, lineOf }: CiFile): Line[] {
  if (typeof scalar.value !== 'string') return [];
  const first = lineOf(scalar);
  if (scalar.type === 'BLOCK_LITERAL') {
    const last = first + scalar.value.trimEnd().split('\n').length;
    return [...blockCommands(lines, first + 1, last)];
  }
  // With `>`, YAML makes one line out of several. Each of them begins with the words of its first one.
  let at = first;
  return scalar.value.split('\n').flatMap((text) => {
    const run = text.trim();
    if (run === '') return [];
    if (scalar.type === 'BLOCK_FOLDED')
      do at++;
      while (at < lines.length && !startsWith(run, lines[at - 1]!));
    return [{ run, line: at }];
  });
}
const startsWith = (run: string, line: string): boolean => line.trim() !== '' && run.startsWith(line.trim());

/**
 * The commands of one step, as they would be written to run in the top folder. None when one of the lines says too
 * little by itself, or when only the workflow knows the folder.
 */
function commandsIn(lines: readonly Line[], start: string): Line[] {
  const found: Line[] = [];
  let folder = start;
  for (const { run, line } of lines) {
    const [, to, rest] = /^cd\s+([\w./-]+)(?:\s*&&\s*(.+))?$/.exec(run) ?? [];
    if (to !== undefined) folder = moved(folder, to);
    const text = to === undefined ? run : rest;
    if (text === undefined) continue;
    // A quote or a text that goes over several lines makes single lines meaningless.
    if (NEEDS_CONTEXT.test(text) || /<<|(?:^|[\s;&(])cd\s/.test(text) || simpleCommands(text) === null)
      return [];
    if (!/^[\w./-]*$/.test(folder)) return [];
    found.push(...fetchedFirst(text).map((one) => ({ run: inFolder(folder, one), line })));
  }
  return found;
}

/** `npm ci && npm test` becomes two commands, because only the first one gets a network. */
function fetchedFirst(run: string): string[] {
  const parts = run.split('&&').map((part) => part.trim());
  const at = parts.findIndex((part) => !installs(part));
  // With anything else between its parts, they belong together.
  if (at < 1 || /[;|()`]/.test(run)) return [run];
  return [parts.slice(0, at), parts.slice(at)].map((some) => some.join(' && '));
}
