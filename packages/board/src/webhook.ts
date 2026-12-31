import { RepoRefSchema, repoKey, utf8 } from '@invitedhands/protocol';
import { z } from 'zod';

/** GitHub webhook deliveries: authenticated, then reduced to "look at this repository, issue or pull request". */

interface Delivery {
  id: string;
  /** Of the body, which is all that it covers. */
  signature: string;
  /** Null for events that cannot affect any task. */
  target: { repo: string; issue: number | null; pull: number | null } | null;
}

const PayloadSchema = z.object({
  ref: z.string().optional(),
  repository: z.object({
    name: z.string(),
    owner: z.object({ login: z.string() }),
    default_branch: z.string().optional(),
  }),
  issue: z.object({ number: z.int().positive() }).optional(),
  pull_request: z.object({ number: z.int().positive() }).optional(),
});

/**
 * The name of the event is a header that nothing signs, so the body has to have the form of that event. Or a push could
 * pass as news about the whole project.
 */
function fits(event: string, { ref, issue, pull_request }: z.infer<typeof PayloadSchema>): boolean {
  const has = [ref !== undefined && 'ref', issue && 'issue', pull_request && 'pull_request'].filter(Boolean);
  const needs: Record<string, string> = { push: 'ref', issues: 'issue', pull_request: 'pull_request' };
  return has.join() === (needs[event] ?? '');
}

async function verifies(secret: string, header: string | null, body: Uint8Array): Promise<boolean> {
  const match = /^sha256=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const signature = Uint8Array.from(match[1]!.match(/../g)!, (pair) => Number.parseInt(pair, 16));
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), algorithm, false, ['verify']);
  // `verify` compares in constant time.
  return crypto.subtle.verify('HMAC', key, signature, body as Uint8Array<ArrayBuffer>);
}

export async function readDelivery(
  secret: string,
  headers: Headers,
  body: Uint8Array,
): Promise<Delivery | null> {
  const signature = headers.get('x-hub-signature-256') ?? '';
  if (!(await verifies(secret, signature, body))) return null;
  const id = headers.get('x-github-delivery') ?? '';
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return null;
  const event = headers.get('x-github-event') ?? '';
  if (!['issues', 'pull_request', 'push', 'repository', 'public'].includes(event))
    return { id, signature, target: null };
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { id, signature, target: null };
  }
  const payload = PayloadSchema.safeParse(data);
  if (!payload.success || !fits(event, payload.data)) return { id, signature, target: null };
  const { repository, issue, pull_request: pull } = payload.data;
  const ref = RepoRefSchema.safeParse({ owner: repository.owner.login, name: repository.name });
  if (!ref.success) return { id, signature, target: null };
  // Work is based on the default branch; other branches move all day.
  if (event === 'push' && payload.data.ref !== `refs/heads/${repository.default_branch}`)
    return { id, signature, target: null };
  return {
    id,
    signature,
    target: { repo: repoKey(ref.data), issue: issue?.number ?? null, pull: pull?.number ?? null },
  };
}
