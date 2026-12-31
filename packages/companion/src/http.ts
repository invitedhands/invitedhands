/** Bounded HTTP reads, shared by everything that asks another computer. */

export class HttpProblem extends Error {
  readonly kind: 'unreachable' | 'timeout' | 'too_large' | 'not_json';
  constructor(kind: HttpProblem['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

export async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body?.cancel();
    throw new HttpProblem('too_large', 'the answer is too large');
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    // Leaving the loop cancels the stream, so nothing beyond the cap is downloaded.
    if (size > maxBytes) throw new HttpProblem('too_large', 'the answer is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export interface BoundedResponse {
  status: number;
  headers: Headers;
  text: string;
}

export async function boundedFetch(
  fetcher: typeof fetch,
  url: URL,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    /** The answer says where something is now, and the caller decides whether to go there. */
    redirect?: 'manual';
  },
  limits: { timeoutMs: number; maxBytes: number },
): Promise<BoundedResponse> {
  try {
    const response = await fetcher(url, {
      method: init.method,
      headers: init.headers,
      // A redirect could carry a signed request or a package name to a host nobody agreed to.
      redirect: init.redirect ?? 'error',
      signal: AbortSignal.timeout(limits.timeoutMs),
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const body = await readCapped(response, limits.maxBytes);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
    return { status: response.status, headers: response.headers, text };
  } catch (error) {
    if (error instanceof HttpProblem) throw error;
    if ((error as Error).name === 'TimeoutError') throw new HttpProblem('timeout', 'no answer in time');
    if (error instanceof TypeError && /decod|encoded/i.test(error.message)) {
      throw new HttpProblem('not_json', 'the answer is not valid text');
    }
    throw new HttpProblem('unreachable', 'no connection, or something on the way leads elsewhere');
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpProblem('not_json', 'the answer is not JSON');
  }
}
