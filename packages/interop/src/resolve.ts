import { digestOf, type Origin, type Policy, type PolicyResult } from '@invitedhands/protocol';
import type {
  Interpretation,
  RepositoryFacts,
  SourceAdapter,
  SourcedCondition,
  TextFiles,
} from './contract.ts';
import { tighten } from './limits.ts';
import { nativeOrigin } from './provenance.ts';
import { ADAPTERS, markerPresent } from './registry.ts';

/** Turns every policy file in a repository into one answer. The strictest rule wins, and doubt means no. */

export type Consent =
  | {
      status: 'authorized';
      /** The effective policy: use this, never the native one, for the task, its digest and every later check. */
      policy: Policy;
      digest: string;
      origin: Origin;
      conditions: SourcedCondition[];
    }
  /** Agents of another format or platform are invited here, and we are not. */
  | { status: 'lead_only'; reason: string }
  | { status: 'refused'; reasons: { source: string; reason: string }[] }
  | { status: 'none' };

interface Read {
  adapter: SourceAdapter;
  result: Interpretation;
}

function interpret(adapter: SourceAdapter, files: TextFiles, repo: RepositoryFacts): Interpretation {
  try {
    return adapter.interpretRepository(files, repo);
  } catch {
    // Only a file that is there can stop work. A broken adapter must not block every repository.
    if (!markerPresent(adapter, files)) return { kind: 'absent' };
    return { kind: 'forbids', reason: `The ${adapter.id} policy could not be understood.` };
  }
}

/**
 * `files` must hold every path from `repositoryFiles()`, with null for a file that does not exist. `native` is
 * `parsePolicy(repo.policy_text)`, and only that one gives permission. Call it at intake, before each lease and again right
 * before release.
 */
export async function resolveConsent(
  files: TextFiles,
  repo: RepositoryFacts,
  native: PolicyResult,
  adapters: readonly SourceAdapter[] = ADAPTERS,
): Promise<Consent> {
  // Only a policy of our own that is valid can name guidelines, whatever the caller handed over.
  const facts = { ...repo, guidelines: native.ok ? native.policy.guidelines : [] };
  const reads: Read[] = adapters.map((adapter) => ({ adapter, result: interpret(adapter, files, facts) }));
  const reasons = [...unread(files, adapters), ...bans(reads), ...ownProblem(native)];
  if (reasons.length > 0) return { status: 'refused', reasons };
  if (!native.ok) {
    const [reason] = reads.flatMap(({ result }) => (result.kind === 'restricts' && result.invites) || []);
    return reason ? { status: 'lead_only', reason } : { status: 'none' };
  }

  const conditions: SourcedCondition[] = [];
  let policy = native.policy;
  for (const { adapter, result } of reads) {
    if (result.kind !== 'restricts') continue;
    const tightened = tighten(policy, result.limits);
    if (tightened.policy === null) {
      const file = adapter.repo_files.find((path) => (files[path] ?? null) !== null) ?? adapter.id;
      const reason = `${file} and our policy file do not fit together: ${tightened.problem}. Change one of them.`;
      return { status: 'refused', reasons: [{ source: adapter.id, reason }] };
    }
    policy = tightened.policy;
    conditions.push(...result.conditions.map((condition) => ({ ...condition, source: adapter.id })));
  }
  if (repo.policy_text === null) throw new TypeError('a parsed policy needs the policy_text it came from');
  const origin = await nativeOrigin(repo.policy_text);
  return { status: 'authorized', policy, digest: await digestOf(policy), origin, conditions };
}

type Reasons = Extract<Consent, { status: 'refused' }>['reasons'];

const unread = (files: TextFiles, adapters: readonly SourceAdapter[]): Reasons =>
  adapters.flatMap(({ id: source, repo_files: paths }) =>
    paths
      .filter((path) => files[path] === undefined)
      .map((path) => ({ source, reason: `${path} was not read, so it may hold a ban.` })),
  );

const bans = (reads: readonly Read[]): Reasons =>
  reads.flatMap(({ adapter, result }) =>
    result.kind === 'forbids' ? [{ source: adapter.id, reason: result.reason }] : [],
  );

/** A policy of our own that is broken or switched off is a decision, so no other file is asked for permission. */
function ownProblem(native: PolicyResult): Reasons {
  if (!native.ok && native.reason !== 'missing') {
    const reason = `Our policy file has a problem: ${native.problems[0] ?? native.reason}`;
    return [{ source: 'native', reason }];
  }
  if (native.ok && !native.policy.enabled)
    return [{ source: 'native', reason: 'Our policy file has enabled: false.' }];
  return [];
}

/** For `checkFreshness`, which expects a policy result. Anything but `authorized` stops the task. */
export function asPolicyResult(consent: Consent): PolicyResult {
  if (consent.status === 'authorized') return { ok: true, policy: consent.policy, digest: consent.digest };
  if (consent.status === 'refused')
    return { ok: false, reason: 'invalid_policy', problems: consent.reasons.map(({ reason }) => reason) };
  return {
    ok: false,
    reason: 'missing',
    problems: [consent.status === 'lead_only' ? consent.reason : 'no policy file'],
  };
}
