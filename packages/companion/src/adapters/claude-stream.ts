import { z } from 'zod';
import type { AgentResult, AgentUsage } from '../contracts.ts';

/**
 * Reads the `stream-json` output of Claude Code. It fails closed: a line that is not an event means that we cannot
 * tell which tools ran, and any tool but our own functions ends the run at once.
 */

const count = z.number().min(0).catch(0);
const ToolUse = z.object({ type: z.literal('tool_use'), name: z.string() });
const Init = z.object({
  tools: z.array(z.string()),
  mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })),
  model: z.string().optional(),
});
const Message = z.object({
  message: z.object({ id: z.string().optional(), content: z.union([z.string(), z.array(z.unknown())]) }),
});
const RateLimit = z.object({
  rate_limit_info: z.object({
    status: z.string(),
    /** The person switched on paid credits, and here they are used. The second is in no documentation (2.1.358). */
    overageEnabled: z.unknown().optional(),
    isUsingOverage: z.unknown().optional(),
  }),
});
const Result = z.object({
  subtype: z.string(),
  is_error: z.boolean(),
  stop_reason: z.string().nullish(),
  api_error_status: z.number().nullish(),
  result: z.string().optional(),
  errors: z.array(z.unknown()).optional(),
  total_cost_usd: z.number().optional(),
  usage: z.object({ input_tokens: count, output_tokens: count }).optional(),
  modelUsage: z
    .record(
      z.string(),
      z.object({
        inputTokens: count,
        outputTokens: count,
        cacheReadInputTokens: count,
        cacheCreationInputTokens: count,
      }),
    )
    .optional(),
});
type Result = z.infer<typeof Result>;

const MAX_LINE = 16 * 1024 * 1024;

interface StreamRules {
  /** The only server that may be connected. */
  server: string;
  /** Exactly these, and all of them. */
  tools: readonly string[];
  max_turns: number;
  /** Stop as soon as the provider warns that the plan allowance is running low. */
  stop_on_warning: boolean;
}

/** Thrown while reading an event, turned into the outcome of the run in one place. */
class Violation extends Error {
  readonly outcome: AgentResult['outcome'];
  constructor(outcome: AgentResult['outcome'], message: string) {
    super(message);
    this.outcome = outcome;
  }
}

/** How the program ended. What it answered is known to our functions alone. */
export type Ending = Pick<AgentResult, 'outcome' | 'error'>;

export class ClaudeStream {
  readonly #rules: StreamRules;
  readonly #stop: () => void;
  #rest = '';
  readonly #decoder = new TextDecoder();
  #initialised = false;
  #model: string | null = null;
  #result: Result | null = null;
  #ends = 0;
  readonly #turns = new Set<string>();
  #violation: Ending | null = null;

  constructor(rules: StreamRules, stop: () => void) {
    this.#rules = rules;
    this.#stop = stop;
  }

  push(chunk: Buffer): void {
    if (this.#violation) return;
    const text = this.#decoder.decode(chunk, { stream: true });
    this.#rest += text;
    if (text.includes('\n')) {
      const lines = this.#rest.split('\n');
      this.#rest = lines.pop() ?? '';
      for (const line of lines) this.#line(line);
    }
    if (this.#rest.length > MAX_LINE) this.#fail('failed', 'the assistant sent a line that is too long');
  }

  #fail(outcome: AgentResult['outcome'], error: string): void {
    if (this.#violation) return;
    this.#violation = { outcome, error };
    this.#stop();
  }

  #line(line: string): void {
    if (line.trim() === '' || this.#violation) return;
    try {
      this.#event(JSON.parse(line));
    } catch (error) {
      if (error instanceof Violation) this.#fail(error.outcome, error.message);
      else this.#fail('failed', 'the output of the assistant is not in the documented format');
    }
  }

  #event(event: unknown): void {
    const { type, subtype } = z
      .object({ type: z.string(), subtype: z.string().optional() })
      .catch({ type: '' })
      .parse(event);
    if (type === 'system' && subtype === 'init') this.#init(Init.safeParse(event).data);
    else if (type === 'assistant') this.#assistant(Message.safeParse(event).data?.message);
    else if (type === 'rate_limit_event') this.#limit(RateLimit.safeParse(event).data);
    else if (type === 'result') this.#ended(Result.safeParse(event).data);
  }

  /** Of two results that say different things, the one that says that something went wrong counts. */
  #ended(next: Result | undefined): void {
    // A second one that cannot be read may say that something went wrong.
    if (++this.#ends > 1 && !next)
      throw new Violation('failed', 'the output of the assistant is not in the documented format');
    if (next && (!this.#result || (wentWell(this.#result) && !wentWell(next)))) this.#result = next;
  }

  #init(init: z.infer<typeof Init> | undefined): void {
    if (!init) throw new Violation('failed', 'the assistant did not say which tools it has');
    this.#initialised = true;
    this.#model = init.model ?? null;
    const { tools, server } = this.#rules;
    if (init.tools.some((name) => !tools.includes(name)))
      throw new Violation('broke_rules', 'the assistant started with tools that are not allowed');
    if (init.mcp_servers.some(({ name }) => name !== server))
      throw new Violation('broke_rules', 'the assistant started with extra tool servers');
    if (init.mcp_servers[0]?.status !== 'connected' || !tools.every((name) => init.tools.includes(name)))
      throw new Violation('failed', 'the assistant did not reach the functions of this program');
  }

  #assistant(message: z.infer<typeof Message>['message'] | undefined): void {
    if (!message)
      throw new Violation('failed', 'the output of the assistant is not in the documented format');
    if (!this.#initialised) throw new Violation('failed', 'the assistant did not say which tools it has');
    if (message.id !== undefined) this.#turns.add(message.id);
    if (this.#turns.size > this.#rules.max_turns)
      throw new Violation('limit_reached', 'the turn limit was reached');
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const { type } = z.object({ type: z.string() }).catch({ type: '' }).parse(block);
      if (!type.endsWith('tool_use')) continue;
      // An unknown kind of tool call fails here too.
      const use = ToolUse.safeParse(block).data;
      if (!use || !this.#rules.tools.includes(use.name))
        throw new Violation('broke_rules', 'the assistant used a tool that is not allowed');
    }
  }

  #limit(event: z.infer<typeof RateLimit> | undefined): void {
    // What it wanted to warn about cannot be known.
    if (!event)
      throw new Violation(
        'quota_exhausted',
        'what is left of your plan cannot be read, so the run was stopped',
      );
    const { status, overageEnabled, isUsingOverage } = event.rate_limit_info;
    // It costs money from here on, and nobody has agreed to that, whatever they said about warnings.
    if (isOn(isUsingOverage))
      throw new Violation(
        'quota_exhausted',
        'your plan is used up, and going on would use your paid credits',
      );
    if (status === 'rejected') throw new Violation('quota_exhausted', 'your plan allowance is used up');
    const warned = status === 'allowed_warning' && (isOn(overageEnabled) || this.#rules.stop_on_warning);
    // A word that we do not know can be a warning too.
    const unknown = !['allowed', 'allowed_warning'].includes(status) && this.#rules.stop_on_warning;
    if (warned || unknown)
      throw new Violation('quota_exhausted', 'your plan allowance is almost used up, so the run was stopped');
  }

  get model(): string | null {
    return this.#model ?? Object.keys(this.#result?.modelUsage ?? {})[0] ?? null;
  }

  get usage(): AgentUsage {
    const result = this.#result;
    if (!result) return { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' };
    // Per-model totals include work the main loop does not count.
    const models = Object.values(result.modelUsage ?? {});
    const sum = (pick: (item: (typeof models)[number]) => number): number =>
      models.reduce((all, item) => all + pick(item), 0);
    return {
      input_tokens: models.length
        ? sum((item) => item.inputTokens + item.cacheReadInputTokens + item.cacheCreationInputTokens)
        : (result.usage?.input_tokens ?? null),
      output_tokens: models.length ? sum((item) => item.outputTokens) : (result.usage?.output_tokens ?? null),
      cost_usd_estimate: result.total_cost_usd ?? null,
      source: 'reported_by_agent',
    };
  }

  /** Rule violations come first: a run that broke a rule is a failure even if it ended well. */
  get violation(): Ending | null {
    return this.#violation;
  }

  finish(exitCode: number | null): Ending {
    if (this.#rest.trim() !== '') this.#line(this.#rest);
    if (this.#violation) return this.#violation;
    const failed = (outcome: AgentResult['outcome'], error: string): Ending => ({ outcome, error });
    const result = this.#result;
    if (!result) return failed('failed', 'the assistant ended without a result');
    if (result.subtype === 'error_max_turns') return failed('limit_reached', 'the turn limit was reached');
    if (result.subtype === 'error_max_budget_usd')
      return failed('limit_reached', 'the estimated cost limit was reached');
    if (result.stop_reason === 'refusal') return failed('refused', 'the provider refused the request');
    // A failed login or a used-up allowance is reported as a success with an error flag.
    if (result.is_error || result.subtype !== 'success') return failed(...explain(result));
    if (exitCode !== 0) return failed('failed', `the assistant ended with exit code ${exitCode ?? 'none'}`);
    if (!this.#initialised) return failed('failed', 'the assistant did not say which tools it has');
    return { outcome: 'completed', error: null };
  }
}

const isOn = (value: unknown): boolean => value === true || value === 'true';

const wentWell = ({ subtype, is_error, stop_reason }: Result): boolean =>
  subtype === 'success' && !is_error && stop_reason !== 'refusal';

/** The text is only used to pick one of our own sentences. It never leaves this function. */
function explain(result: Result): [AgentResult['outcome'], string] {
  const text = `${result.result ?? ''} ${JSON.stringify(result.errors ?? [])}`.toLowerCase();
  const status = result.api_error_status;
  if (
    status === 401 ||
    status === 403 ||
    /not logged in|\/login|invalid api key|authentication|oauth token/.test(text)
  )
    return ['signed_out', 'the assistant is not signed in'];
  if (status === 429 || /usage limit|rate limit|limit reached|credits_required|credit balance/.test(text))
    return ['quota_exhausted', 'your plan allowance is used up'];
  return [
    'failed',
    status ? `the provider answered with error ${status}` : 'the assistant reported an error',
  ];
}
