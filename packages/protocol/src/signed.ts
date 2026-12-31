import type { z } from 'zod';
import { canonicalJson } from './canonical.ts';
import { type Envelope, openEnvelope } from './keys.ts';

/**
 * Whether this key signed it in a form that did not exist yet when this program was made. `open` could not read it.
 * Projects keep one version of our check for years, and it must not call something newer a forgery.
 */
export async function isNewerForm(
  envelope: Envelope,
  payloadType: string,
  publicKey: string,
  open: (envelope: Envelope, publicKey: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    return (
      (await openEnvelope(envelope, payloadType, publicKey)) !== null &&
      (await open(envelope, publicKey)) === null
    );
  } catch {
    return false;
  }
}

/**
 * Verifies the signature, then the shape, then that the text is the one canonical spelling of its content. Null
 * means "treat as absent". Nothing in a signed document can make this throw.
 */
export async function openSigned<T>(
  schema: z.ZodType<T>,
  envelope: Envelope,
  payloadType: string,
  publicKey: string,
): Promise<T | null> {
  try {
    const text = await openEnvelope(envelope, payloadType, publicKey);
    if (text === null) return null;
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success && canonicalJson(parsed.data) === text ? parsed.data : null;
  } catch {
    return null;
  }
}
