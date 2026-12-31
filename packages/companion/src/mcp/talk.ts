import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { type Asking, Dialogue } from '../flow/person.ts';
import { openToRead, type ToRead } from '../flow/to-read.ts';
import { type Asked, deliver, elicitation, firstPage, Handles } from './ask.ts';
import { type Id, INVALID_PARAMS, type Params, RpcError, type Send, TokenSchema } from './messages.ts';
import { type AskingTool, type Outcome, type ToolHelp, ToolProblem } from './tool.ts';

/**
 * The one question or job that is going on. In the current revision the answer of the person comes with a repeated call,
 * in the older ones as the response to a request of ours. Between the two, the paused flow lives only in the memory of
 * this process.
 */

/** The name of the one question in a result that needs input. */
const QUESTION = 'answer';
/** Agent programs give up on a call that stays silent for long. */
const HEARTBEAT_MS = 15_000;
/** Titles for choices exist since this revision. */
const TITLES_SINCE = '2025-11-25';

type Flow = Dialogue<Outcome, Asking['kind']>;
/** The end of the flow, or what the program has to show before it goes on. */
export type Turn = { done: Outcome } | { ask: Record<string, unknown> };

interface AskingCall {
  id: Id;
  tool: AskingTool;
  input: unknown;
  params: Params;
  help: ToolHelp;
  /** The revision agreed on with `initialize`, or null for the current one. */
  legacy: string | null;
}

export class Talk {
  readonly #ctx: Context;
  readonly #send: Send;
  readonly #answerMs: number | undefined;
  readonly #handles = new Handles();
  /** Our own requests to the program, waiting for its response. */
  readonly #replies = new Map<string, (result: unknown) => void>();
  #replyCount = 0;
  #open: { call: string; flow: Flow; served: Set<Id> } | null = null;
  /** The file for the question that is open. */
  #shown: ToRead | null = null;
  /** The questions that the person answered. Another one that closed was stopped or had no answer in time. */
  readonly #replied = new Set<string>();
  /** How often a question was given up, so that a file that was still being written then goes too. */
  #gaveUp = 0;

  constructor(ctx: Context, send: Send, answerMs?: number) {
    this.#ctx = ctx;
    this.#send = send;
    this.#answerMs = answerMs;
  }

  async stop(why: string): Promise<void> {
    this.#giveUp();
    const open = this.#open;
    await open?.flow.stop(why);
    if (this.#open === open) this.#open = null;
  }

  close(why: string): Promise<void> {
    return this.stop(why);
  }

  /** Whatever was asked can not be answered any more, and nobody needs its file. */
  #giveUp(): void {
    this.#gaveUp++;
    this.#handles.clear();
    this.#shown?.forget();
  }

  /** For a question that waits between two calls, and closes before the next one comes. */
  #watch(flow: Flow, id: string): void {
    void flow.closed(id).then(async () => {
      if (this.#replied.has(id) || this.#open?.flow !== flow) return;
      this.#giveUp();
      // A flow can go on after a question without an answer. Only one that ended is forgotten.
      const turn = await flow.next().catch(() => null);
      if ((turn === null || turn.kind === 'done') && this.#open?.flow === flow) this.#open = null;
    });
  }

  /** The program does not want the result of this call any more. */
  cancelled(id: Id): void {
    if (this.#open?.served.has(id)) void this.stop('your assistant cancelled it');
  }

  /** An answer to something we did not ask, or asked long ago, is ignored. */
  replied(id: string, result: unknown): void {
    this.#replies.get(id)?.(result);
  }

  /** Runs a flow until it needs the person, and passes on what the person answered. */
  async goOn({ id, tool, input, params, help, legacy }: AskingCall): Promise<Turn> {
    const call = JSON.stringify([tool.name, input]);
    let asked: Asked | null = null;
    if (params.requestState !== undefined || params.inputResponses !== undefined)
      asked = await this.#answered(call, params);
    else if (!this.#open || this.#open.flow.over) {
      const flow = new Dialogue<Outcome, Asking['kind']>(
        (person) => tool.ask(this.#ctx, input as never, person, help),
        this.#ctx.deps.now,
        this.#answerMs,
      );
      this.#open = { call, flow, served: new Set() };
    } else if (this.#open.call !== call) {
      throw new ToolProblem('Another question or job is still open. Wait until the person finished it.');
    }
    const { flow, served } = this.#open!;
    served.add(id);
    const stopReporting = this.#report(flow, params._meta);
    try {
      for (;;) {
        const turn = await flow.next();
        if (turn.kind === 'done') return { done: turn.result };
        const open: Asked = asked?.id === turn.id ? asked : firstPage(turn);
        if (legacy === null) {
          this.#watch(flow, open.id);
          return { ask: this.#inResult(call, open) };
        }
        const response = await this.#askProgram(flow, open, legacy >= TITLES_SINCE);
        asked = response === undefined ? null : await this.#deliver(flow, open, response);
      }
    } finally {
      stopReporting();
      served.delete(id);
      if (flow.over && this.#open?.flow === flow) this.#open = null;
    }
  }

  /** For the current revision: which question the repeated call belongs to, after its answer was passed on. */
  async #answered(call: string, params: Params): Promise<Asked | null> {
    const asked = this.#handles.take(params.requestState, call);
    if (!asked || !this.#open)
      throw new RpcError(
        INVALID_PARAMS,
        'requestState is unknown, expired or already used. Nothing was answered. Call the tool again without it.',
      );
    const responses = params.inputResponses;
    // Without a response the person has not answered yet, so the same question is asked again.
    if (typeof responses !== 'object' || responses === null || !Object.hasOwn(responses, QUESTION))
      return asked;
    return this.#deliver(this.#open.flow, asked, (responses as Params)[QUESTION]);
  }

  #inResult(call: string, asked: Asked): Record<string, unknown> {
    const params = { mode: 'form', ...elicitation(asked, true) };
    return {
      resultType: 'input_required',
      inputRequests: { [QUESTION]: { method: 'elicitation/create', params } },
      requestState: this.#handles.issue(call, asked),
    };
  }

  async #deliver(flow: Flow, asked: Asked, response: unknown): Promise<Asked | null> {
    const answer = (id: string, value: unknown): boolean => {
      this.#replied.add(id);
      return flow.answer(id, value);
    };
    const next = await deliver({ answer }, asked, response, async (text) => {
      this.#shown?.forget();
      const before = this.#gaveUp;
      const shown = await openToRead(this.#ctx, text);
      this.#shown = shown;
      if (this.#gaveUp !== before) shown.forget();
      return shown.said;
    });
    // Answered, so nobody needs the file any more.
    if (next === null) this.#shown?.forget();
    return next;
  }

  /** Undefined when the question closed by itself before the program responded. */
  async #askProgram(flow: Flow, asked: Asked, titled: boolean): Promise<unknown> {
    const id = `${PRODUCT.slug}-${++this.#replyCount}`;
    const response = new Promise<unknown>((resolve) => this.#replies.set(id, resolve));
    this.#send({ id, method: 'elicitation/create', params: elicitation(asked, titled) });
    const closed = flow.closed(asked.id).then(() => undefined);
    const first = await Promise.race([response.then((value) => ({ value })), closed]);
    this.#replies.delete(id);
    if (first) return first.value;
    this.#shown?.forget();
    this.#send({ method: 'notifications/cancelled', params: { requestId: id, reason: 'No answer in time' } });
    return undefined;
  }

  /** Tells the program what happens, if it asked for that. */
  #report(flow: Flow, meta: unknown): () => void {
    const parsed = TokenSchema.safeParse(meta);
    if (!parsed.success) return () => undefined;
    const { progressToken } = parsed.data;
    const started = Date.now();
    let progress = 0;
    const send = (message: string): void =>
      this.#send({
        method: 'notifications/progress',
        params: { progressToken, progress: ++progress, message },
      });
    const beat = setInterval(
      () => send(`Still going, ${Math.round((Date.now() - started) / 1000)} seconds`),
      HEARTBEAT_MS,
    );
    flow.onTell = (line) => send(line);
    return () => {
      clearInterval(beat);
      flow.onTell = null;
    };
  }
}
