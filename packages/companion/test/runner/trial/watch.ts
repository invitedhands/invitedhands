import { z } from 'zod';

/** Reads along while Claude Code works, and keeps only what the page after the trial says. Nothing here decides anything. */

const names = z.array(z.unknown()).transform((items) => items.length);
const Init = z.looseObject({
  cwd: z.string().optional(),
  claude_code_version: z.string().optional(),
  tools: z.array(z.string()).default([]),
  mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })).default([]),
  permissionMode: z.string().optional(),
  apiKeySource: z.string().optional(),
  slash_commands: names.optional(),
  agents: names.optional(),
  skills: names.optional(),
  plugins: names.optional(),
});
const Event = z.looseObject({ type: z.string(), subtype: z.string().optional() });
const Content = z.object({ message: z.object({ content: z.array(z.unknown()) }) });
const Call = z.object({
  type: z.string().endsWith('tool_use'),
  name: z.string(),
  input: z.looseObject({ files: z.array(z.string()).optional(), folder: z.string().optional() }).catch({}),
});
const Answer = z.object({
  type: z.string().endsWith('tool_result'),
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
});
const Said = z.object({ type: z.literal('text'), text: z.string() });
const Limit = z.object({ rate_limit_info: z.looseObject({}) });

export class Watcher {
  init: z.infer<typeof Init> | null = null;
  /** Kinds of events, and how often each came. The real program may send some that we do not know. */
  readonly events = new Map<string, number>();
  readonly calls = new Map<string, number>();
  readonly files = new Set<string>();
  /** Letters that our functions gave to the assistant. */
  given = 0;
  /** Letters that it wrote beside the calls of our functions. */
  said = 0;
  /** Word for word, because nobody of us has seen yet what it says while paid credits are used. */
  readonly allowance = new Set<string>();
  readonly #onCall: (name: string) => void;
  #rest = '';
  readonly #decoder = new TextDecoder();

  /** `onCall` hears of each call, so that a person sees that it still works. */
  constructor(onCall: (name: string) => void = () => undefined) {
    this.#onCall = onCall;
  }

  readonly push = (chunk: Buffer): void => {
    const lines = (this.#rest + this.#decoder.decode(chunk, { stream: true })).split('\n');
    this.#rest = lines.pop()!;
    for (const line of lines) this.#line(line);
  };

  #line(line: string): void {
    let event: z.infer<typeof Event>;
    try {
      event = Event.parse(JSON.parse(line));
    } catch {
      add(this.events, 'not an event');
      return;
    }
    add(this.events, [event.type, event.subtype].filter(Boolean).join('/'));
    if (event.subtype === 'init') this.init = Init.safeParse(event).data ?? null;
    const limit = Limit.safeParse(event).data;
    if (limit) this.allowance.add(JSON.stringify(limit.rate_limit_info).slice(0, 600));
    for (const block of Content.safeParse(event).data?.message.content ?? []) this.#block(block);
  }

  #block(block: unknown): void {
    const call = Call.safeParse(block).data;
    if (call) {
      add(this.calls, call.name);
      this.#onCall(shortName(call.name));
      for (const file of call.input.files ?? []) this.files.add(file);
    }
    for (const { text } of Answer.safeParse(block).data?.content ?? []) this.given += text.length;
    this.said += Said.safeParse(block).data?.text.length ?? 0;
  }
}

/** Without the name of our server, which Claude Code puts before each function. */
export const shortName = (name: string): string => name.replace(/^mcp__\w+?__/, '');

const add = (counts: Map<string, number>, name: string): void =>
  void counts.set(name, (counts.get(name) ?? 0) + 1);
