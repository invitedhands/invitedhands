import { fromBase64, sha256Bytes, toBase64, toHex, utf8 } from './canonical.ts';

/** Ed25519 device keys and DSSE envelopes, using only WebCrypto. */

export interface DeviceKey {
  deviceId: string;
  /** base64 of the raw 32-byte public key */
  publicKey: string;
  privateKey: CryptoKey;
}

interface ExportedKey {
  publicKey: string;
  /** base64 PKCS#8 */
  privateKey: string;
}

export interface Envelope {
  payloadType: string;
  payload: string;
  signatures: { keyid: string; sig: string }[];
}

const ALG = { name: 'Ed25519' } as const;

/**
 * The points of small order, in every encoding, with the sign bit cleared. With such a key one signature fits every
 * message. OpenSSL refuses them; Cloudflare's runtime does not, so the same evidence would verify in one place only.
 */
const DEGENERATE: ReadonlySet<string> = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
]);

function rawPublicKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const raw = fromBase64(publicKey);
  if (raw.length !== 32) throw new TypeError('an Ed25519 public key is 32 bytes');
  const unsigned = raw.slice();
  unsigned[31]! &= 0x7f;
  if (DEGENERATE.has(toHex(unsigned))) throw new TypeError('this public key cannot identify anyone');
  return raw;
}

export async function deviceIdOf(publicKey: string): Promise<string> {
  return `dev_${toHex(await sha256Bytes(rawPublicKey(publicKey))).slice(0, 40)}`;
}

export async function generateKey(): Promise<{ key: DeviceKey; exported: ExportedKey }> {
  const pair = (await crypto.subtle.generateKey(ALG, true, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const privateKey = toBase64(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)));
  const exported = { publicKey, privateKey };
  return { key: await importKey(exported), exported };
}

export async function importKey(exported: ExportedKey): Promise<DeviceKey> {
  const privateKey = await crypto.subtle.importKey('pkcs8', fromBase64(exported.privateKey), ALG, false, [
    'sign',
  ]);
  return { deviceId: await deviceIdOf(exported.publicKey), publicKey: exported.publicKey, privateKey };
}

export async function signBytes(key: DeviceKey, data: Uint8Array): Promise<string> {
  return toBase64(
    new Uint8Array(await crypto.subtle.sign(ALG, key.privateKey, data as Uint8Array<ArrayBuffer>)),
  );
}

export async function verifyBytes(publicKey: string, data: Uint8Array, signature: string): Promise<boolean> {
  try {
    const sig = fromBase64(signature);
    if (sig.length !== 64) return false;
    const key = await crypto.subtle.importKey('raw', rawPublicKey(publicKey), ALG, false, ['verify']);
    return await crypto.subtle.verify(ALG, key, sig, data as Uint8Array<ArrayBuffer>);
  } catch {
    return false;
  }
}

/** DSSE pre-authentication encoding: binds the payload type so a signature cannot be reused for another type. */
function preAuthEncoding(payloadType: string, payload: Uint8Array): Uint8Array {
  const type = utf8.encode(payloadType);
  const head = utf8.encode(`DSSEv1 ${type.length} ${payloadType} ${payload.length} `);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
}

export async function signEnvelope(key: DeviceKey, payloadType: string, payload: string): Promise<Envelope> {
  const bytes = utf8.encode(payload);
  const sig = await signBytes(key, preAuthEncoding(payloadType, bytes));
  return { payloadType, payload: toBase64(bytes), signatures: [{ keyid: key.deviceId, sig }] };
}

/** Returns the exact signed text, or null. The caller must parse only the returned text. */
export async function openEnvelope(
  envelope: Envelope,
  payloadType: string,
  publicKey: string,
): Promise<string | null> {
  if (envelope.payloadType !== payloadType || envelope.signatures.length !== 1) return null;
  const signature = envelope.signatures[0]!;
  if (signature.keyid !== (await deviceIdOf(publicKey).catch(() => ''))) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(envelope.payload);
  } catch {
    return null;
  }
  if (!(await verifyBytes(publicKey, preAuthEncoding(payloadType, bytes), signature.sig))) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
