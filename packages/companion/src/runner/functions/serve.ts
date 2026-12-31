import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';

/**
 * Offers functions to the program of an assistant: the Model Context Protocol over HTTP, on this computer only. Every
 * program on the computer can reach a port, so each request has to carry a random key. The page of a website cannot get
 * in either: it does not know the key, and it cannot leave out where it comes from.
 */

export interface Functions {
  list: readonly { name: string; description: string; form: Record<string, unknown>; read_only: boolean }[];
  /** Answers with text, also when something is wrong with the call. */
  call(name: string, input: unknown): Promise<string>;
}

/** Where the functions are, for whoever starts the assistant. */
export interface Address {
  url: string;
  key: string;
}

export interface Served extends Address {
  close(): void;
}

/** An answer with a whole change in it. The change itself may have 256 KB, and some signs count six times in JSON. */
const MAX_BODY = 4 * 1024 * 1024;
/** Spoken when the assistant asks for a version that we do not know. */
const VERSION = '2025-06-18';
const VERSIONS = ['2025-11-25', VERSION, '2025-03-26'];
/**
 * A program without the key can still open connections, so they are few, and one that does not finish its request is
 * closed. None of these limits how long a function may take to answer.
 */
const LIMITS = { headers_ms: 10_000, request_ms: 30_000, idle_ms: 5_000, check_ms: 1_000, connections: 64 };

const Message = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
});
const Call = z.object({ name: z.string(), arguments: z.unknown() });

export async function serve(functions: Functions, limits: Partial<typeof LIMITS> = {}): Promise<Served> {
  const { headers_ms, request_ms, idle_ms, check_ms, connections } = { ...LIMITS, ...limits };
  const key = randomBytes(32).toString('base64url');
  const options = {
    headersTimeout: headers_ms,
    requestTimeout: request_ms,
    keepAliveTimeout: idle_ms,
    connectionsCheckingInterval: check_ms,
  };
  const server = createServer(options, (request, response) => {
    const { port } = server.address() as AddressInfo;
    void answer(request, response, { functions, key, host: `127.0.0.1:${port}` }).catch(() => {
      response.destroy();
    });
  });
  server.maxConnections = connections;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    key,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

interface Door {
  functions: Functions;
  key: string;
  host: string;
}

const same = (given: string, right: string): boolean =>
  given.length === right.length && timingSafeEqual(Buffer.from(given), Buffer.from(right));

async function answer(request: IncomingMessage, response: ServerResponse, door: Door): Promise<void> {
  const { authorization = '', host, origin } = request.headers;
  const end = (status: number, body?: object): void => {
    response.writeHead(status, body ? { 'content-type': 'application/json' } : {});
    response.end(body && JSON.stringify(body));
  };
  if (host !== door.host || origin !== undefined || !same(authorization, `Bearer ${door.key}`))
    return end(403);
  // We never speak first, so there is nothing to listen to.
  if (request.method !== 'POST') return end(405);
  const text = await bodyOf(request);
  if (text === null) {
    // The rest of the body is never read, so this connection cannot be used again.
    response.shouldKeepAlive = false;
    response.once('finish', () => request.destroy());
    return end(413);
  }
  const { data: message } = Message.safeParse(parsed(text));
  if (!message) return end(400);
  if (message.id === undefined) return end(202);
  const base = { jsonrpc: '2.0', id: message.id };
  const result = await resultOf(message, door.functions);
  end(200, result ? { ...base, result } : { ...base, error: { code: -32601, message: 'unknown method' } });
}

async function bodyOf(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function resultOf(
  { method, params }: z.infer<typeof Message>,
  { list, call }: Functions,
): Promise<object | null> {
  if (method === 'ping') return {};
  if (method === 'initialize') {
    const asked = VERSIONS.find((version) => version === params.protocolVersion);
    return {
      protocolVersion: asked ?? VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'project', version: '1' },
    };
  }
  if (method === 'tools/list')
    return {
      tools: list.map(({ name, description, form, read_only }) => ({
        name,
        description,
        inputSchema: form,
        annotations: { readOnlyHint: read_only, destructiveHint: false, openWorldHint: false },
      })),
    };
  if (method !== 'tools/call') return null;
  const { data } = Call.safeParse(params);
  return { content: [{ type: 'text', text: await call(data?.name ?? '', data?.arguments) }] };
}
