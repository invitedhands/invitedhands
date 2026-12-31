import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { type GitHubReader, GraphqlGitHub, PublicLists } from '@invitedhands/github';
import type { PublicIssuePort } from '@invitedhands/interop';
import { importKey } from '@invitedhands/protocol';
import { publicRecord, requireOrigin, settingsFrom } from './config.ts';
import { NO_LISTS } from './consent.ts';
import { createHandler, type HandlerOptions } from './http.ts';
import { nodeDriver } from './node-driver.ts';
import { OWN_VERSIONS, type OwnVersions } from './own-versions.ts';
import { localPort } from './port.ts';
import type { PublicRecord } from './record.ts';
import { type BoardConfig, BoardService } from './service.ts';
import { type BoardStore, openStore } from './store.ts';

/** The board on one computer: for development, for tests and for people who host it themselves. */

export interface NodeOptions {
  /** `origin` may be left out; it is then the local address the server ends up with. */
  config: Omit<BoardConfig, 'origin'> & { origin?: string };
  reader: GitHubReader;
  /**
   * Public issue lists of other platforms. Without them, work stops wherever a project uses a platform that needs one.
   */
  lists?: PublicIssuePort;
  /** See `own-versions.ts`. */
  versions?: OwnVersions | null;
  /** See `record.ts`. */
  record?: PublicRecord | null;
  /** A file, or ":memory:". */
  database: string;
  host?: string;
  port?: number;
  now?: () => number;
  log?: HandlerOptions['log'];
  onError?: (where: string, error: unknown) => void;
  /** How often deadlines and postponed decisions are handled. 0 turns the timer off. */
  maintenanceMs?: number;
  /** Take the client address from this header. Set it only behind a proxy of your own that always writes it. */
  addressHeader?: string;
}

export interface RunningBoard {
  origin: string;
  service: BoardService;
  store: BoardStore;
  close(): Promise<void>;
}

const NO_BODY = new Set(['GET', 'HEAD']);

/** Throws for what the standard `Request` does not allow, such as the method TRACE. */
function toRequest(message: IncomingMessage, origin: string): Request | null {
  const { method = 'GET', url = '' } = message;
  // Anything but a plain path could name another host.
  if (!/^\/(?!\/)/.test(url)) return null;
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2)
    headers.append(message.rawHeaders[i]!, message.rawHeaders[i + 1]!);
  const body = NO_BODY.has(method) ? null : (Readable.toWeb(message) as ReadableStream<Uint8Array>);
  return new Request(`${origin}${url}`, { method, headers, body, duplex: 'half' } as RequestInit);
}

async function reply(response: Response, out: ServerResponse): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  out.end(Buffer.from(await response.arrayBuffer()));
}

/** Listens before the board exists, because without a fixed address the port decides what the board is called. */
async function listen(
  { addressHeader, port = 0, host = '127.0.0.1' }: NodeOptions,
  answer: (message: IncomingMessage, address: string) => Promise<Response> | null,
): Promise<Server> {
  const server = createServer((message, out) => {
    const forwarded = addressHeader ? message.headers[addressHeader.toLowerCase()] : undefined;
    let response: Promise<Response> | null;
    try {
      response = answer(message, String(forwarded ?? message.socket.remoteAddress ?? 'unknown'));
    } catch {
      // Nobody we work with sends such a request, so it gets no answer. Uncaught, it would end the process.
      message.socket.destroy();
      return;
    }
    if (!response) {
      out.writeHead(400).end();
      return;
    }
    response
      .then((ready) => {
        // An unread upload would keep the connection busy.
        if (!message.complete) out.setHeader('connection', 'close');
        return reply(ready, out);
      })
      .catch(() => out.destroy());
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return server;
}

/** Returns how to stop it: after the round that is under way. */
function maintainEvery(
  every: number,
  service: BoardService,
  onError: NodeOptions['onError'],
): () => Promise<void> {
  let running: Promise<void> = Promise.resolve();
  if (every <= 0) return () => running;
  const timer = setInterval(() => {
    const both = service.maintain().then(() => service.lookAround());
    running = both.catch((error: unknown) => onError?.('maintain', error));
  }, every);
  timer.unref();
  return () => {
    clearInterval(timer);
    return running;
  };
}

export async function startBoard(options: NodeOptions): Promise<RunningBoard> {
  const { now, onError, log } = options;
  const driver = nodeDriver(options.database);
  const store = openStore(driver, now, { releases: options.config.simulated });
  const addresses = new WeakMap<Request, string>();
  let handle: ((request: Request) => Promise<Response>) | null = null;
  let origin = '';
  const server = await listen(options, (message, address) => {
    const request = handle && toRequest(message, origin);
    if (!request || !handle) return null;
    addresses.set(request, address);
    return handle(request);
  });
  const { port } = server.address() as AddressInfo;
  origin = requireOrigin(options.config.origin ?? `http://127.0.0.1:${port}`);
  const service = new BoardService({
    config: { ...options.config, origin },
    store: localPort(store),
    reader: options.reader,
    lists: options.lists ?? NO_LISTS,
    versions: options.versions ?? null,
    record: options.record ?? null,
    ...(now && { now }),
    ...(onError && { onError }),
  });
  handle = createHandler(service, {
    clientAddress: (request) => addresses.get(request) ?? null,
    ...(log && { log }),
    ...(now && { now }),
  });
  const stopMaintenance = maintainEvery(options.maintenanceMs ?? 5 * 60_000, service, onError);
  return {
    origin,
    service,
    store,
    async close() {
      const finished = stopMaintenance();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await finished;
      driver.close();
    },
  };
}

/** Reads a key file written by `keygen.ts`. */
export function readKeyFile(path: string) {
  const { publicKey, privateKey } = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  if (typeof publicKey !== 'string' || typeof privateKey !== 'string')
    throw new Error(`${path} is not a key file. Create one with keygen.ts.`);
  return importKey({ publicKey, privateKey });
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See packages/board/README.md.`);
  return value;
}

async function main(): Promise<void> {
  // The database names people, so other users of this computer cannot read it.
  process.umask(0o077);
  const { env } = process;
  const settings = await settingsFrom(env, [
    'BOARD_KEY_FILE',
    'BOARD_DATABASE',
    'BOARD_HOST',
    'BOARD_PORT',
    'BOARD_ADDRESS_HEADER',
  ]);
  const token = () => required('GITHUB_TOKEN');
  const running = await startBoard({
    config: {
      ...settings,
      key: await readKeyFile(required('BOARD_KEY_FILE')),
      ...(env.BOARD_ORIGIN ? { origin: env.BOARD_ORIGIN } : {}),
    },
    reader: new GraphqlGitHub({ token }),
    lists: new PublicLists({ token }),
    versions: OWN_VERSIONS,
    record: publicRecord(env.BOARD_RECORD_REPOSITORY ?? ''),
    database: required('BOARD_DATABASE'),
    host: env.BOARD_HOST || '127.0.0.1',
    port: Number(env.BOARD_PORT || 8787),
    ...(env.BOARD_ADDRESS_HEADER ? { addressHeader: env.BOARD_ADDRESS_HEADER } : {}),
    log: (entry) => entry.status >= 500 && console.error(JSON.stringify(entry)),
    onError: (where, error) => console.error(where, error instanceof Error ? error.name : 'unknown error'),
  });
  console.log(`Board ready at ${running.origin}${settings.simulated ? ' (simulated)' : ''}`);
  const stop = () => void running.close().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
