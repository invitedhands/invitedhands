import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describeFunctions, WORDS } from '@invitedhands/interop/assistant';
import {
  canonicalJson,
  digestOf,
  type Recipe,
  RecipeSchema,
  sha256,
  TEST_PROFILES,
  URI,
} from '@invitedhands/protocol';
import {
  CLAUDE_FIXED_ENV,
  CLAUDE_OWN_ENV,
  claudeArguments,
  claudeFunctions,
  claudeTemp,
  FIRST_MESSAGE,
} from '../adapters/claude-start.ts';
import { KEPT_VARIABLES } from '../adapters/environment.ts';
import { isStandardAdapter } from '../adapters/index.ts';
import type { AgentAdapter, Sandbox } from '../contracts.ts';
import {
  COMMAND_SCRIPT,
  ContainerSandbox,
  commandPlan,
  containerArguments,
  containerPlan,
  NO_HOST_ADDRESS,
  NO_NAME_SERVER,
  NODE_GUEST,
  PREPARE_SCRIPT,
  PROXY_PLAN,
  PYTEST_REQUIREMENTS,
  PYTHON_GUEST,
  preparePlan,
  proxyVariables,
  REGISTRY_HOSTS,
  REGISTRY_PROXY,
} from '../sandbox/index.ts';
import { AGENT_FILES, HARMLESS_HIDDEN } from '../workspace/agent-files.ts';
import { ABOUT } from './about.ts';
import { ACCESS } from './access.ts';
import { FINAL_PULL_REQUEST_TEMPLATE, FINAL_TEMPLATE, FINAL_WORDS } from './final-prompts.ts';
import { PLAN_TEMPLATES } from './plan-prompts.ts';
import {
  EARLIER,
  EXPLAINED,
  NEXT_STEP,
  PUBLIC,
  SECOND_LOOK,
  SECOND_LOOK_OF,
  TASK_RULES,
  WHO_TESTS,
} from './prompt-words.ts';
import { LAST_PART_TEMPLATE, PROMPT_TEMPLATES, PULL_REQUEST_TEMPLATES } from './prompts.ts';

/**
 * The published standard setup. It is computed from the very constants that a job uses, so a modified copy of this
 * program gets a different digest by itself.
 */

const RECIPE_VERSION = '2';

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** What the program of the agent is started with. The job itself is an answer of the function `next_job`. */
const agentPart = (): string =>
  json({
    program: 'claude',
    arguments: claudeArguments({
      max_turns: '{max_turns}',
      max_budget_usd: '{max_budget_usd}',
      functions: '{file}',
    }),
    left_out_without_a_cost_limit: ['--max-budget-usd', '{max_budget_usd}'],
    file: JSON.parse(claudeFunctions({ url: '{address on this computer}', key: '{random key}' })),
    standard_input: '{prompts/first-message.md}',
    current_folder: '{empty folder, deleted after the run}',
    environment_passed_on: [...KEPT_VARIABLES, ...CLAUDE_OWN_ENV],
    environment_set: { ...CLAUDE_FIXED_ENV, ...claudeTemp('{empty folder, deleted after the run}') },
    jobs: {
      change: { job: '{prompts/implementer.md}', functions: '{functions/change.json}' },
      review: {
        job: '{prompts/correctness.md} or {prompts/security.md}',
        job_for_existing_pull_requests: '{prompts/correctness-pull-request.md} or …',
        job_for_plans: '{prompts/correctness-plan.md} or {prompts/security-plan.md}',
        job_for_the_last_part_of_split_work: '{prompts/security-last-part.md}',
        question_after_the_review_of_a_later_version:
          '{prompts/second-look.md}, with {prompts/next-step.json}',
        job_for_the_final_check: '{prompts/final.md} or {prompts/final-pull-request.md}',
        functions: '{functions/review.json}',
      },
      plan: { job: '{prompts/planner.md}', functions: '{functions/plan.json}' },
    },
  });

/** The functions as the agent sees them, and every sentence that they can answer. */
const functionsOf = (kind: 'review' | 'change' | 'plan'): string => json(describeFunctions(kind));

type Plan = Parameters<typeof containerArguments>[1];
type Task = Parameters<typeof containerPlan>[0];

const PROGRAMS = new Map([
  [PYTHON_GUEST, '{sandbox/python-guest.py}'],
  [PREPARE_SCRIPT, '{sandbox/prepare.sh}'],
  [COMMAND_SCRIPT, '{sandbox/command.sh}'],
]);

/** The complete command line of one container, with names in braces for what differs from job to job. */
function container(plan: Plan): string[] {
  return containerArguments(
    { kind: 'docker', runtime: null },
    { ...plan, command: plan.command.map((item) => PROGRAMS.get(item) ?? item) },
    // Of the project's own commands the engine is asked how they ended, so it must not forget them at once.
    { name: '{name}', expires: '{expires}', joins: '{network}', keep: !plan.harness },
  );
}

/** Stands for the address of the proxy, which is another one each time. */
const PROXY = 'http://proxy:3128';

const DIFFERENCES = {
  added_for_podman: ['--http-proxy=false'],
  left_out_for_podman: NO_NAME_SERVER,
  added_with_a_separate_kernel: ['--runtime={runtime}'],
};

function containerPart(task: Task, dependencies: Task | null): string {
  const step = (name: Task): unknown => {
    const own = containerPlan(name);
    const plan = own.network === 'registries' ? { ...own, env: proxyVariables(PROXY) } : own;
    return {
      arguments: container(plan),
      standard_input: plan.command.includes(PYTHON_GUEST) ? '{files}' : '{sandbox/node-guest.mjs} {files}',
    };
  };
  return json({
    dependencies: dependencies === null ? null : step(dependencies),
    tests: step(task),
    checks: 'as in {sandbox/custom.json}, in this image',
    ...DIFFERENCES,
  });
}

function customPart(): string {
  return json({
    prepare: {
      arguments: container(preparePlan('{image}', ['{prepare}'], PROXY)),
      standard_input: '{files}',
    },
    each_command: {
      arguments: container(commandPlan('{image}', { folder: '{folder}', site: '{packages}' }, '{command}')),
      standard_input: '{files}',
      folder:
        'project, or after prepare a random name for the files of the project, in front of what prepare left',
      packages: 'only for python-pytest: a random name for the folder with pytest itself',
      result: 'the exit code that the engine reports',
    },
    afterwards: ['rm', '--force', '--volumes', '{name}'],
    time: 'timeout_minutes of the policy for all tests and checks together, and the same again for prepare',
    added_for_each_volume_of_the_image: ['--tmpfs={volume}:rw,noexec,nosuid,nodev,size=64m,mode=1777'],
    ...DIFFERENCES,
  });
}

/** The only way out while packages are fetched. */
const registriesPart = (): string =>
  json({
    network: ['network', 'create', '--internal', '{one of host_address}'],
    host_address: NO_HOST_ADDRESS.map((option) => `--opt=${option}`),
    proxy: { arguments: container(PROXY_PLAN), standard_input: '{sandbox/registry-proxy.mjs} {hosts}' },
    hosts: REGISTRY_HOSTS,
    hosts_by_step: { 'npm-test': ['npm'], 'python-pytest': ['pypi'], custom: Object.keys(REGISTRY_HOSTS) },
  });

/** Name of each part and its exact text. The digest of a part is the SHA-256 of this text. */
function recipeParts(): Map<string, string> {
  const parts = new Map<string, string>();
  for (const role of ['implementer', 'correctness', 'security'] as const)
    parts.set(`prompts/${role}.md`, PROMPT_TEMPLATES[role]);
  for (const role of ['correctness', 'security'] as const) {
    parts.set(`prompts/${role}-pull-request.md`, PULL_REQUEST_TEMPLATES[role]);
    parts.set(`prompts/${role}-plan.md`, PLAN_TEMPLATES[role]);
  }
  parts.set('prompts/security-last-part.md', LAST_PART_TEMPLATE);
  parts.set('prompts/final.md', FINAL_TEMPLATE);
  parts.set('prompts/final-pull-request.md', FINAL_PULL_REQUEST_TEMPLATE);
  parts.set('prompts/final.json', json(FINAL_WORDS));
  parts.set('prompts/planner.md', PLAN_TEMPLATES.planner);
  parts.set('prompts/first-message.md', FIRST_MESSAGE);
  parts.set('prompts/task-rules.json', json(TASK_RULES));
  parts.set('prompts/who-tests.json', json(WHO_TESTS));
  parts.set('prompts/earlier.json', json(EARLIER));
  parts.set('prompts/explained.json', json(EXPLAINED));
  parts.set('prompts/second-look.md', SECOND_LOOK);
  parts.set('prompts/second-look-of.json', json(SECOND_LOOK_OF));
  parts.set('prompts/next-step.json', json(NEXT_STEP));
  parts.set('prompts/access.json', json(ACCESS));
  parts.set('prompts/public.json', json(PUBLIC));
  parts.set('prompts/about.json', json(ABOUT));
  parts.set('agents/claude-code.json', agentPart());
  parts.set('functions/review.json', functionsOf('review'));
  parts.set('functions/change.json', functionsOf('change'));
  parts.set('functions/plan.json', functionsOf('plan'));
  parts.set('functions/answers.json', json(WORDS));
  parts.set('workspace/removed-files.json', json(AGENT_FILES));
  parts.set('workspace/kept-hidden-files.json', json(HARMLESS_HIDDEN));
  for (const profile of TEST_PROFILES) {
    if (profile === 'custom') {
      parts.set('sandbox/custom.json', customPart());
      continue;
    }
    parts.set(
      `sandbox/${profile}.json`,
      profile === 'docs-only'
        ? json({
            tests: null,
            note: 'The project has no tests, so nobody runs anything.',
          })
        : containerPart(
            profile,
            profile === 'npm-test' ? 'npm-fetch' : profile === 'python-pytest' ? 'pip-fetch' : null,
          ),
    );
  }
  parts.set('sandbox/node-guest.mjs', NODE_GUEST);
  parts.set('sandbox/python-guest.py', PYTHON_GUEST);
  parts.set('sandbox/prepare.sh', PREPARE_SCRIPT);
  parts.set('sandbox/command.sh', COMMAND_SCRIPT);
  parts.set('sandbox/registry-proxy.mjs', REGISTRY_PROXY);
  parts.set('sandbox/registries.json', registriesPart());
  parts.set('sandbox/pytest-requirements.txt', PYTEST_REQUIREMENTS);
  return parts;
}

async function build(id: string, parts: Map<string, string>): Promise<Recipe> {
  const components: Record<string, string> = {};
  for (const [name, text] of [...parts].sort(([a], [b]) => (a < b ? -1 : 1)))
    components[name] = await sha256(text);
  return RecipeSchema.parse({ schema: URI.recipe, id, version: RECIPE_VERSION, components });
}

let standard: Promise<Recipe> | null = null;
export function standardRecipe(): Promise<Recipe> {
  standard ??= build('standard', recipeParts());
  return standard;
}
export const standardRecipeDigest = async (): Promise<string> => digestOf(await standardRecipe());

/** A separate setup for demos, so that a simulated run never claims the standard one. */
export const simulatedRecipeDigest = async (): Promise<string> =>
  digestOf(
    await build(
      'simulated',
      new Map([['notice.txt', 'Prepared answers and simulated test results. No agent ran.\n']]),
    ),
  );

/**
 * The digest a job may claim. Null for everything that is not exactly the published setup: a
 * plug-in, a stand-in program or another sandbox. The model name is recorded elsewhere and is not part of it.
 */
export async function recipeFor(used: {
  adapter: AgentAdapter | null;
  sandbox: Sandbox;
  simulated: boolean;
}): Promise<string | null> {
  const { adapter, sandbox } = used;
  if (used.simulated) {
    return adapter === null || adapter.id === 'simulated' ? simulatedRecipeDigest() : null;
  }
  const ownSandbox = Object.getPrototypeOf(sandbox) === ContainerSandbox.prototype;
  return ownSandbox && (adapter === null || isStandardAdapter(adapter)) ? standardRecipeDigest() : null;
}

const readme = (digest: string): string => `# Standard setup, version ${RECIPE_VERSION}

These are the exact parts used when somebody contributes with the standard setup: the prompts, the answer formats, the
command line and tools of the agent, and the containers in which tests run. Names in braces are filled in for
each job.

Recipe digest: \`${digest}\`

## Check it yourself

- Each entry under \`components\` in \`manifest.json\` is the SHA-256 of the file with that name:
  \`sha256sum prompts/implementer.md\`
- The recipe digest is the SHA-256 of \`manifest.json\` itself, which is stored in canonical form without a final line
  break: \`sha256sum manifest.json\`
- To produce this folder again from the program: \`node packages/companion/src/runner/recipe.ts recipes\`

## What the digest does and does not prove

A result names the digest of the setup it was made with, and only results made with an approved setup count. **The
digest is self-reported.** It exposes honest mistakes, outdated versions and modified copies of the program. It cannot
prove which prompt really ran on somebody's computer, and a dishonest client can claim any digest.

The protection against a dishonest client is something else: other people review the same change independently. And
another person or the project itself runs the tests, where there are any.
`;

/** Writes the human-readable parts and the manifest. Returns every file name with its content. */
export async function recipeFolder(): Promise<{ name: string; files: Map<string, string> }> {
  const recipe = await standardRecipe();
  const files = recipeParts();
  files.set('manifest.json', canonicalJson(recipe));
  files.set('README.md', readme(await digestOf(recipe)));
  return { name: `standard-${RECIPE_VERSION}`, files };
}

async function writeRecipe(directory: string): Promise<string> {
  const { name, files } = await recipeFolder();
  const target = join(directory, name);
  for (const [path, text] of files) {
    await mkdir(dirname(join(target, path)), { recursive: true });
    await writeFile(join(target, path), text);
  }
  return target;
}

if (import.meta.main) {
  const [directory, ...more] = process.argv.slice(2);
  // A word like "--help" is a question and not the name of a folder.
  if (!directory || directory.startsWith('-') || more.length > 0) {
    console.error('How to use it: node packages/companion/src/runner/recipe.ts <recipes folder>');
    process.exitCode = 2;
  } else console.log(await writeRecipe(directory));
}
