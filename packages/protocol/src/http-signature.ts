import { sha256Bytes, toBase64, utf8 } from './canonical.ts';
import { type DeviceKey, deviceIdOf, signBytes, verifyBytes } from './keys.ts';

/**
 * A fixed profile of HTTP Message Signatures (RFC 9421) with Content-Digest (RFC 9530).
 * One label, one component list, one algorithm: there is nothing to negotiate and nothing to downgrade.
 */

const COMPONENTS = '("@method" "@authority" "@path" "@query" "content-digest")';
const INPUT =
  /^sig1=(\("@method" "@authority" "@path" "@query" "content-digest"\);created=(\d{10});nonce="([A-Za-z0-9_-]{22,64})";keyid="(dev_[0-9a-f]{40})";alg="ed25519")$/;

export const MAX_CLOCK_SKEW_S = 120;

interface SignedParts {
  deviceId: string;
  created: number;
  nonce: string;
}

async function contentDigest(body: Uint8Array): Promise<string> {
  return `sha-256=:${toBase64(await sha256Bytes(body))}:`;
}

function signatureBase(method: string, url: URL, digest: string, params: string): Uint8Array {
  return utf8.encode(
    [
      `"@method": ${method.toUpperCase()}`,
      `"@authority": ${url.host.toLowerCase()}`,
      `"@path": ${url.pathname}`,
      `"@query": ${url.search || '?'}`,
      `"content-digest": ${digest}`,
      `"@signature-params": ${params}`,
    ].join('\n'),
  );
}

export function randomToken(bytes = 16): string {
  return toBase64(crypto.getRandomValues(new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export async function signRequest(
  key: DeviceKey,
  method: string,
  url: URL,
  body: string,
  nowMs: number,
): Promise<Record<string, string>> {
  const digest = await contentDigest(utf8.encode(body));
  const params = `${COMPONENTS};created=${Math.floor(nowMs / 1000)};nonce="${randomToken()}";keyid="${key.deviceId}";alg="ed25519"`;
  const signature = await signBytes(key, signatureBase(method, url, digest, params));
  return {
    'content-digest': digest,
    'signature-input': `sig1=${params}`,
    signature: `sig1=:${signature}:`,
  };
}

/** Parses the claimed identity. Nothing in the result is trustworthy until `verifyRequest` returns true. */
export function readSignatureInput(headers: Headers): (SignedParts & { params: string }) | null {
  const match = INPUT.exec(headers.get('signature-input') ?? '');
  if (!match) return null;
  return { params: match[1]!, created: Number(match[2]), nonce: match[3]!, deviceId: match[4]! };
}

export async function verifyRequest(
  request: { method: string; url: URL; headers: Headers; body: Uint8Array },
  publicKey: string,
  nowMs: number,
): Promise<SignedParts | null> {
  const input = readSignatureInput(request.headers);
  const signature = /^sig1=:([A-Za-z0-9+/=]{88}):$/.exec(request.headers.get('signature') ?? '');
  if (!input || !signature) return null;
  if (Math.abs(nowMs / 1000 - input.created) > MAX_CLOCK_SKEW_S) return null;
  const digest = await contentDigest(request.body);
  if (request.headers.get('content-digest') !== digest) return null;
  const base = signatureBase(request.method, request.url, digest, input.params);
  if (!(await verifyBytes(publicKey, base, signature[1]!))) return null;
  // The name in the request is only a claim until it is the name of this key.
  if ((await deviceIdOf(publicKey)) !== input.deviceId) return null;
  return { deviceId: input.deviceId, created: input.created, nonce: input.nonce };
}
