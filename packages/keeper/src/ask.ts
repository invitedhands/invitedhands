/** Reads one address. Whoever answers there is a stranger. */

export interface Net {
  fetch: typeof fetch;
  /** Waits so many milliseconds. */
  pause: (ms: number) => Promise<unknown>;
}

const TRIES = 3;
const PAUSE_MS = 10_000;
const PATIENCE_MS = 20_000;

/**
 * The beginning of what stands there, and an empty text when the address says that there is nothing. Null when nobody
 * could be asked, or the answer says neither, as when it sends elsewhere or wants us to wait. The two are different:
 * whoever takes a file away must not look like a bad connection, and a bad connection must accuse nobody.
 */
export async function textAt(url: string, most: number, { fetch, pause }: Net): Promise<string | null> {
  for (let tried = 1; tried <= TRIES; tried++) {
    try {
      const signal = AbortSignal.timeout(PATIENCE_MS);
      const response = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': 'record-keeper' },
      });
      if (response.status === 200) return await beginningOf(response, most);
      if (response.status === 404) return '';
    } catch {
      // Asked again.
    }
    if (tried < TRIES) await pause(tried * PAUSE_MS);
  }
  return null;
}

/** A little more than `most` can come, because the last part is taken whole. */
async function beginningOf(response: Response, most: number): Promise<string> {
  const reader = response.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (reader && size < most) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
  }
  await reader?.cancel();
  return Buffer.concat(parts).toString();
}
