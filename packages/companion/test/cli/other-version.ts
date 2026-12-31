import {
  type Evidence,
  evidenceDigest,
  openCertificate,
  openRelease,
  type Release,
  type ReleaseResponse,
  signCertificate,
  signRelease,
} from '@invitedhands/protocol';
import type { World } from './helpers.ts';

/**
 * A board of another version than this program, or one that lies: it signs whatever it wants. `sent` is the last file
 * with the evidence that it gave out.
 */
export function otherBoard(
  world: World,
  ask: typeof fetch,
  change: { evidence?: (evidence: Evidence) => void; release?: (release: Release) => Partial<Release> },
): { fetch: typeof fetch; sent: () => Evidence | null } {
  const { key } = world.config;
  const digests = new Map<string, string>();
  let sent: Evidence | null = null;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const answer = await ask(input, init);
    const { pathname } = new URL(String(input instanceof Request ? input.url : input));
    if (!answer.ok) return answer;
    if (pathname.startsWith('/v1/evidence/')) {
      const evidence = (await answer.json()) as Evidence;
      const before = await evidenceDigest(evidence);
      change.evidence?.(evidence);
      const evidence_digest = await evidenceDigest(evidence);
      digests.set(before, evidence_digest);
      const certificate = (await openCertificate(evidence.certificate, key.publicKey))!;
      evidence.certificate = await signCertificate(key, { ...certificate, evidence_digest });
      sent = evidence;
      return Response.json(evidence);
    }
    if (!/^\/v1\/tasks\/[^/]+\/release$/.test(pathname)) return answer;
    const given = (await answer.json()) as ReleaseResponse;
    const release = (await openRelease(given.authorization, key.publicKey, world.now))!;
    const evidence_digest = digests.get(release.evidence_digest) ?? release.evidence_digest;
    const other = { ...release, evidence_digest, ...change.release?.(release) };
    return Response.json({ ...given, authorization: await signRelease(key, other) });
  };
  return { fetch, sent: () => sent };
}
