import path from 'node:path';
import { commandRunning } from '@invitedhands/protocol';
import { isMap, isScalar, isSeq } from 'yaml';
import { alwaysProtected, NOTHING_EXTRA } from './already.ts';
import { filesRunIn } from './behind.ts';
import { ANYWHERE } from './parts.ts';
import type { ProjectCommands } from './project.ts';
import type { FileBehind } from './types.ts';
import type { RanLine } from './walk.ts';
import { openCi, type Part, partsOf, RUN_KEYS, textOf, under } from './workflows.ts';

/**
 * Finds the files of a project that its own workflows run. Whoever may change one of them decides what the workflows
 * report, also when nobody else runs any tests.
 */

const MAX_LINES = 500;
const MAX_CHARS = 500;
/** What an action that is a program starts. */
const PROGRAM_KEYS = ['pre', 'main', 'post', 'image', 'pre-entrypoint', 'entrypoint', 'post-entrypoint'];

const USUAL_SHELL = /^(?:bash|sh|pwsh|powershell|cmd)$/;
/** With these, a program that is harmless by itself starts something else first. */
export const STARTS_MORE =
  /\b(?:PATH|BASH_ENV|SHELLOPTS|NODE_OPTIONS|NODE_PATH|PYTHON\w+|RUBYOPT|PERL5\w+|LD_\w+|DYLD_\w+|GIT_(?!TAG|REF|SHA|BRANCH|COMMIT\b|AUTHOR_|COMMITTER_)\w+|GITHUB_PATH|npm_config_\w+|NPM_CONFIG_(?!PROVENANCE|REGISTRY|TOKEN|ACCESS)\w+|EDITOR|VISUAL|PAGER)\b/;

/** Inputs with such a name are most often a command. */
const LIKE_A_COMMAND = /(?:^|[-_])(?:cmd|commands?|run|scripts?|publish|build|exec|goals|task)$/i;
/** Nothing but a value that is known only when the workflow runs. */
const UNKNOWN = /^\s*\$\{\{[^{}]*\}\}\s*$/;
/**
 * GitHub puts the value into the command before a shell reads it. Everything else, such as what an earlier step has
 * read out of a file, can hold a command of its own.
 */
const FIXED =
  /^\$\{\{\s*(?:secrets\.\w+|runner\.\w+|github\.(?:token|sha|ref|ref_name|ref_type|repository|repository_owner|run_id|run_number|run_attempt|actor|workspace|server_url|api_url))\s*\}\}$/;
/** One word is a command only when it names a program. Most inputs name a setting or a folder. */
const COMMAND = /^[^-#\s].*\s\S|\.(?:sh|bash|ps1|py|rb|php|[cm]?[jt]s)$/i;
/** They publish without being told a command, and the package manager then starts scripts of the project. */
const PUBLISHING_ACTION = /^[\w.-]+\/[^@]*(?:semantic-release|npm-publish|release-it)/i;

export function workflowFiles(workflows: readonly string[], project: ProjectCommands): FileBehind[] {
  return whatRuns(workflows, project).files;
}

export interface ReadWorkflows {
  files: FileBehind[];
  /** False when a step gets its command from somewhere that nobody can read here. */
  sure: boolean;
  /** Every line that the steps run, and the lines behind those. */
  lines: readonly RanLine[];
  /** The actions of others, each with the names of its inputs. */
  actions: readonly { uses: string; inputs: readonly string[] }[];
  /** What the project's own actions start, also where nobody else may change it. */
  programs: readonly string[];
}

export function whatRuns(workflows: readonly string[], project: ProjectCommands): ReadWorkflows {
  const reader = new Reader(project);
  for (const file of workflows) reader.read(file);
  const { sure, lines, actions, programs } = reader;
  return { files: reader.result(), sure, lines, actions, programs };
}

class Reader {
  sure = true;
  readonly lines: RanLine[] = [];
  readonly actions: { uses: string; inputs: string[] }[] = [];
  readonly programs: string[] = [];
  readonly #project: ProjectCommands;
  readonly #found = new Map<string, FileBehind>();
  readonly #actions = new Set<string>();
  /** The lines that start in the top folder. The protocol says which other files they take. */
  readonly #lines: string[] = [];

  constructor(project: ProjectCommands) {
    this.#project = project;
  }

  read(path: string): void {
    const file = openCi(this.#project, path);
    if (file === null || file === 'broken') {
      this.sure = false;
      return;
    }
    if (file.repeats) this.sure = false;
    for (const part of partsOf(file.root)) this.#look(part, path);
  }

  result(): FileBehind[] {
    const { tree, files } = this.#project;
    const named = { ...NOTHING_EXTRA, test_plan: { tests: this.#lines } };
    for (const file of tree.files) {
      if (files.late()) break;
      if (commandRunning(named, file) !== null) this.#add({ path: file, source: null });
    }
    return [...this.#found.values()];
  }

  #add(file: FileBehind): void {
    if (!this.#found.has(file.path) && !alwaysProtected(file.path)) this.#found.set(file.path, file);
  }

  #look({ node, folder, too_deep }: Part, file: string): void {
    if (too_deep) this.sure = false;
    for (const { key, value } of node.items) {
      const name = String(key);
      if (RUN_KEYS.has(name)) this.#notice(value);
      if (name === 'shell' && !USUAL_SHELL.test(textOf(value) ?? '')) this.sure = false;
      if (name === 'env' && isMap(value) && value.items.some(({ key: one }) => STARTS_MORE.test(String(one))))
        this.sure = false;
      const texts = (isSeq(value) ? value.items : [value]).map(textOf).filter((text) => text !== null);
      if (RUN_KEYS.has(name) && texts.length > 0) this.#step(texts.join('\n'), file, folder);
      else if (name === 'uses') {
        const inputs = under(node, 'with');
        // Another project would then stand where the files of this one are looked for.
        if (/^actions\/checkout@/i.test(texts[0] ?? ''))
          for (const input of ['repository', 'ref']) this.#notice(under(inputs, input));
        const names = isMap(inputs) ? inputs.items.map(({ key: one }) => String(one)) : [];
        this.#action(texts[0] ?? '', file, folder, names);
      } else if (name === 'with' && under(node, 'uses')) this.#inputs(value, file, folder);
    }
  }

  /** Many actions run a command that they are given, such as `publish: npm run release`. Nobody knows all the names. */
  #inputs(node: unknown, file: string, folder: string): void {
    if (!isMap(node)) return;
    for (const { key, value } of node.items) {
      // Such a part is told by itself.
      if (RUN_KEYS.has(String(key))) continue;
      if (LIKE_A_COMMAND.test(String(key))) this.#notice(value);
      const lines = (textOf(value) ?? '').split(/\r?\n/).filter((line) => COMMAND.test(line.trim()));
      if (lines.length > 0) this.#step(lines.join('\n'), file, folder, LIKE_A_COMMAND.test(String(key)));
    }
  }

  #notice(node: unknown): void {
    if (isSeq(node)) for (const item of node.items) this.#notice(item);
    if (!isScalar(node) || typeof node.value !== 'string') return;
    const filled = node.value.match(/\$\{\{[^{}]*\}\}/g) ?? [];
    if (UNKNOWN.test(node.value) || filled.some((text) => !FIXED.test(text))) this.sure = false;
  }

  /** `counts`: it is a command for sure, and not a text that only looks like one. */
  #step(text: string, from: string, folder: string, counts = true): void {
    const lines = text.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/);
    if (folder === '' || folder === ANYWHERE)
      for (const line of lines)
        if (line.length <= MAX_CHARS && this.#lines.length < MAX_LINES) this.#lines.push(line);
    const tell = (line: RanLine): void => {
      if (counts) this.lines.push(line);
    };
    for (const file of filesRunIn({ lines, from, folder }, this.#project, tell)) this.#add(file);
  }

  /** An action of the project itself. Those of others are not in reach of a volunteer, but what they start is. */
  #action(uses: string, from: string, outer: string, inputs: string[]): void {
    if (PUBLISHING_ACTION.test(uses)) this.#step('semantic-release', from, outer);
    if (!uses.startsWith('./')) this.actions.push({ uses, inputs });
    if (!uses.startsWith('./') || this.#actions.has(uses)) return;
    this.#actions.add(uses);
    const { files } = this.#project;
    const folder = path.posix.join(uses);
    // Another workflow of the same project, with the secrets of this one.
    if (/\.ya?ml$/.test(folder)) {
      this.read(folder);
      return;
    }
    if (!['action.yml', 'action.yaml'].some((name) => files.has(path.posix.join(folder, name))))
      this.sure = false;
    for (const file of ['action.yml', 'action.yaml'].map((name) => path.posix.join(folder, name))) {
      const action = openCi(this.#project, file);
      if (action === null) continue;
      const runs = action === 'broken' ? null : under(action.root, 'runs');
      for (const program of PROGRAM_KEYS.map((key) => textOf(under(runs, key)))) {
        const started = program === null ? null : path.posix.join(folder, program);
        if (started !== null) this.programs.push(started);
        if (started !== null && files.has(started)) this.#add({ path: started, source: null });
      }
      // Its steps start in the top folder, wherever the action lies.
      this.read(file);
    }
  }
}
