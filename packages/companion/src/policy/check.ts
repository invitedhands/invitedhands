import path from 'node:path';
import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import {
  accountsNeeded,
  checkPath,
  matchesAny,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  PolicySchema,
  PRODUCT,
  parsePolicy,
} from '@invitedhands/protocol';
import { isMap, isNode, LineCounter, parseDocument, type YAMLMap } from 'yaml';
import type { z } from 'zod';
import type { Folder } from '../discovery/folder.ts';
import { withProtectedScripts } from '../draft/behind.ts';
import { type CommandStage, commandProblem, ProjectCommands } from '../draft/commands.ts';
import { ProjectFiles } from '../draft/files.ts';
import { ANYWHERE } from '../draft/parts.ts';
import { npmTestProblem, survey } from '../draft/survey.ts';
import type { Entry } from '../draft/types.ts';
import { START, Walk } from '../draft/walk.ts';
import { safe } from '../terminal.ts';
import { localLicence } from './licence.ts';
import { riskyWorkflows } from './workflows.ts';

export interface PolicyProblem {
  line: number | null;
  /** The setting, such as `tasks.types`. */
  where: string;
  what: string;
  fix: string;
}

type PolicyCheck = { ok: true; policy: Policy; digest: string } | { ok: false; problems: PolicyProblem[] };

type Issue = z.core.$ZodIssue;

/** `parsePolicy` decides. This only explains its decision with line numbers and a way out. */
export async function checkPolicyText(text: string): Promise<PolicyCheck> {
  const result = await parsePolicy(text);
  if (result.ok) return result;
  if (result.reason === 'too_large') {
    return {
      ok: false,
      problems: [
        { line: null, where: 'file', what: result.problems[0]!, fix: 'Remove comments or long lists.' },
      ],
    };
  }
  const lines = new LineCounter();
  const doc = parseDocument(text, {
    version: '1.2',
    schema: 'core',
    strict: true,
    uniqueKeys: true,
    customTags: [],
    merge: false,
    resolveKnownTags: false,
    prettyErrors: false,
    lineCounter: lines,
  });
  const lineAt = (offset: number | undefined): number | null =>
    offset === undefined ? null : lines.linePos(offset).line || null;
  if (result.reason === 'invalid_yaml') {
    const found = [...doc.errors, ...doc.warnings].map((error) => ({
      line: lineAt(error.pos[0]),
      where: 'YAML',
      what: safe(error.message.split('\n')[0]!, 200),
      fix: YAML_FIXES[error.code] ?? 'Check the spaces, colons and quotes on this line and the one before.',
    }));
    const fallback = {
      line: null,
      where: 'YAML',
      what: safe(result.problems[0] ?? 'not valid', 200),
      fix: 'Remove anchors (&name) and aliases (*name). They are not allowed here.',
    };
    return { ok: false, problems: found.length > 0 ? found.slice(0, 20) : [fallback] };
  }

  const parsed = PolicySchema.safeParse(ownSettings(doc.toJS({ maxAliasCount: 0 })));
  const issues = parsed.success ? [] : parsed.error.issues.slice(0, 20);
  const problems = issues.flatMap((issue): PolicyProblem[] => {
    const path = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        line: lineOfKey(doc.contents, [...path, key], lineAt),
        where: safe([...path, key].join('.'), 200),
        what: 'this setting does not exist',
        fix: suggestKey(path, key),
      }));
    }
    return [
      {
        line: lineOfKey(doc.contents, path, lineAt),
        where: safe(path.join('.') || 'file', 200),
        ...explain(issue),
      },
    ];
  });
  return {
    ok: false,
    problems:
      problems.length > 0
        ? problems
        : result.problems.map((what) => ({
            line: null,
            where: 'file',
            what,
            fix: 'Compare it with the examples in the guide for maintainers.',
          })),
  };
}

/** Top-level keys that start with `x-` belong to other tools, so they are never a mistake. */
function ownSettings(data: unknown): unknown {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return data;
  return Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('x-')));
}

const YAML_FIXES: Record<string, string> = {
  TAB_AS_INDENT: 'Use spaces instead of tabs at the start of the line.',
  DUPLICATE_KEY: 'This setting appears twice. Keep one of them.',
  BAD_INDENT: 'Line this up with the settings that belong to the same group.',
  MISSING_CHAR: 'Something is not closed. Check quotes and brackets.',
  MULTILINE_IMPLICIT_KEY: 'A colon with a space after it is probably missing.',
  TAG_RESOLVE_FAILED: 'Remove the word that starts with "!".',
};

function lineOfKey(
  root: unknown,
  path: string[],
  lineAt: (offset: number | undefined) => number | null,
): number | null {
  let node: unknown = root;
  let line: number | null = isNode(root) ? lineAt(root.range?.[0]) : null;
  for (const part of path) {
    // Stop at the deepest part that exists: a missing setting is reported where it should have been.
    if (isMap(node)) {
      const pair = (node as YAMLMap).items.find((item) => String(item.key) === part);
      if (!pair) break;
      if (isNode(pair.key)) line = lineAt(pair.key.range?.[0]) ?? line;
      node = pair.value;
    } else if (isNode(node) && 'items' in node && Array.isArray(node.items)) {
      node = node.items[Number(part)];
      if (isNode(node)) line = lineAt(node.range?.[0]) ?? line;
    } else break;
  }
  return line;
}

function explain(issue: Issue): { what: string; fix: string } {
  const at = issue.path.join('.');
  if (at === 'version') return { what: 'the format version is missing or unknown', fix: 'Write: version: 1' };
  if (issue.code === 'invalid_value') {
    const values = issue.values.map(String);
    if (values.length === 1) {
      const keep = `This safeguard cannot be changed. Write "${values[0]}" or delete the line.`;
      return { what: `only "${values[0]}" is possible here`, fix: keep };
    }
    return { what: 'this value is not known', fix: `Use one of: ${values.join(', ')}.` };
  }
  if (issue.code === 'too_big') {
    return { what: 'this is more than allowed', fix: `The most that is possible is ${issue.maximum}.` };
  }
  if (issue.code === 'too_small') {
    return { what: 'this is too little', fix: `The least that is possible is ${issue.minimum}.` };
  }
  if (issue.code === 'invalid_type') {
    const missing = issue.input === undefined && /undefined/.test(issue.message);
    const KIND: Record<string, string> = {
      boolean: 'true or false',
      int: 'a whole number',
      number: 'a number',
      string: 'text',
      array: 'a list, for example [one, two]',
      object: 'a group of settings on indented lines',
    };
    return {
      what: missing ? 'this setting is missing' : 'this has the wrong form',
      fix: `It must be ${KIND[issue.expected] ?? issue.expected}.`,
    };
  }
  if (at === 'quality.test_profile') {
    return {
      what: 'without tests only documentation can be accepted',
      fix: 'Choose another test_profile, or write: types: [documentation]',
    };
  }
  if (at === 'invitation.condition') {
    return {
      what: 'the mode and the condition do not fit together',
      fix: 'Either write "mode: license_condition" and a condition, or remove both.',
    };
  }
  const text = safe(issue.message, 200);
  if (at.startsWith('changes.protected_paths')) {
    return {
      what: text,
      fix: 'Write a name such as migrations or *.sql, or a path such as src/legal, without a slash at the end.',
    };
  }
  return { what: text, fix: 'Correct this value or delete the line to use the default.' };
}

/** Every key the format knows, by group, read from the schema so that it cannot fall behind. */
function knownKeys(path: string[]): string[] {
  let schema: unknown = PolicySchema;
  const unwrap = (value: unknown): unknown => {
    let current = value as { def?: { innerType?: unknown }; shape?: unknown };
    while (current?.def?.innerType) current = current.def.innerType as typeof current;
    return current;
  };
  for (const part of path) schema = (unwrap(schema) as { shape?: Record<string, unknown> })?.shape?.[part];
  return Object.keys((unwrap(schema) as { shape?: object })?.shape ?? {});
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function suggestKey(path: string[], key: string): string {
  const short = key.slice(0, 60).toLowerCase();
  const here = knownKeys(path);
  const [best] = here.map((name) => ({ name, d: distance(short, name) })).sort((a, b) => a.d - b.d);
  if (best && best.d <= Math.max(2, Math.floor(best.name.length / 4))) return `Did you mean "${best.name}"?`;
  const group = knownKeys([]).find((name) => knownKeys([name]).includes(short));
  if (group && group !== path.join('.')) return `It belongs under "${group}:".`;
  return `Delete it. Possible here: ${here.join(', ')}.`;
}

/** Everything waits for this one person, or there are fewer people than each change needs. */
const tooFewNames = ({ quality }: Policy): string[] =>
  (
    [
      // The first two reviews are one of each kind, and then they take turns.
      [
        'security_reviewers',
        'do the security review',
        Math.max(1, Math.floor(quality.independent_reviews / 2)),
      ],
      ['trusted_reviewers', 'make the final check', 1],
    ] as const
  ).flatMap(([setting, does, needed]) => {
    const names = quality[setting] ?? [];
    const people = new Set(names.map((login) => login.toLowerCase())).size;
    if (people > 0 && people < needed)
      return [
        `With ${quality.independent_reviews} reviews, every change needs a security review by ${needed} different people. You named ${people}, so no change can be finished. Name more under ${setting}, or ask for fewer reviews.`,
      ];
    return people === 1
      ? [
          `Only ${names[0]} can ${does} that every change needs. Work waits while that person is away. Nobody checks their own work, so changes that they write themselves need a second person under ${setting}.`,
        ]
      : [];
  });

/** Things that are allowed but probably not what the maintainer wants, as far as local files show. */
export function policyWarnings(policy: Policy, folder: Folder): string[] {
  const warnings: string[] = [];
  const exists = (file: string): boolean => folder.read(file, 32 * 1024 * 1024).ok;
  const { condition } = policy.invitation;
  if (condition) {
    if (!exists(condition.terms))
      warnings.push(`${condition.terms} is named as the licence, but it is not here.`);
    const licence = localLicence(folder, condition.terms);
    if (licence) {
      warnings.push(
        `${licence.file} looks like the unchanged ${licence.name}, which already allows use without contributing. People will see your condition as a request until the licence itself says otherwise.`,
      );
    }
  }
  for (const file of policy.guidelines)
    if (!exists(file)) warnings.push(`The guideline ${file} is not here.`);
  const { threat_model, examples = [] } = policy.about ?? {};
  if (threat_model && !exists(threat_model)) warnings.push(`The threat model ${threat_model} is not here.`);
  for (const file of examples)
    if (!exists(file)) warnings.push(`${file}, which shows how you like it, is not here.`);
  warnings.push(...writtenPolicyWarnings(policy, folder));
  const { test_profile: profile } = policy.quality;
  if (!policy.quality.require_independent_test_run) {
    const { on_pull_request, workflow_files } = survey(folder);
    if (!on_pull_request && policy.tasks.types.some((type) => type !== 'documentation'))
      warnings.push(
        'Your policy leaves the tests to your own project, and I found no tests in .github/workflows that run on pull requests. If nothing else runs them, such as a ready-made step or another service, nobody runs any tests.',
      );
    const open = workflow_files.map(({ path }) => path).filter((file) => checkPath(policy, file).allowed);
    if (open.length > 0) warnings.push(couldChange('workflows', open));
  }
  warnings.push(...tooFewNames(policy));
  if (policy.volunteers) {
    const { security_reviewers: security = [], trusted_reviewers: trusted = [] } = policy.quality;
    const all = [...policy.volunteers.only, ...security, ...trusted];
    const named = new Set(all.map((login) => login.toLowerCase())).size;
    const { volunteers, trusted: last } = accountsNeeded(policy);
    if (policy.tasks.types.length > 0 && named < volunteers + last)
      warnings.push(
        `One change needs ${volunteers + last} different people. Your list has ${named}, so nothing would ever be finished. Name more under volunteers, or delete that setting to let everybody help.`,
      );
  }
  const no_npm = profile === 'npm-test' ? npmTestProblem(new ProjectFiles(folder)) : null;
  if (no_npm !== null)
    warnings.push(`The profile npm-test does not work here, so nobody could run your tests: ${no_npm}.`);
  if (profile === 'node-test' && !exists('package.json'))
    warnings.push('The profile node-test is chosen, but there is no package.json here.');
  warnings.push(
    ...commandWarnings(policy, folder),
    ...scriptWarnings(policy, folder),
    ...riskyWorkflows(folder),
  );
  if (policy.changes.allowed_paths.join() !== '**') {
    const { files } = new ProjectFiles(folder).walk();
    for (const glob of policy.changes.allowed_paths)
      if (!files.some((file) => matchesAny([glob], file) !== null))
        warnings.push(`Only files like ${glob} may change, and there is none here.`);
  }
  if (!policy.enabled)
    warnings.push(`"enabled" is false, so ${POLICY_PATH} has no effect until you change it.`);
  return warnings;
}

/** Whoever said no to the question about such a file, or never saw it, would wait for help that cannot come. */
function writtenPolicyWarnings({ submission, guidelines }: Policy, folder: Folder): string[] {
  if (submission.mode === 'preview') return [];
  const named = new Set(guidelines.map((file) => file.toLowerCase()));
  return PROSE_FILES.filter((file) => {
    const found = folder.read(file, PLATFORM_LIMITS.policyBytes);
    return !named.has(file.toLowerCase()) && (found.ok || found.reason !== 'missing');
  }).map(
    (file) =>
      `${file} says in your own words what AI may do here, and software cannot tell a ban from a welcome. So no work starts. If it fits help in which AI does every step and nobody on our side has read the change, run "${PRODUCT.bin} policy init" and say yes to the question about it. That adds the file under guidelines. If it forbids such help, choose the preview or delete ${POLICY_PATH}.`,
  );
}

const INTERPRETERS = new Set([
  'node',
  'python',
  'python3',
  'bash',
  'sh',
  'ruby',
  'php',
  'perl',
  'deno',
  'bun',
]);

/** The scripts of the project that a command starts by their path. */
function scriptsIn(run: string, project: ProjectCommands): string[] {
  const [line] = new Walk(project).line(run, START);
  return (line?.commands ?? []).flatMap(({ words: [first = '', second = ''], folder }) => {
    const script = first.startsWith('./') ? first : INTERPRETERS.has(first) ? second : '';
    const isPath = script === first || /^(?:\.\/)?[\w-][\w./-]*\.\w+$/.test(script);
    return script && isPath && folder !== ANYWHERE ? [path.posix.join(folder, script)] : [];
  });
}

/** The questions of `policy init` add these by itself. A file that somebody typed stays as it is. */
function scriptWarnings({ quality, test_plan, changes }: Policy, folder: Folder): string[] {
  const entries = (values: string[] = []): Entry[] =>
    values.map((value) => ({ value, by: 'maintainer', reason: null, source: null }));
  const { 'changes.protected_paths': all = [] } = withProtectedScripts(
    {
      'quality.test_profile': entries([quality.test_profile]),
      'test_plan.prepare': entries(test_plan?.prepare),
      'test_plan.tests': entries(test_plan?.tests),
      'test_plan.checks': entries(test_plan?.checks),
      'changes.protected_paths': entries(changes.protected_paths),
    },
    folder,
  );
  const open = all.map(({ value }) => value).filter((file) => !changes.protected_paths.includes(file));
  return open.length === 0 ? [] : [couldChange('commands', open)];
}

const couldChange = (what: 'commands' | 'workflows', files: string[]): string =>
  `Your ${what} run ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}, and volunteers could change that. Add ${files.length === 1 ? 'it' : 'them'} under protected_paths.`;

function commandWarnings(policy: Policy, folder: Folder): string[] {
  const project = new ProjectCommands(new ProjectFiles(folder));
  const { prepare = [], tests = [], checks = [] } = policy.test_plan ?? {};
  const all: [CommandStage, string][] = [
    ...prepare.map((run): [CommandStage, string] => ['prepare', run]),
    ...tests.map((run): [CommandStage, string] => ['tests', run]),
    ...(policy.quality.test_profile === 'npm-test' ? [['tests', 'npm test'] as [CommandStage, string]] : []),
    ...checks.map((run): [CommandStage, string] => ['checks', run]),
  ];
  return all.flatMap(([stage, run]) => {
    const problem = commandProblem(run, stage, project);
    if (problem) return [`There is a problem with the command "${run}": ${problem}.`];
    // Fetching may create the script that a later command starts.
    return scriptsIn(run, project)
      .filter((script) => prepare.length === 0 && folder.read(script, 16 * 1024 * 1024).ok === false)
      .map((script) => `The command "${run}" starts ${script}, which is not here.`);
  });
}
