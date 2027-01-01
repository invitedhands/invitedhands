import { UpstreamError } from '@invitedhands/github';
import {
  ApiError,
  ERROR_CODES,
  type ErrorCode,
  PLATFORM_LIMITS,
  readSignatureInput,
  type Said,
  say,
  sentenceOf,
} from '@invitedhands/protocol';
import { BODY_LIMITS, LIMITS, MINUTE } from './limits.ts';
import type { Caller, Stranger } from './rows.ts';
import * as answering from './service/answering.ts';
import * as asking from './service/asking.ts';
import { type Board, RawJson, type SignedRequest } from './service/board.ts';
import * as claiming from './service/claiming.ts';
import * as deciding from './service/deciding.ts';
import * as handingIn from './service/handing-in.ts';
import * as opening from './service/opening.ts';
import * as operator from './service/operator.ts';
import * as people from './service/people.ts';
import * as projects from './service/projects.ts';
import * as reading from './service/reading.ts';
import * as recording from './service/recording.ts';
import * as releasing from './service/releasing.ts';
import * as versions from './service/versions.ts';
import type { BoardService } from './service.ts';
import { unreadable } from './slow-policies.ts';

/** The HTTP surface: exact routes, bounded bodies, strict JSON and answers that say nothing about the inside. */

export interface LogEntry {
  route: string;
  status: number;
  ms: number;
  /** Class of an unexpected failure and where it happened. Never its message, which could quote a request. */
  error?: string;
}

export interface HandlerOptions {
  /** Network address of the client, used only to count requests in memory. */
  clientAddress?: (request: Request) => string | null;
  log?: (entry: LogEntry) => void;
  now?: () => number;
  /** Requests per minute and address that need no enrolled device. */
  anonymousPerMinute?: number;
}

type Handler = (request: Request) => Promise<Response>;

interface Call {
  board: Board;
  signed: SignedRequest;
  /** The verified device or operator. Only set on routes that require one. */
  caller: Caller;
  /** Of whoever asks. Only for counting, in memory. */
  address: string;
  /** Who asks, on routes that need no signature. */
  who: Caller | Stranger;
  /** The value captured from the path, on routes with an `:id`. */
  id: string;
  /** All values captured from the path. */
  path: Record<string, string>;
  json: () => unknown;
}

interface Route {
  method: 'GET' | 'POST' | 'DELETE';
  /** A word after a colon stands for one segment. See `SEGMENTS`. */
  path: string;
  /** `any`: a signature is checked when there is one, and without one the address counts. */
  auth: 'none' | 'any' | 'device' | 'operator';
  limit?: number;
  cache?: string;
  /** Readable by pages on other sites. */
  open?: boolean;
  run: (call: Call) => Promise<unknown>;
}

const SEGMENTS: Record<string, string> = {
  id: '[A-Za-z0-9:_-]{1,100}',
  owner: '[A-Za-z0-9-]{1,39}',
  name: '[A-Za-z0-9._-]{1,100}',
  number: '[1-9][0-9]{0,9}',
  commit: '[0-9a-f]{40}',
};

export const ROUTES: readonly Route[] = [
  { method: 'GET', path: '/v1/info', auth: 'none', run: ({ board }) => reading.info(board) },
  {
    method: 'GET',
    path: '/v1/versions',
    auth: 'none',
    cache: 'public, max-age=600',
    run: ({ board }) => versions.versions(board),
  },
  {
    method: 'POST',
    path: '/v1/versions',
    auth: 'none',
    run: ({ board, json }) => versions.addVersions(board, json()),
  },
  {
    method: 'GET',
    path: '/v1/record',
    auth: 'none',
    cache: 'public, max-age=60',
    run: ({ board, signed }) => recording.recordLines(board, signed.url.searchParams.get('after')),
  },
  {
    method: 'POST',
    path: '/v1/record/entry',
    auth: 'device',
    run: ({ board, caller, json }) => recording.recordEntry(board, caller, json()),
  },
  {
    method: 'GET',
    path: '/v1/record/entry',
    auth: 'none',
    cache: 'public, max-age=60',
    run: ({ board, signed: { url } }) =>
      recording.finishedEntry(board, url.searchParams.get('of'), url.searchParams.get('day')),
  },
  {
    method: 'GET',
    path: '/v1/repositories',
    auth: 'none',
    cache: 'public, max-age=60',
    run: ({ board }) => reading.repositories(board),
  },
  {
    method: 'POST',
    path: '/v1/repositories',
    auth: 'any',
    run: ({ board, who, json }) => projects.registerRepository(board, who, json()),
  },
  {
    method: 'POST',
    path: '/v1/devices',
    auth: 'none',
    run: ({ board, signed, address, json }) => people.enroll(board, signed, json(), { address }),
  },
  {
    method: 'GET',
    path: '/v1/devices/me',
    auth: 'device',
    run: ({ board, caller }) => people.exportDevice(board, caller),
  },
  {
    method: 'DELETE',
    path: '/v1/devices/me',
    auth: 'device',
    run: ({ board, caller }) => people.removeDevice(board, caller, false),
  },
  {
    method: 'DELETE',
    path: '/v1/devices',
    auth: 'device',
    run: ({ board, caller }) => people.removeDevice(board, caller, true),
  },
  {
    method: 'POST',
    path: '/v1/claims',
    auth: 'device',
    run: ({ board, caller, json }) => claiming.claim(board, caller, json()),
  },
  {
    method: 'POST',
    path: '/v1/leases/:id/renew',
    auth: 'device',
    run: ({ board, caller, id, json }) => handingIn.renew(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/leases/:id/release',
    auth: 'device',
    run: ({ board, caller, id, json }) => handingIn.releaseLease(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/leases/:id/candidate',
    auth: 'device',
    limit: PLATFORM_LIMITS.requestBytes,
    run: ({ board, caller, id, json }) => handingIn.candidate(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/leases/:id/attestation',
    auth: 'device',
    limit: BODY_LIMITS.attestation,
    run: ({ board, caller, id, json }) => handingIn.attest(board, caller, id, json()),
  },
  {
    method: 'GET',
    path: '/v1/tasks/:id',
    auth: 'device',
    run: ({ board, caller, id }) => deciding.taskStatus(board, caller, id),
  },
  {
    method: 'POST',
    path: '/v1/tasks/:id/release',
    auth: 'device',
    run: ({ board, caller, id, json }) => releasing.release(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/tasks/:id/submitted',
    auth: 'device',
    run: ({ board, caller, id, json }) => releasing.submitted(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/tasks/:id/not-sent',
    auth: 'device',
    run: ({ board, caller, id, json }) => opening.notSent(board, caller, id, json()),
  },
  {
    method: 'POST',
    path: '/v1/openings',
    auth: 'device',
    run: ({ board, caller, json }) => opening.claim(board, caller, json()),
  },
  {
    method: 'GET',
    path: '/v1/evidence/:id',
    auth: 'none',
    // Short, because a revoked reviewer has to turn a code invalid soon.
    cache: 'public, max-age=300',
    open: true,
    run: ({ board, id, signed }) => reading.evidence(board, id, signed),
  },
  {
    method: 'GET',
    path: '/v1/checks/:owner/:name/:number/:commit',
    auth: 'none',
    cache: 'public, max-age=300',
    open: true,
    run: ({ board, path: { owner, name, number, commit } }) =>
      reading.report(board, { owner: owner!, name: name!, number: Number(number), commit: commit! }),
  },
  {
    method: 'GET',
    path: '/v1/repos/:owner/:name/results',
    auth: 'none',
    cache: 'public, max-age=60',
    open: true,
    run: ({ board, path: { owner, name }, signed }) =>
      reading.results(board, { owner: owner!, name: name! }, signed.url.searchParams.get('cursor')),
  },
  {
    method: 'GET',
    path: '/v1/repos/:owner/:name/previews/:number',
    auth: 'none',
    cache: 'public, max-age=60',
    open: true,
    run: ({ board, path: { owner, name, number } }) =>
      reading.preview(board, { owner: owner!, name: name!, issue: Number(number) }),
  },
  {
    method: 'GET',
    path: '/v1/repos/:owner/:name/plans/:number',
    auth: 'none',
    cache: 'public, max-age=60',
    open: true,
    run: ({ board, path: { owner, name, number } }) =>
      reading.plan(board, { owner: owner!, name: name!, issue: Number(number) }),
  },
  {
    method: 'GET',
    path: '/v1/repos/:owner/:name/private',
    auth: 'device',
    run: ({ board, caller, path: { owner, name } }) =>
      reading.privateNotes(board, caller, { owner: owner!, name: name! }),
  },
  {
    method: 'POST',
    path: '/v1/repos/:owner/:name/answers',
    auth: 'device',
    run: ({ board, caller, path: { owner, name }, json }) =>
      answering.answer(board, caller, { owner: owner!, name: name! }, json()),
  },
  {
    method: 'GET',
    path: '/v1/repos/:owner/:name/changes/:number',
    auth: 'device',
    run: ({ board, caller, path: { owner, name, number } }) =>
      answering.unfinished(board, caller, { owner: owner!, name: name!, issue: Number(number) }),
  },
  {
    method: 'POST',
    path: '/v1/admin',
    auth: 'operator',
    run: ({ board, caller, json }) => operator.admin(board, caller, json()),
  },
  {
    method: 'POST',
    path: '/v1/webhooks/github',
    auth: 'none',
    limit: PLATFORM_LIMITS.requestBytes,
    run: ({ board, signed }) => operator.webhook(board, signed),
  },
];

/** On routes that need no signature. */
const NOBODY: Caller = { device_id: '', nonce: '', created: 0 };

const MATCHERS = ROUTES.map((route) => ({
  route,
  pattern: new RegExp(`^${route.path.replace(/:(\w+)/g, (_, name) => `(?<${name}>${SEGMENTS[name]})`)}$`),
}));

const HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

/** Stops reading as soon as the limit is passed, whatever the length header promised. */
async function readBody(request: Request, limit: number): Promise<Uint8Array> {
  const tooLarge = (): ApiError => new ApiError('too_large', say('too_large'));
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0]!;
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

function parseBody(headers: Headers, body: Uint8Array): unknown {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers.get('content-type') ?? ''))
    throw new ApiError(
      'bad_request',
      say('request_not_accepted'),
      'The content type has to be application/json.',
    );
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body));
  } catch {
    throw new ApiError('bad_request', say('request_not_accepted'), 'The body is not valid JSON.');
  }
}

/** One IPv6 customer usually controls a whole /64, so that is what counts as one address. */
function addressKey(address: string | null): string {
  if (!address) return 'unknown';
  if (!address.includes(':')) return address;
  const groups = ipv6Groups(address);
  if (!groups) return address;
  // An IPv4 address written as IPv6. Its /64 would be one and the same for all of them.
  if (groups.slice(0, 6).join() === '0,0,0,0,0,65535')
    return groups
      .slice(6)
      .flatMap((group) => [group >> 8, group & 0xff])
      .join('.');
  return groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':');
}

/** The eight numbers of an IPv6 address, however it was written. */
function ipv6Groups(address: string): number[] | null {
  let host: string;
  try {
    // Writes every address the same way, except that a run of zeros stays left out as `::`.
    host = new URL(`http://[${address.replace(/%.*$/, '')}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head, tail] = host.split('::').map((part) => (part ? part.split(':') : []));
  const zeros = tail ? Array<string>(8 - head!.length - tail.length).fill('0') : [];
  return [...head!, ...zeros, ...(tail ?? [])].map((group) => Number.parseInt(group, 16));
}

function whereOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const frame = /\n[ \t]+at .*?([\w.-]+:\d+):\d+\)?/.exec(error.stack ?? '')?.[1] ?? 'unknown';
  return `${error.name} at ${frame}`;
}

interface Told {
  headers?: Record<string, string>;
  status?: number;
  message?: string;
}

/** The program shows the sentence for the code. `message` is for people who ask by hand. */
function refusal(code: ErrorCode | 'internal', said: Said, told: Told = {}): Response {
  const {
    headers,
    status = code === 'internal' ? 500 : ERROR_CODES[code],
    message = sentenceOf(said),
  } = told;
  return new Response(JSON.stringify({ error: { code, ...said, message } }), {
    status,
    headers: { ...HEADERS, ...headers },
  });
}

/** For what we expect. Everything else goes on, and says nothing about the inside. */
function refusalFor(error: unknown, headers: Record<string, string>): Response {
  if (error instanceof ApiError) {
    const { code, said, message } = error;
    const wait: Record<string, string> = code === 'rate_limited' ? { 'retry-after': '60' } : {};
    return refusal(code, said, { headers: { ...headers, ...wait }, message });
  }
  if (error instanceof UpstreamError)
    return refusal('upstream_unavailable', unreadable(error), {
      headers: { ...headers, 'retry-after': String(error.retry_after_s) },
    });
  throw error;
}

/** The route for this address, or the answer when there is none. */
function routeFor(method: string, path: string): { route: Route; path: Record<string, string> } | Response {
  const matches = MATCHERS.filter(({ pattern }) => pattern.test(path));
  if (matches.length === 0) return refusal('not_found', say('unknown_address'));
  const match = matches.find(({ route }) => route.method === method);
  if (match) return { route: match.route, path: { ...match.pattern.exec(path)!.groups } };
  const allow = matches.map(({ route }) => route.method).join(', ');
  return refusal('bad_request', say('unknown_address'), { headers: { allow }, status: 405 });
}

export function createHandler({ board }: BoardService, options: HandlerOptions = {}): Handler {
  const now = options.now ?? Date.now;
  const anonymous = board.limiters.make(options.anonymousPerMinute ?? 120, MINUTE);
  const rejected = board.limiters.make(30, MINUTE);
  // Signed requests of one address that are not known to be good. As many as one device may make.
  const attempts = board.limiters.make(LIMITS.requestsPerMinute, MINUTE);
  // By device, and counted before a body is looked at: the store only counts what gets as far as to it.
  const devices = board.limiters.make(LIMITS.requestsPerMinute, MINUTE);
  const tooMany = (): ApiError => new ApiError('rate_limited', say('wait_one_minute'));

  const serve = async (
    { route, path }: { route: Route; path: Record<string, string> },
    request: Request,
    url: URL,
    address: string,
  ): Promise<Response> => {
    const signs = ['signature', 'signature-input'].some((name) => request.headers.has(name));
    const open = route.auth === 'none' || (route.auth === 'any' && !signs);
    if (open ? !anonymous.take(address, now()) : !rejected.fits(address, now(), 1)) throw tooMany();
    // Counted now and given back after a good signature, so that requests at the same time cannot all pass.
    const arrived = now();
    if (!open && !attempts.take(address, arrived)) throw tooMany();
    const giveBack = (): void => {
      // A new minute has forgotten it already.
      if (!open && Math.floor(now() / MINUTE) === Math.floor(arrived / MINUTE))
        attempts.add(address, arrived, -1);
    };
    const refused = (): void => {
      if (!open && !rejected.take(address, now())) throw tooMany();
    };
    const counted = !open && route.auth !== 'operator';
    // Only looks: before the signature is checked, anybody could claim to be this device.
    const claimed = counted ? readSignatureInput(request.headers)?.deviceId : undefined;
    if (claimed && !devices.fits(claimed, now(), 1)) {
      giveBack();
      throw tooMany();
    }
    const body = await readBody(request, route.limit ?? BODY_LIMITS.small).catch((error: unknown) => {
      refused();
      throw error;
    });
    const signed: SignedRequest = { method: request.method, url, headers: request.headers, body };
    const authenticate = route.auth === 'operator' ? asking.authenticateOperator : asking.authenticate;
    const caller = open
      ? NOBODY
      : await authenticate(board, signed).catch((error: unknown) => {
          // A failure of our own is not held against whoever asks.
          if (error instanceof ApiError) refused();
          else giveBack();
          throw error;
        });
    giveBack();
    if (counted && !devices.take(caller.device_id, now())) throw tooMany();
    const result = await route.run({
      board,
      signed,
      caller,
      address,
      who: open ? { address } : caller,
      id: path.id ?? '',
      path,
      json: () => parseBody(request.headers, body),
    });
    // What a device gets for its signature is not for everybody.
    const cache = (!request.headers.has('signature') && route.cache) || HEADERS['cache-control']!;
    return new Response(result instanceof RawJson ? result.text : JSON.stringify(result), {
      status: 200,
      headers: { ...HEADERS, 'cache-control': cache, ...openHeaders(route) },
    });
  };

  return async (request) => {
    const started = performance.now();
    let label = 'unknown';
    let failure: string | undefined;
    let response: Response;
    try {
      const { pathname, search } = new URL(request.url);
      const found = routeFor(request.method, pathname.replaceAll(/%3a/gi, ':'));
      const address = addressKey(options.clientAddress?.(request) ?? null);
      // What leads nowhere costs a request as well.
      if (found instanceof Response)
        response = anonymous.take(address, now()) ? found : refusalFor(tooMany(), {});
      else {
        label = `${found.route.method} ${found.route.path}`;
        // Signatures cover the public address. A Host header must not be able to choose another one.
        const url = new URL(`${board.config.origin}${pathname}${search}`);
        response = await serve(found, request, url, address).catch((error: unknown) =>
          refusalFor(error, openHeaders(found.route)),
        );
      }
    } catch (error) {
      failure = whereOf(error);
      response = refusal('internal', say('service_failed'));
    }
    options.log?.({
      route: label,
      status: response.status,
      ms: Math.round(performance.now() - started),
      ...(failure ? { error: failure } : {}),
    });
    return response;
  };
}

function openHeaders(route: Route): Record<string, string> {
  return route.open
    ? { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' }
    : {};
}
