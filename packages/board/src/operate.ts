import { type AdminRequest, AdminRequestSchema, type DeviceKey, signRequest } from '@invitedhands/protocol';

/** Requests of the operator, as a person types them, and how they reach the board. */

/**
 * `revoke_owner login=somebody`, or the same as JSON. Words, because PowerShell takes the quotation marks out of JSON.
 */
export function requestFrom(words: readonly string[]): AdminRequest {
  const [first = '', ...rest] = words;
  const typed = first.startsWith('{')
    ? fromJson(words.join(' '))
    : { action: first, ...Object.fromEntries(rest.map(field)) };
  const { data } = AdminRequestSchema.safeParse(typed);
  if (!data)
    throw new Error(`The board knows no request "${words.join(' ')}". See packages/board/README.md.`);
  return data;
}

function fromJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function field(word: string): [string, unknown] {
  const [name = '', ...parts] = word.split('=');
  const value = parts.join('=');
  if (name === 'repository') {
    const [owner, project, ...more] = value.split('/');
    return [name, more.length > 0 ? value : { owner, name: project }];
  }
  return [name, value === 'true' || value === 'false' ? value === 'true' : value];
}

/** `origin` is the exact address of the board, because the signature holds for that one only. */
export async function askAsOperator(
  origin: string,
  key: DeviceKey,
  request: AdminRequest,
  send: typeof fetch = fetch,
): Promise<{ ok: boolean; text: string }> {
  const url = new URL('/v1/admin', origin);
  const body = JSON.stringify(request);
  const headers = await signRequest(key, 'POST', url, body, Date.now());
  const response = await send(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body,
    redirect: 'error',
  });
  return { ok: response.ok, text: await response.text() };
}
