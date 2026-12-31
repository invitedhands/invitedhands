import { PRODUCT } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Interpretation, Signal, SourceAdapter } from '../contract.ts';
import { checkShape, parseJson } from '../text.ts';

/** Bernstein's volunteer programme (github.com/sipyourdrink-ltd/bernstein): one manifest file, one issue label. */

const FILE = '.bernstein/volunteer.json';
const CLAIM = '<!-- bernstein:volunteer:claim -->';
const RESOLVED = '<!-- bernstein:volunteer:resolved -->';
const CLAIM_MS = 6 * 60 * 60_000;

/** Loose, like their own loader: a field that neither of us knows is kept there and ignored here. */
const ManifestSchema = z.looseObject({
  version: z.literal(1),
  gates: z.array(z.array(z.string()).min(1)).min(1),
  allowed_paths: z.array(z.string().max(200)).max(50).default([]),
  sandbox: z.enum(['microvm', 'container']),
  task_label: z.string().min(1).max(50).optional(),
  status: z.enum(['active', 'paused']).default('active'),
});

function interpret(text: string): Interpretation {
  const forbid = (what: string): Interpretation => ({ kind: 'forbids', reason: `${FILE} ${what}.` });
  const json = parseJson(text);
  const parsed = json.ok ? checkShape(ManifestSchema, json.value) : json;
  if (!parsed.ok) return forbid(`${parsed.problem}. Correct it, or delete it if you left that programme`);
  const manifest = parsed.value;
  if (manifest.status === 'paused')
    return forbid(
      'has status "paused", so the project accepts no volunteer work now. Set it to "active" to continue',
    );
  return {
    kind: 'restricts',
    // The paths apply to every volunteer patch. The gates are commands from a stranger's file: never run them.
    limits: manifest.allowed_paths.length > 0 ? { allowed_paths: manifest.allowed_paths } : {},
    conditions: [],
    invites: `${FILE} invites volunteers who submit Bernstein's own signed receipt with each change. See how to help there: ${PRODUCT.bin} discover --elsewhere`,
  };
}

export const bernstein: SourceAdapter = {
  id: 'bernstein',
  repo_files: [FILE],
  interpretRepository(files) {
    const text = files[FILE] ?? null;
    return text === null ? { kind: 'absent' } : interpret(text);
  },
  async reservation(ctx, target): Promise<Signal> {
    if (!target.marker_present) return { state: 'free' };
    const thread = await ctx.port.comments(target.repo, target.issue);
    if (!thread.ok)
      return { state: 'unknown', on_platform: true, reason: 'the issue comments could not be read' };
    const live = thread.value.items.some(
      ({ body, created_at: at }) =>
        body.includes(CLAIM) && !body.includes(RESOLVED) && ctx.now - at < CLAIM_MS,
    );
    if (live)
      return { state: 'held', reason: 'a Bernstein volunteer claimed this issue less than 6 hours ago' };
    return thread.value.complete
      ? { state: 'free' }
      : { state: 'unknown', on_platform: true, reason: 'this issue has more comments than we read' };
  },
};
