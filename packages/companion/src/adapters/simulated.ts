import type { ChangeAnswer as HandIn } from '@invitedhands/interop/assistant';
import {
  ADAPTER_CONTRACT_VERSION,
  type AgentAdapter,
  type AgentJob,
  type AgentResult,
  type ChangeAnswer,
  type ReviewAnswer,
} from '../contracts.ts';
import { handedIn, type Opened, openFunctions, whyNoAnswer } from '../runner/functions/open.ts';

/**
 * No model, no network, no cost. It plays back a script, for demos and tests, and uses the same functions as a real
 * assistant. Results are always `simulated`.
 */

export interface SimulatedScript {
  /** New content per path, or null to delete the file. Only used for an implementer. */
  edits?: Record<string, string | null>;
  implementation?: Partial<Omit<ChangeAnswer, 'changeset'>>;
  /** Only used for a planner. Without it, the answer is that nothing was planned. */
  plan?: unknown;
  /** Without a list here, every statement on the checklist is answered with yes. */
  review?: Partial<ReviewAnswer>;
  /** The answer to the question after the review. Without it, every earlier problem is solved. */
  second_look?: Partial<ReviewAnswer>;
  outcome?: AgentResult['outcome'];
  /** Handed in instead of all this, valid or not. */
  raw_answer?: unknown;
  delay_ms?: number;
}

type Script = SimulatedScript | ((job: AgentJob) => SimulatedScript | Promise<SimulatedScript>);

export function createSimulatedAdapter(script: Script = {}): AgentAdapter {
  return {
    contract_version: ADAPTER_CONTRACT_VERSION,
    id: 'simulated',
    display_name: 'Simulated assistant',
    provider: 'simulated',
    support: {
      attended: 'verified',
      unattended: 'disabled',
      limits: 'Plays back a prepared answer. Nothing it produces can ever be released.',
      metering: 'none',
      spend_stop: 'time_only',
      allowance_readable: false,
      terms_url: null,
      terms_checked: null,
    },
    detect: async () => ({ installed: true, version: '1.0.0', executable: null, problems: [] }),
    authStatus: async () => ({ state: 'signed_in', method: 'unknown' }),
    start(job) {
      const controller = new AbortController();
      const result = play(job, script, controller.signal);
      return {
        result,
        cancel: async () => {
          controller.abort();
          await result;
        },
      };
    },
  };
}

async function play(job: AgentJob, given: Script, signal: AbortSignal): Promise<AgentResult> {
  const script = typeof given === 'function' ? await given(job) : given;
  const base: AgentResult = {
    outcome: script.outcome ?? 'completed',
    structured: null,
    usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
    model: 'simulated',
    duration_ms: 0,
    error: null,
  };
  const delay = script.delay_ms ?? 0;
  if (delay > 0) await pause(Math.min(delay, job.limits.wall_clock_ms), signal);
  if (signal.aborted) return { ...base, outcome: 'cancelled', error: 'the run was cancelled' };
  if (delay > job.limits.wall_clock_ms)
    return { ...base, outcome: 'timed_out', error: 'the time limit was reached' };
  if (base.outcome !== 'completed') return { ...base, error: `simulated outcome: ${base.outcome}` };
  const files = new Map<string, Buffer>();
  for (const path of (await job.project.walk()).files.keys()) files.set(path, await job.project.read(path));
  const nobody = { email: null, folders: [] };
  const opened = await openFunctions(
    { text: job.prompt, marker: job.marker, about: job.about, private_words: nobody },
    files,
  );
  await work(job, script, files, opened);
  const ended = opened.ended();
  const answer = handedIn(ended) ?? { outcome: 'failed' as const, error: whyNoAnswer(ended) };
  return { ...base, ...answer, counted: opened.counted() };
}

/** Reads what it has to read, and hands in the answer of the script until it is taken or refused for good. */
async function work(
  { about }: AgentJob,
  script: SimulatedScript,
  files: ReadonlyMap<string, Buffer>,
  { functions: { call }, closed, counted }: Opened,
): Promise<void> {
  const readParts = async (from: number): Promise<void> => {
    for (let part = from; part === 1 || part <= counted().shown.of; part++) await call('next_job', { part });
  };
  await readParts(1);
  const answer = script.raw_answer ?? answerFor(about, script, files);
  for (const path of toRead(about, script)) await readWhole(path, call);
  const { of } = counted().shown;
  while (!closed() && counted().shown.of === of) await call('hand_in', answer);
  await readParts(of + 1);
  while (!closed()) await call('hand_in', secondAnswer(about, script));
}

const secondAnswer = (about: AgentJob['about'], { second_look }: SimulatedScript): ReviewAnswer => ({
  ...{ verdict: 'pass', issue_reproduced: 'not_attempted', findings: [], checklist: [], summary: '' },
  earlier:
    about.kind === 'review' && about.second_look
      ? about.second_look.earlier.map((number) => ({ number, state: 'solved', note: 'Simulated answer.' }))
      : [],
  ...second_look,
});

const toRead = (about: AgentJob['about'], { edits = {} }: SimulatedScript): string[] => {
  if (about.kind === 'change') return Object.keys(edits);
  if (about.kind !== 'review') return [];
  return about.changeset.files.flatMap(({ op, path }) => (op === 'modify' ? [path] : []));
};

async function readWhole(path: string, call: Opened['functions']['call']): Promise<void> {
  for (let from: number | undefined = 1; from !== undefined; ) {
    const text = await call('read_project', { files: [path], from });
    const [, next] = /^It goes on\. Ask again for this file, with `from` (\d+)\.$/m.exec(text) ?? [];
    from = next === undefined ? undefined : Number(next);
  }
}

function answerFor(
  about: AgentJob['about'],
  { edits = {}, implementation, plan = null, review }: SimulatedScript,
  files: ReadonlyMap<string, Buffer>,
): unknown {
  if (about.kind === 'plan')
    return { plan, give_up_reason: plan === null ? 'This prepared script holds no plan.' : null };
  if (about.kind === 'change') {
    const answer = {
      summary: 'Simulated change from a prepared script.',
      give_up_reason: null,
      ...implementation,
    };
    return { ...answer, files: answer.give_up_reason === null ? filesFor(edits, files) : [] };
  }
  if (about.kind === 'question') return {};
  return {
    verdict: 'pass',
    issue_reproduced: 'not_attempted',
    findings: [],
    checklist: about.checklist.map((number) => ({ number, holds: 'yes', note: 'Simulated answer.' })),
    summary: 'Simulated review. Nobody looked at this change.',
    ...review,
  } satisfies ReviewAnswer;
}

/** A file that is there is changed by replacing all of its text. */
function filesFor(edits: Record<string, string | null>, files: ReadonlyMap<string, Buffer>): HandIn['files'] {
  return Object.entries(edits).flatMap(([path, content]): HandIn['files'] => {
    const old = files.get(path)?.toString('utf8');
    if (content === null) return [{ path, remove: true }];
    if (old === undefined) return [{ path, text: content }];
    return old === content ? [] : [{ path, edits: [{ old, new: content }] }];
  });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
