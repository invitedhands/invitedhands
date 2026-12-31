import type { Context } from '../context.ts';
import type { AgentAdapter, AgentResult } from '../contracts.ts';
import { DRAFT_JSON_SCHEMA } from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { SPENDING } from '../flow/offer-words.ts';
import type { Person, Question } from '../flow/person.ts';
import { newMarker } from '../runner/marker.ts';
import { type Choice, plural, safe } from '../terminal.ts';
import { MemoryTree, type Tree } from '../workspace/tree.ts';
import { copyProject, forAssistant, type ProjectCopy, withSeen } from './copy.ts';
import type { ProjectSetup } from './project.ts';

/**
 * The maintainer's own agent reads a copy of the project and proposes a draft. It starts only after a yes to exactly this
 * run. It can read and search the copy and nothing else, and its answer is checked before anybody sees it.
 */

/** Agents that can read a project by themselves, on this computer. */
export async function usableAgents(ctx: Context): Promise<{ agents: AgentAdapter[]; problems: string[] }> {
  const all = await (await ctx.deps.runner()).adapters();
  const agents: AgentAdapter[] = [];
  const problems: string[] = [];
  for (const adapter of all) {
    if (adapter.support.attended === 'disabled') {
      problems.push(adapter.support.limits);
      continue;
    }
    const found = await adapter.detect();
    if (found.installed && found.problems.length === 0) agents.push(adapter);
    else problems.push(`${adapter.display_name}: ${safe(found.problems[0] ?? 'it is not installed', 200)}`);
  }
  return { agents, problems };
}

/** Whether the person's own AI could check something on this computer. Starts its program, but no AI. */
export const hasAssistant = async (ctx: Context): Promise<boolean> =>
  (await usableAgents(ctx)).agents.length > 0;

export interface Size {
  name: 'small' | 'large';
  label: string;
  minutes: number;
  turns: number;
  usd: number;
}

const SIZES: Size[] = [
  { name: 'small', label: 'Yes, start', minutes: 10, turns: 60, usd: 2 },
  { name: 'large', label: 'Yes, for a large project', minutes: 30, turns: 150, usd: 5 },
];

/** The one question before a run of the person's own agent. Null means that it does not start. */
export async function askToRead(
  person: Person,
  adapter: AgentAdapter,
  sizes: readonly Size[],
  { what, project, copy, no }: { what: string; project: string; copy: ProjectCopy | null; no: string },
): Promise<Size | null> {
  const choices: Choice<Size['name'] | 'no'>[] = [
    ...sizes.map(({ name, label, minutes, usd }) => ({
      value: name,
      label: `${label}: at most ${plural(minutes, 'minute')} and about ${plural(usd, 'US dollar')}`,
    })),
    { value: 'no', label: no },
  ];
  const question: Question<Size['name'] | 'no'> = {
    facts: [
      '',
      `${adapter.display_name} would now ${what}. Nothing has started.`,
      '',
      `  Project: ${project}`,
      ...(copy
        ? [
            `  It gets a copy of ${plural(copy.files, 'file')}. It can read and search them, and nothing else: it cannot change a file, run a command or use the network.`,
            ...copy.notes.map((note) => `  ${note}`),
            `  Your provider (${adapter.provider}) receives what it reads. If your project is not public, that includes private code.`,
          ]
        : [
            `  Your project is not in this folder, so it only gets your sentence. Your provider (${adapter.provider}) receives it.`,
          ]),
      `  It uses your own account and plan. The money limit: ${SPENDING[adapter.support.spend_stop]}.`,
      '  Its answer is only a suggestion. A program checks its form, and you decide about each point.',
      '',
    ],
    ask: `Start ${adapter.display_name} once?`,
    choices,
  };
  const answer = await person.choose(question);
  return sizes.find(({ name }) => name === answer) ?? null;
}

const ENDED: Record<Exclude<AgentResult['outcome'], 'completed'>, string> = {
  failed: 'did not finish',
  cancelled: 'was stopped',
  timed_out: 'ran out of time',
  limit_reached: 'reached the limit of this run',
  quota_exhausted: 'was stopped because of your plan allowance',
  signed_out: 'is not signed in. Sign in with its own command first',
  not_usable: 'gave no answer that could be used',
  refused: 'did not do this, because its provider does not allow it',
  broke_rules: 'could do more than it should be able to, so its answer was thrown away',
  suspicious: 'was stopped, because something in the project may have tried to trick it',
};

export type Suggested = 'suggested' | 'declined' | 'failed';

/** In front of every text. */
const howTo = (reads: boolean): string =>
  `${reads ? 'You read and search the project with the function read_project. ' : ''}Your final answer, in the required JSON format, goes to the function hand_in. You have no other tools.`;

interface Asked {
  doing: string;
  prompt: string;
  /** All that it may read. Null when the project is not on this computer. */
  project: Tree | null;
  output_schema: Record<string, unknown>;
}

/** Runs it once and explains every ending but a complete one. The answer is still unchecked. */
export async function readWith(
  person: Person,
  adapter: AgentAdapter,
  size: Size,
  { doing, prompt, project, output_schema }: Asked,
): Promise<AgentResult | null> {
  if ((await adapter.authStatus()).state === 'signed_out')
    throw new CliError(EXIT.setup, `${adapter.display_name} ${ENDED.signed_out}.`);
  const run = adapter.start({
    // The role of a reviewer, because it can only read.
    role: 'correctness',
    project: project ?? new MemoryTree([]),
    prompt: `${howTo(project !== null)}\n\n${prompt}`,
    marker: newMarker(),
    about: { kind: 'question', form: output_schema },
    limits: { wall_clock_ms: size.minutes * 60_000, max_turns: size.turns, max_cost_usd: size.usd },
  });
  person.tell(`${adapter.display_name} ${doing}. ${person.howToStop}`);
  const stopListening = person.onStop(() => void run.cancel());
  const result = await run.result.finally(stopListening);
  const { cost_usd_estimate: usd } = result.usage;
  if (usd !== null) person.tell(`It reports about ${usd.toFixed(2)} US dollars for this run.`);
  if (result.outcome === 'completed') return result;
  person.tell(
    `${adapter.display_name} ${ENDED[result.outcome]}${result.error ? `: ${safe(result.error, 200)}` : ''}. There are no suggestions.`,
  );
  return null;
}

/** `failed` was already explained to the person. */
export async function suggestWith(
  person: Person,
  setup: ProjectSetup,
  adapter: AgentAdapter,
): Promise<Suggested> {
  const copy = await copyProject(setup.folder, forAssistant);
  const size = await askToRead(person, adapter, SIZES, {
    what: 'read your project and suggest your policy',
    project: setup.folder.root,
    copy,
    no: 'No, do not start it',
  });
  if (size === null) return 'declined';
  // The instructions and the check of the answer come from the files that the AI gets, and from no others.
  const prompt = await withSeen(copy, process.platform, (seen) => setup.prompt(seen));
  const result = await readWith(person, adapter, size, {
    doing: 'is reading your project',
    project: copy.project,
    prompt,
    output_schema: { ...DRAFT_JSON_SCHEMA },
  });
  if (result === null) return 'failed';
  const checked = await withSeen(copy, process.platform, (seen) => setup.check(result.structured, seen));
  setup.suggest(checked);
  if (
    setup.waiting('project').length +
      setup.waiting('idea').length +
      checked.decisions.filter(({ by }) => by === 'assistant').length >
    0
  )
    return 'suggested';
  const known = Object.values(checked.draft).flat().length > 0 && setup.dropped.length === 0;
  person.tell(
    `${adapter.display_name} finished, but ${known ? 'suggests nothing that is not known already' : 'nothing new in its answer could be used'}.`,
  );
  return checked.questions.length > 0 ? 'suggested' : 'failed';
}
