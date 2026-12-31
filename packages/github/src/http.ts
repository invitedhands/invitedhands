import { PRODUCT } from '@invitedhands/protocol';
import { UpstreamError } from './reader.ts';

export interface GitHubAccess {
  /** Read-only. Without it GitHub allows fewer requests, and none for GraphQL. */
  token?: (() => string | Promise<string>) | undefined;
  fetch?: typeof fetch | undefined;
  timeout_ms?: number | undefined;
}

/** When GitHub sends us away. In every answer it says when the hour is over, so that counts only once nothing is left. */
function waitAfter({ headers }: Response): number {
  const wait = Number(headers.get('retry-after'));
  const reset = Number(headers.get('x-ratelimit-reset')) - Date.now() / 1000;
  const used_up = headers.get('x-ratelimit-remaining') === '0' && reset > 0;
  return Math.min(3600, Math.ceil(wait > 0 ? wait : used_up ? reset : 300));
}

/** One request to GitHub. An outage and a refusal are an `UpstreamError`. What other answers mean, the caller knows. */
export async function askGitHub(
  address: string,
  { token, fetch: request = fetch, timeout_ms = 10_000 }: GitHubAccess,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
): Promise<Response> {
  let response: Response;
  try {
    const login = await token?.();
    response = await request(address, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout_ms),
      headers: {
        // GitHub refuses requests without one, and not every runtime adds its own.
        'user-agent': PRODUCT.slug,
        ...(login ? { authorization: `Bearer ${login}` } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new UpstreamError('GitHub could not be reached');
  }
  if (response.status === 403 || response.status === 429 || response.status >= 500)
    throw new UpstreamError(`GitHub refused the request (${response.status})`, waitAfter(response));
  return response;
}

export class TooLarge extends Error {}

/** Reads a response body as text and gives up once it is larger than expected. */
export async function readCapped(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new TooLarge('the answer is larger than expected');
    }
    text += decoder.decode(value, { stream: true });
  }
}
