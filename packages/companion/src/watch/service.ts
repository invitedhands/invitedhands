import { PRODUCT } from '@invitedhands/protocol';
import { type BoundedResponse, boundedFetch, HttpProblem } from '../http.ts';

/** So many failures one after the other, and nothing more is asked in this round. */
const GIVE_UP = 4;
const USABLE = [200, 301, 304, 404];
/** "Too slow" and "too often" are about the service. Any other refusal is about this one name. */
const refusesOne = ({ status, headers }: BoundedResponse): boolean =>
  status >= 400 && status < 500 && status !== 408 && !isTooOften({ status, headers });
/** GitHub says it with 403 as well. */
const isTooOften = ({ status, headers }: Pick<BoundedResponse, 'status' | 'headers'>): boolean =>
  status === 429 ||
  (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')));

export interface Question {
  accept?: string;
  /** What we have already, so that the answer can be "nothing changed". */
  etag?: string | null;
  /** Sent as JSON. */
  body?: unknown;
  redirect?: 'manual';
}

/**
 * A place with public data. It gets no login, and no word about which projects are watched here.
 *
 * Null is no answer. `unreadable` is one: somebody put something there that is too large or no text. The difference
 * matters, because no answer never counts as switched off, and nobody may cause one on purpose.
 */
export class Service {
  questions = 0;
  /** What was read, unpacked. */
  letters = 0;
  #failed = 0;
  #too_often = false;
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  readonly #limits: { timeoutMs: number; maxBytes: number };

  constructor(origin: string, fetcher: typeof fetch, limits: { timeoutMs: number; maxBytes: number }) {
    this.#origin = origin;
    this.#fetch = fetcher;
    this.#limits = limits;
  }

  /**
   * For the next project. The failures so far can come from names that somebody chose for that, so there is one more try.
   * When we ask too often, there is none.
   */
  again(): void {
    if (!this.#too_often) this.#failed = Math.min(this.#failed, GIVE_UP - 1);
  }

  async ask(
    path: string,
    { accept = 'application/json', etag, body, redirect }: Question = {},
  ): Promise<BoundedResponse | 'unreadable' | null> {
    if (this.#failed >= GIVE_UP) return null;
    this.questions++;
    try {
      const answer = await boundedFetch(
        this.#fetch,
        new URL(path, this.#origin),
        {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            accept,
            'user-agent': PRODUCT.slug,
            ...(etag ? { 'if-none-match': etag } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(redirect ? { redirect } : {}),
        },
        this.#limits,
      );
      this.letters += answer.text.length;
      if (USABLE.includes(answer.status)) {
        this.#failed = 0;
        return answer;
      }
      if (isTooOften(answer)) {
        this.#too_often = true;
        this.#failed = GIVE_UP;
      } else if (!refusesOne(answer)) this.#failed++;
      return null;
    } catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      if (error.kind === 'too_large') this.letters += this.#limits.maxBytes;
      if (error.kind === 'too_large' || error.kind === 'not_json') return 'unreadable';
      this.#failed++;
      return null;
    }
  }
}

/** Some at a time, so that neither this computer nor the other side is busy with it. */
export async function inTurns<T, R>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await work(items[index]!);
      } catch (error) {
        // Otherwise the others would go on asking, with nobody waiting for it.
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
  return results;
}
