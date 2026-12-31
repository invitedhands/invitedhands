import {
  type Origin,
  OriginSchema,
  POLICY_PATH,
  PRODUCT,
  PROTOCOL_VERSION,
  sha256,
} from '@invitedhands/protocol';

/** Exactly which text allowed a task. The digest covers the text as read, so an edit that changes no setting shows too. */
export async function nativeOrigin(policyText: string): Promise<Origin> {
  return OriginSchema.parse({
    source: PRODUCT.slug,
    adapter_version: String(PROTOCOL_VERSION),
    external_id: null,
    external_url: null,
    authorization: { kind: 'policy_file', reference: POLICY_PATH, digest: await sha256(policyText) },
  });
}
