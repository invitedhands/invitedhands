/** Canonical JSON (RFC 8785 for the value subset we accept) and SHA-256 digests over it. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function write(value: unknown, depth: number): string {
  if (depth > 32) throw new TypeError('canonical JSON: nesting too deep');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new TypeError('canonical JSON: lone surrogate');
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    // Integers only: no protocol field needs a fraction, and this removes float formatting as a risk.
    if (!Number.isSafeInteger(value)) throw new TypeError('canonical JSON: only safe integers are allowed');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => write(item, depth + 1)).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw new TypeError('canonical JSON: plain objects only');
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    // Default sort compares UTF-16 code units, which is what RFC 8785 requires.
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      parts.push(`${write(key, depth + 1)}:${write(record[key], depth + 1)}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new TypeError(`canonical JSON: unsupported type ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
  return write(value, 0);
}

export const utf8 = new TextEncoder();

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  const fast = (bytes as unknown as { toBase64?: () => string }).toBase64;
  if (fast) return fast.call(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

type FastBase64 = { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> };

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) throw new TypeError('invalid base64');
  // Workers allow 10 ms of CPU per request on the free plan; the native decoder is far cheaper where it exists.
  const fast = (Uint8Array as unknown as FastBase64).fromBase64;
  let bytes: Uint8Array<ArrayBuffer>;
  if (fast) bytes = fast.call(Uint8Array, text);
  else {
    const binary = atob(text);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  }
  // Reject non-canonical encodings so that one value has exactly one representation.
  if (toBase64(bytes) !== text) throw new TypeError('non-canonical base64');
  return bytes;
}

export async function sha256Bytes(data: Uint8Array | string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof data === 'string' ? utf8.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** `sha256:<hex>` over raw bytes or text. */
export async function sha256(data: Uint8Array | string): Promise<string> {
  return `sha256:${toHex(await sha256Bytes(data))}`;
}

/** `sha256:<hex>` over the canonical JSON form of a value. */
export async function digestOf(value: unknown): Promise<string> {
  return sha256(canonicalJson(value));
}

/** The SHA-1 object id Git gives a blob. Used only to match what Git itself reports, never as our own integrity check. */
export async function gitBlobId(content: string | Uint8Array): Promise<string> {
  const body = typeof content === 'string' ? utf8.encode(content) : content;
  const header = utf8.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(header.length + body.length);
  all.set(header);
  all.set(body, header.length);
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-1', all)));
}
