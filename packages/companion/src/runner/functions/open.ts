import {
  Assistant,
  type AssistantJob,
  type Counted,
  describeFunctions,
  type Outcome,
  type Point,
  WORDS,
} from '@invitedhands/interop/assistant';
import { ChangesetSchema, PLAN_FILE, PolicySchema, pathProblem, planOf } from '@invitedhands/protocol';
import { z } from 'zod';
import type { AgentResult } from '../../contracts.ts';
import { isAgentFile } from '../../workspace/agent-files.ts';
import { mayChange } from '../may-change.ts';
import { planRules } from './plan-rules.ts';
import type { Functions } from './serve.ts';

/** The functions of one assistant for one job, and what became of it. */

export const SetupSchema = z.strictObject({
  /** The project before the change: each file and how many bytes of it follow, in this order. */
  project: z.array(z.tuple([z.string(), z.int().min(0)])),
  text: z.string(),
  marker: z.string(),
  private_words: z.strictObject({ email: z.string().nullable(), folders: z.array(z.string()) }),
  about: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('review'),
      changeset: ChangesetSchema,
      checklist: z.array(z.int()),
      second_look: z
        .strictObject({ text: z.string(), earlier: z.array(z.int()), ask_next_step: z.boolean() })
        .optional(),
      may_change_its_mind: z.boolean().optional(),
    }),
    z.strictObject({
      kind: z.literal('change'),
      commit: z.string(),
      policy: PolicySchema,
      asks: z.strictObject({ not: z.array(z.string()) }).nullable(),
    }),
    z.strictObject({ kind: z.literal('plan'), policy: PolicySchema }),
    /** Any other question about a project. Whoever asked checks the answer. */
    z.strictObject({ kind: z.literal('question'), form: z.record(z.string(), z.unknown()) }),
  ]),
});
export type Setup = z.infer<typeof SetupSchema>;

export type Ended = Outcome | { state: 'answered'; answer: unknown };

/** Takes no answer. So whatever is handed in is searched for private words, as every answer that is not understood. */
const NOTHING_FITS = { kind: 'plan', read: () => null, problems: () => [] } as const;

function taskOf(about: Setup['about']): AssistantJob['task'] {
  // `aside.ts` keeps a remark about code that is merged already out of everything that is public, also next to an
  // objection.
  if (about.kind === 'review') {
    const { second_look, may_change_its_mind = false, ...review } = about;
    return {
      ...{ ...review, may_change_its_mind, remarks_kept_apart: true },
      ...(second_look ? { second_look } : {}),
    };
  }
  if (about.kind === 'question') return NOTHING_FITS;
  if (about.kind === 'plan') return { kind: 'plan', ...planRules(about.policy) };
  const { commit, policy, asks } = about;
  return { kind: 'change', commit, mayChange: (path) => mayChange(policy, path, asks) };
}

/** A plan is shown as a new file. A file of the project that happens to have the same name would be in its way. */
const isPlan = (about: Setup['about']): boolean =>
  about.kind === 'review' && planOf(about.changeset) !== null;

export interface Opened {
  functions: Functions;
  /** What counts if nothing more comes. */
  ended: () => Ended;
  /** Whether nothing more can come. After a review there can be another question. */
  closed: () => boolean;
  counted: () => Counted;
}

/** `project` has the files before the change. */
export async function openFunctions(
  { about, ...job }: Omit<Setup, 'project'>,
  project: ReadonlyMap<string, Buffer>,
): Promise<Opened> {
  const found = [...project.keys()];
  const names = isPlan(about) ? found.filter((name) => name !== PLAN_FILE) : found;
  const known = new Set(names);
  const assistant = await Assistant.start({
    ...job,
    before: {
      names: async () => ({ names, complete: true }),
      read: async (path) => (known.has(path) ? project.get(path)! : null),
    },
    leftOut: isAgentFile,
    search_everything: true,
    task: taskOf(about),
  });
  let last: unknown;
  if (about.kind !== 'question')
    return {
      functions: {
        list: describeFunctions(about.kind),
        call(name, input) {
          if (name === 'hand_in' && !assistant.closed) last = input;
          return assistant.call(name, input);
        },
      },
      ended: () => withFile(assistant.outcome, last),
      closed: () => assistant.closed,
      counted: () => assistant.counted,
    };
  let answer: { given: unknown } | null = null;
  return {
    functions: {
      list: describeFunctions('plan').map((item) =>
        item.name === 'hand_in' ? { ...item, form: about.form } : item,
      ),
      async call(name, input) {
        if (answer) return WORDS.closed;
        const text = await assistant.call(name, name === 'hand_in' ? { answer: input } : input);
        if (name !== 'hand_in' || assistant.outcome.state !== 'open') return text;
        answer = { given: input };
        return WORDS.accepted;
      },
    },
    ended: () => (answer ? { state: 'answered', answer: answer.given } : assistant.outcome),
    closed: () => answer !== null || assistant.closed,
    counted: () => assistant.counted,
  };
}

const FilesSchema = z.object({ files: z.array(z.object({ path: z.string() })) });

/** "files 3" means something to the assistant. A person needs the name of the file. */
function withFile(outcome: Outcome, answer: unknown): Outcome {
  if (outcome.state !== 'refused') return outcome;
  const files = FilesSchema.safeParse(answer).data?.files ?? [];
  const points = outcome.points.map((point) => {
    const number = /^files (\d+)/.exec(point.place)?.[1];
    const path = files[Number(number) - 1]?.path;
    return path && pathProblem(path) === null ? { ...point, place: path } : point;
  });
  return { ...outcome, points };
}

type Answered = Pick<
  AgentResult,
  'outcome' | 'structured' | 'error' | 'whole_job_read' | 'left_open' | 'asked_back'
>;

/** What an answer means for the job, whichever assistant gave it. Null when none was accepted. */
export function handedIn(ended: Ended): Answered | null {
  const done = { outcome: 'completed', error: null } as const;
  if (ended.state === 'stopped' && ended.reason !== 'broken')
    return {
      outcome: 'suspicious',
      structured: null,
      error:
        ended.reason === 'private'
          ? 'its answer had something in it that tells who you are'
          : 'a file of the project knew a secret of this run',
    };
  if (ended.state === 'refused') {
    const [{ place, sentence, numbers = {} }] = ended.points as [Point];
    const why = WORDS[sentence].replace(/\{(\w+)\}/g, (_, name: string) => String(numbers[name]));
    const error = `the first reason was "${place}: ${why.replace(/\.$/, '')}"`;
    return { outcome: 'not_usable', structured: null, error };
  }
  if (ended.state === 'review') {
    const left_open = ended.gaps.map(({ place }) => place);
    const whole_job_read = !left_open.some((place) => place.startsWith('job, part'));
    const { asked_back } = ended;
    return {
      ...done,
      structured: ended.answer,
      whole_job_read,
      left_open,
      ...(asked_back ? { asked_back } : {}),
    };
  }
  if (ended.state === 'change' || ended.state === 'plan') {
    const { state: _, ...structured } = ended;
    return { ...done, structured, whole_job_read: true };
  }
  return ended.state === 'answered' ? { ...done, structured: ended.answer } : null;
}

/** For a run that ended well by itself, and all the same has nothing that counts. */
export function whyNoAnswer(ended: Ended): string {
  return ended.state === 'open'
    ? 'it ended without handing in an answer'
    : 'our own functions for the assistant broke';
}
