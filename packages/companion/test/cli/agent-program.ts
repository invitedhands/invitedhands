import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { Context, type Deps } from '../../src/context.ts';
import { MODERN, serve } from '../../src/mcp/server.ts';
import type { Person } from './helpers.ts';

/**
 * A stand-in for an agent program. The test plays the model (tool calls) and, separately, the person (`answers`). No
 * real agent program and no model is used.
 */

export type Json = Record<string, unknown>;
export interface Reply {
  id?: string | number;
  method?: string;
  params?: Json;
  result?: Json & { structuredContent?: Json; isError?: boolean };
  error?: { code: number; message: string };
}
export interface Form {
  message: string;
  requestedSchema: { properties: Record<string, Json>; required: string[] };
}
/** What the person does with a question: picks by label, or returns something else, maybe after reading it. */
export type Response = RegExp | Json | ReadOn | ((form: Form) => Json);
/** Reads every page of a question first. */
class ReadOn {
  readonly choice: RegExp;
  constructor(choice: RegExp) {
    this.choice = choice;
  }
}
export const afterReading = (choice: RegExp): ReadOn => new ReadOn(choice);
/** Several forms as one text. */
export const textOf = (forms: Form[]): string => forms.map(({ message }) => message).join('\n');
/** The same as sentences, because a form breaks its lines where a window of 80 columns ends. */
export const sentencesOf = (...forms: Form[]): string => textOf(forms).replace(/\s+/g, ' ');
/** The file that a form names. On Windows, a long path goes on in the next row. */
export const fileIn = (message: string, home: string): string =>
  /It is in this file:(.+?\.html)/.exec(message.replaceAll('\n', ''))![1]!.replace(/^~/, () => home);

/**
 * What a person can see of a form in a window of 80 columns, measured with Claude Code 2.1.358: four lines, each cut and not
 * wrapped, and one row for each choice and for the words next to a field. So no form in any test is larger than that.
 */
function fits({ message, requestedSchema }: Form): void {
  const rows = message.split('\n');
  const seen = rows.length <= 4 && rows.every((row) => row !== '' && [...row].length <= 74);
  assert.ok(seen, `more than a person sees:\n${message}`);
  const { answer, ...fields } = requestedSchema.properties as Record<
    string,
    { title?: string; description?: string; oneOf?: { title: string }[]; enumNames?: string[] }
  >;
  const choices = answer?.oneOf?.map(({ title }) => title) ?? answer?.enumNames ?? [];
  if (answer) assert.match(rows.slice(0, 3).join(' '), /\?/, `the question comes first:\n${message}`);
  const labels = Object.values(fields).flatMap(({ title, description }) => [title ?? '', description ?? '']);
  for (const label of [...choices, ...labels]) assert.ok([...label].length <= 45, `too long: ${label}`);
}
export const typed = (content: Json): Json => ({ action: 'accept', content });
export const CLOSED: Json = { action: 'cancel' };
export type Version = typeof MODERN | '2025-11-25' | '2025-06-18';

export class Program {
  readonly forms: Form[] = [];
  readonly output: string[] = [];
  readonly answers: Response[] = [];
  readonly progress: Json[] = [];
  readonly version: Version;
  readonly #capabilities: Json;
  readonly #stdin = new PassThrough();
  readonly #waiting = new Map<string | number, PromiseWithResolvers<Reply>>();
  readonly #served: Promise<void>;
  #id = 0;
  /** A person needs some seconds before each command that they pick. */
  #thought = 0;

  constructor(
    person: Person,
    options: { version?: Version; capabilities?: Json; deps?: Partial<Deps>; answerMs?: number } = {},
  ) {
    this.version = options.version ?? MODERN;
    this.#capabilities = options.capabilities ?? { elicitation: { form: {}, url: {} } };
    const stdout = new PassThrough();
    let rest = '';
    stdout.setEncoding('utf8').on('data', (chunk) => {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop()!;
      for (const line of lines) this.#take(line);
    });
    const deps = person.deps(undefined, options.deps);
    const ctx = new Context({ ...deps, now: () => deps.now() + this.#thought });
    this.#served = serve(ctx, this.#stdin, stdout, options.answerMs);
  }

  #take(line: string): void {
    this.output.push(line);
    const message = JSON.parse(line) as Reply;
    if (message.method === 'notifications/progress') this.progress.push(message.params!);
    else if (message.method === 'elicitation/create') {
      try {
        const response = this.#show(message.params as unknown as Form);
        if (response) this.send({ id: message.id, result: response });
      } catch (error) {
        for (const { reject } of this.#waiting.values()) reject(error);
      }
    } else if (message.id !== undefined) this.#waiting.get(message.id)?.resolve(message);
  }

  /** Undefined when the person does not react. */
  #show(form: Form): Json | undefined {
    this.forms.push(form);
    fits(form);
    let next = this.answers.shift();
    if (typeof next === 'function') return next(form);
    if (!(next instanceof RegExp || next instanceof ReadOn)) return next;
    const {
      oneOf,
      enum: values,
      enumNames,
    } = form.requestedSchema.properties.answer as {
      oneOf?: { const: string; title: string }[];
      enum?: string[];
      enumNames?: string[];
    };
    const choices = oneOf ?? values!.map((value, index) => ({ const: value, title: enumNames![index]! }));
    if (next instanceof ReadOn) {
      const more = choices.find(({ title }) => /^Read on \(/.test(title));
      if (more) this.answers.unshift(next);
      if (more) return { action: 'accept', content: { answer: more.const } };
      next = next.choice;
    }
    const picked = choices.find((choice) => next.test(choice.title));
    assert.ok(picked, `no choice matches ${next}: ${JSON.stringify(choices)}`);
    return { action: 'accept', content: { answer: picked.const } };
  }

  send(message: Json): void {
    this.#stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  request(method: string, params: Json = {}): { id: number; reply: Promise<Reply> } {
    const id = ++this.#id;
    const waiting = Promise.withResolvers<Reply>();
    this.#waiting.set(id, waiting);
    const meta =
      this.version === MODERN
        ? {
            'io.modelcontextprotocol/protocolVersion': MODERN,
            'io.modelcontextprotocol/clientCapabilities': this.#capabilities,
          }
        : {};
    this.send({ id, method, params: { ...params, _meta: { ...meta, ...(params._meta as Json) } } });
    return { id, reply: waiting.promise };
  }

  async start(): Promise<this> {
    if (this.version === MODERN) return this;
    const { reply } = this.request('initialize', {
      protocolVersion: this.version,
      capabilities: this.#capabilities,
      clientInfo: { name: 'test', version: '1' },
    });
    assert.equal((await reply).result!.protocolVersion, this.version);
    this.send({ method: 'notifications/initialized' });
    return this;
  }

  /** One tool call as the program does it, including the repeated calls of the current revision. */
  async call(name: string, args: Json = {}, meta: Json = {}): Promise<Reply> {
    let more: Json = {};
    for (;;) {
      const reply = await this.request('tools/call', { name, arguments: args, _meta: meta, ...more }).reply;
      if (reply.result?.resultType !== 'input_required') return reply;
      const asked = (reply.result.inputRequests as Record<string, { method: string; params: Form }>).answer!;
      assert.equal(asked.method, 'elicitation/create');
      const response = this.#show(asked.params);
      if (!response) return reply;
      more = { requestState: reply.result.requestState, inputResponses: { answer: response } };
    }
  }

  /** A fixed command that the person picked. Returns what the model reads. */
  async pick(name: string): Promise<string> {
    this.#thought += 5_000;
    const { result, error } = await this.request('prompts/get', { name }).reply;
    assert.ok(result, error?.message);
    const [message] = result.messages as { role: string; content: { type: string; text: string } }[];
    return message!.content.text;
  }

  close(): Promise<void> {
    this.#stdin.end();
    return this.#served;
  }
}

/** What the model reads from an answer. */
export const content = (reply: Reply): Json => reply.result!.structuredContent!;
