import { pathProblem } from '@invitedhands/protocol';
import type { Interpretation, RepositoryFacts, SourceAdapter, TextFiles } from './contract.ts';
import { FakePublicIssues } from './fake.ts';
import { PortCache } from './port.ts';

/**
 * Checks that a platform's adapter keeps the promises of the contract. Run it in your own test suite with real
 * samples of your files. It needs no network and no account.
 */

export interface Sample {
  name: string;
  files: Record<string, string>;
  /** Extra repository facts, such as topics. */
  repo?: Partial<RepositoryFacts>;
  expect: Interpretation['kind'];
}

export interface RuleResult {
  rule: string;
  ok: boolean;
  detail: string;
}

const REPO: RepositoryFacts = {
  owner: 'octo-org',
  name: 'example',
  is_public: true,
  is_archived: false,
  is_disabled: false,
  is_fork: false,
  accepts_outside_pull_requests: true,
  default_branch: 'main',
  head: 'a'.repeat(40),
  license_spdx: 'MIT',
  policy_text: null,
  topics: [],
};

/** None of these is a readable policy in any format. */
const HOSTILE_FILES: [string, string][] = [
  ['unreadable marker', '\u0000unreadable'],
  ['1 MB of one character', 'a'.repeat(1_000_000)],
  ['deep nesting', '['.repeat(5_000)],
  ['deep JSON nesting', `${'{"a":'.repeat(3_000)}1${'}'.repeat(3_000)}`],
  ['alias expansion', 'a: &a [x,x,x,x]\nb: &b [*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b]\nversion: 1\n'],
  ['custom tag', '!!js/function "return 1"\n'],
  ['prototype keys', '{"__proto__":{"enabled":true},"constructor":{"prototype":{"allowed":true}}}'],
  ['only separators', '---\n'.repeat(2_000)],
  ['wrong type', '[1, 2, 3]'],
  ['unknown version', '{"version": 999}'],
  ['spaces before a colon', `max_open_prs${' '.repeat(50_000)}x`],
];

/** CPU time, so that a busy machine does not fail an honest adapter. */
const cpuMs = (work: () => void): number => {
  const start = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};

function metadata({ id, repo_files: files }: SourceAdapter): string | null {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) return 'use lower-case letters, digits and hyphens for the id';
  if (files.length > 6 || files.some((path) => pathProblem(path) !== null)) return 'at most 6 safe paths';
  return null;
}

/** Freezing the input and blocking `fetch` turns a broken promise into an exception. */
function isolated(adapter: SourceAdapter, files: TextFiles, repo: RepositoryFacts): Interpretation {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('interpretRepository must not use the network');
  };
  try {
    return adapter.interpretRepository(Object.freeze({ ...files }), Object.freeze({ ...repo }));
  } finally {
    globalThis.fetch = original;
  }
}

function sentenceProblem(result: Interpretation): string | null {
  if (result.kind === 'forbids' && result.reason.length < 20)
    return 'say why, and what the maintainer can do';
  if (result.kind === 'restricts' && (result.invites?.length ?? 20) < 20)
    return 'say in a sentence whom the file invites';
  return null;
}

async function reading(
  adapter: SourceAdapter,
  add: (rule: string, problem: string | null) => void,
): Promise<void> {
  const now = 1_800_000_000_000;
  const target = { repo: { owner: 'octo-org', name: 'example' }, issue: 7, labels: [], marker_present: true };
  const port = new FakePublicIssues();
  const run = async (): Promise<string | null> => {
    const cache = new PortCache(port);
    const before = port.calls.length;
    const signal = await adapter.reservation?.({ port: cache.at(now), now }, target);
    const used = port.calls.length - before;
    if (used > 1) return `made ${used} requests for one check`;
    if (port.outage && used > 0 && signal?.state === 'free') return 'an outage was reported as free';
    await adapter.listLeads?.(cache.at(now));
    return null;
  };
  const attempt = async (rule: string): Promise<void> => {
    try {
      add(rule, await run());
    } catch (error) {
      add(rule, `threw ${String((error as Error).message).slice(0, 120)}`);
    }
  };
  await attempt('reads an empty queue');
  port.outage = 'offline';
  await attempt('an outage is unknown, never free');
}

/** Returns one result per rule. An adapter conforms when every result is ok. */
export async function checkAdapter(adapter: SourceAdapter, samples: Sample[] = []): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const add = (rule: string, problem: string | null): void => {
    results.push({ rule, ok: problem === null, detail: problem ?? 'ok' });
  };
  const guard = (rule: string, check: () => string | null): void => {
    try {
      add(rule, check());
    } catch (error) {
      add(rule, `threw ${String((error as Error).message).slice(0, 120)}`);
    }
  };

  add('id and files', metadata(adapter));
  const absent = Object.fromEntries(adapter.repo_files.map((path) => [path, null]));
  guard('no file means absent', () => {
    const { kind } = isolated(adapter, absent, REPO);
    return kind === 'absent' ? null : `returned ${kind}`;
  });
  for (const path of adapter.repo_files) {
    for (const [name, text] of HOSTILE_FILES) {
      guard(`${path}: ${name}`, () => {
        let result: Interpretation | null = null;
        const spent = cpuMs(() => {
          result = isolated(adapter, { ...absent, [path]: text }, REPO);
        });
        const found = result as Interpretation | null;
        if (spent > 500) return `used ${Math.round(spent)} ms of CPU`;
        if (found?.kind === 'absent') return 'a file that cannot be read was treated as absent';
        if (found?.kind === 'restricts' && found.conditions.length === 0 && text.includes('\u0000'))
          return 'a file that no software could read stopped nothing and asked nobody';
        return found && sentenceProblem(found);
      });
    }
  }
  for (const sample of samples) {
    guard(`sample: ${sample.name}`, () => {
      const files = { ...absent, ...sample.files };
      const repo = { ...REPO, ...sample.repo };
      const result = isolated(adapter, files, repo);
      if (JSON.stringify(result) !== JSON.stringify(isolated(adapter, files, repo))) return 'two runs differ';
      if (result.kind !== sample.expect) return `expected ${sample.expect}, got ${result.kind}`;
      return sentenceProblem(result);
    });
  }
  if (adapter.reservation || adapter.listLeads) await reading(adapter, add);
  return results;
}
