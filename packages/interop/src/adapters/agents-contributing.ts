import { PLATFORM_LIMITS, POLICY_PATH, PRODUCT, type TaskType } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Condition, Interpretation, Limits, Route, SourceAdapter } from '../contract.ts';
import {
  checkShape,
  type Parsed,
  parseYaml,
  pathToGlobs,
  plain,
  protectedGlob,
  textProblem,
  withoutMark,
} from '../text.ts';

/**
 * AGENTS-CONTRIBUTING.md, a repository's invitation to AI agents (github.com/matipojo/agents-contributing). Its limits hold
 * for us as well. It does not give us permission, because it asks for a way of working that is not ours: a draft pull
 * request before the work starts, a line that marks it, and a count over all tools.
 */

const FILE = 'AGENTS-CONTRIBUTING.md';
const RUNNER_TOPIC = 'agents-contributing-runner';
const INVITES = `${FILE} invites agents that work in the way of that format, and this program works in another one. See how to help there: ${PRODUCT.bin} discover --elsewhere`;

/**
 * Which of our task types each help type covers. `help_pr` is "a fix or feature": the owner labels one exact issue
 * for it, so the issue's own type label says what kind of fix it is.
 */
const HELP = new Map<string, TaskType[]>([
  ['help_pr', ['bugfix', 'improvement', 'tests', 'documentation']],
  ['help_tests', ['tests']],
  ['help_docs', ['documentation']],
]);

/**
 * `help_review` never switches on our checks. It asks for the output `review`, posted on the pull request, and a client may
 * "produce only the configured output type". Our check posts nothing: its result is a report. So the owner asked for
 * something else, and only our own policy file can ask for this.
 */
const CHECKS_NEED_OUR_FILE = `Independent checks of pull requests need a checks section in ${POLICY_PATH}.`;

const count = z.int().min(0);
const LimitsSchema = z.looseObject({
  max_open_agent_contributions: count,
  max_per_contributor_per_week: count,
  cooldown_hours: count,
});
const HelpSchema = z.looseObject({
  enabled: z.boolean().default(false),
  scope: z
    .string()
    .max(200)
    .regex(/^(?:label|path):\S+$/)
    .optional(),
  output: z.enum(['comment', 'pr', 'review', 'failing-test-pr', 'issue']).optional(),
  require: z.array(z.string().max(4000)).max(100).default([]),
  forbidden_paths: z.array(z.string().max(240)).max(100).default([]),
  max_diff_lines: z.int().positive().optional(),
  limits: LimitsSchema.partial().optional(),
});
/** `limits`: its own ones, or those at the top of the file. */
type Help = z.output<typeof HelpSchema> & { limits: z.output<typeof LimitsSchema> };
const FileSchema = z.looseObject({
  version: z.literal(1),
  help: z.undefined({ error: 'use help_<type> fields' }).optional(),
  limits: LimitsSchema,
  forbidden_paths: z.array(z.string().max(240)).max(100).default([]),
  providers: z
    .strictObject({
      allow: z.array(z.string().max(60)).max(30).optional(),
      deny: z.array(z.string().max(60)).max(30).optional(),
    })
    .optional(),
});

/** What stands between the two lines at the top. The text below them is for people. */
function settingsOf(text: string): Parsed<unknown> {
  const problem = textProblem(text);
  if (problem) return { ok: false, problem };
  const lines = withoutMark(text).split(/\r?\n/);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (lines[0]?.trimEnd() !== '---' || end < 0)
    return { ok: false, problem: "must start with settings between two '---' lines" };
  return parseYaml(lines.slice(1, end).join('\n'));
}

function routeOf(help: Help, types: TaskType[]): Route | null {
  const scope = help.scope ?? '';
  if (scope.startsWith('label:')) return { types, label: scope.slice(6), within: null };
  const within = pathToGlobs(scope.slice(5));
  return within && { types, label: null, within };
}

function switchedOff(file: Record<string, unknown>, type: TaskType): boolean {
  const own = [...HELP].find(([, types]) => types.length === 1 && types[0] === type)?.[0];
  const help = own === undefined ? undefined : file[own];
  return typeof help === 'object' && help !== null && (help as { enabled?: unknown }).enabled !== true;
}

/** An ordinary name is shown exactly as in the file. `plain` would take the underscore out of `help_docs`. */
const named = (key: string): string => (/^help_[a-z0-9_]{1,40}$/.test(key) ? key : plain(key, 40));

type Said = z.output<typeof FileSchema>;

/** The kinds of help that end in a pull request, or what is wrong with the file. */
function openKinds(file: Said): Parsed<{ helps: Help[]; routes: Route[]; wantsReviews: boolean }> {
  const helps: Help[] = [];
  const routes: Route[] = [];
  let wantsReviews = false;
  for (const [key, value] of Object.entries(file)) {
    if (!key.startsWith('help_')) continue;
    const shape = checkShape(HelpSchema, value);
    if (!shape.ok) return { ok: false, problem: `${named(key)} ${shape.problem}` };
    const help = { ...shape.value, limits: { ...file.limits, ...shape.value.limits } };
    if (!help.enabled) continue;
    if (!help.scope || !help.output)
      return { ok: false, problem: `${named(key)} is enabled without a scope and an output` };
    wantsReviews ||= help.output === 'review';
    // An owner who wrote `help_docs: enabled: false` said no to documentation, whatever `help_pr` could cover.
    const types = HELP.get(key)?.filter((type) => HELP.get(key)?.length === 1 || !switchedOff(file, type));
    const { max_open_agent_contributions: open, max_per_contributor_per_week: each } = help.limits;
    if (!types || help.output !== 'pr' || open === 0 || each === 0) continue;
    const route = routeOf(help, types);
    if (!route) return { ok: false, problem: `${key} has a path scope that cannot be applied safely` };
    routes.push(route);
    helps.push(help);
  }
  return { ok: true, value: { helps, routes, wantsReviews } };
}

/** What nobody may touch, or the first entry that cannot be applied. */
function forbiddenPaths(file: Said, helps: readonly Help[]): Parsed<string[]> {
  const globs: string[] = [];
  for (const entry of [...file.forbidden_paths, ...helps.flatMap((help) => help.forbidden_paths)]) {
    const glob = protectedGlob(entry);
    if (glob === null)
      return {
        ok: false,
        problem: `forbids the path "${plain(entry, 80)}", which cannot be applied safely`,
      };
    globs.push(glob);
  }
  return { ok: true, value: globs };
}

function conditionsOf({ providers }: Said, helps: readonly Help[], routes: Route[]): Condition[] {
  const limits = helps.map((help) => help.limits);
  const conditions: Condition[] = [
    { kind: 'issue_scope', routes },
    {
      kind: 'pace',
      max_per_week: Math.min(...limits.map(({ max_per_contributor_per_week: most }) => most)),
      cooldown_hours: Math.max(...limits.map(({ cooldown_hours: hours }) => hours)),
    },
  ];
  if (providers) {
    const lower = (names: string[] | undefined) => names?.map((name) => name.toLowerCase());
    conditions.push({
      kind: 'provider',
      allow: lower(providers.allow) ?? null,
      deny: lower(providers.deny) ?? [],
    });
  }
  for (const need of new Set(helps.flatMap((help) => help.require))) {
    if (need === 'tests' || need === 'disclosure') continue;
    const what = need === 'changelog' ? 'a changelog entry' : `"${plain(need, 200)}"`;
    conditions.push({
      kind: 'sponsor_confirms',
      types: typesOf(routes),
      statement: `This contribution includes ${what}, as ${FILE} requires.`,
    });
  }
  return conditions;
}

const typesOf = (routes: readonly Route[]): TaskType[] => [...new Set(routes.flatMap(({ types }) => types))];

function limitsOf(helps: readonly Help[], routes: readonly Route[], forbidden: string[]): Limits {
  const sizes = helps.flatMap((help) => help.max_diff_lines ?? []);
  return {
    types: typesOf(routes),
    max_active: Math.min(...helps.map(({ limits }) => limits.max_open_agent_contributions)),
    protected_paths: forbidden,
    ...(sizes.length > 0 ? { max_diff_lines: Math.min(PLATFORM_LIMITS.maxDiffLines, ...sizes) } : {}),
  };
}

function interpretInvitation(text: string): Interpretation {
  const forbid = (what: string): Interpretation => ({ kind: 'forbids', reason: `${FILE} ${what}` });
  const refuse = (problem: string): Interpretation =>
    forbid(`${problem}. Correct the file, or delete it if you no longer use it.`);
  const settings = settingsOf(text);
  const parsed = settings.ok ? checkShape(FileSchema, settings.value) : settings;
  if (!parsed.ok) return refuse(parsed.problem);
  const file = parsed.value;
  const kinds = openKinds(file);
  if (!kinds.ok) return refuse(kinds.problem);
  const { helps, routes, wantsReviews } = kinds.value;
  if (routes.length === 0)
    return forbid(
      wantsReviews
        ? `asks agents for reviews but not for pull requests, so no agent may open one here. ${CHECKS_NEED_OUR_FILE}`
        : 'enables no help type with pull requests as output, and every help type is off until enabled. Enable help_docs, help_tests or help_pr with output: pr.',
    );
  const forbidden = forbiddenPaths(file, helps);
  if (!forbidden.ok) return refuse(forbidden.problem);
  return {
    kind: 'restricts',
    limits: limitsOf(helps, routes, forbidden.value),
    conditions: conditionsOf(file, helps, routes),
    invites: INVITES,
  };
}

export const agentsContributing: SourceAdapter = {
  id: 'agents-contributing',
  repo_files: [FILE],
  interpretRepository(files, repo) {
    if (repo.topics?.includes(RUNNER_TOPIC)) {
      return {
        kind: 'forbids',
        reason: `The topic ${RUNNER_TOPIC} marks this as a runner's own repository, which never receives contributions.`,
      };
    }
    const text = files[FILE] ?? null;
    return text === null ? { kind: 'absent' } : interpretInvitation(text);
  },
};
