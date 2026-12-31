import { PRODUCT, type RepoRef, RepoRefSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import { boundedFetch, HttpProblem, parseJson } from '../http.ts';
import { ensurePrivateDir, readPrivate, writePrivate } from '../state/files.ts';
import { withLock } from '../state/lock.ts';
import type { StatePaths } from '../state/paths.ts';
import { githubRepository, npmRepository } from './repository-url.ts';
import type { Ecosystem } from './types.ts';

/** Asks a public registry where a package says its source lives. One request per package, with nothing but its name. */

export const MAX_LOOKUPS = 25;
export const REGISTRY_HOST: Record<Ecosystem, string> = { npm: 'registry.npmjs.org', pypi: 'pypi.org' };
const FRESH_MS = 30 * 24 * 60 * 60 * 1000;

export interface PackageName {
  ecosystem: Ecosystem;
  name: string;
}
export type LookupResult = PackageName &
  ({ repository: RepoRef; why: null } | { repository: null; why: string });

const CacheSchema = z.object({
  version: z.literal(1),
  entries: z.record(
    z.string().max(230),
    z.object({ at: z.int(), repository: RepoRefSchema.nullable(), why: z.string().max(200).nullable() }),
  ),
});
type Cache = z.infer<typeof CacheSchema>;

const cacheKey = (item: PackageName): string => `${item.ecosystem}:${item.name}`;

export class LookupCache {
  readonly #paths: StatePaths;
  readonly #now: () => number;
  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  #load(): Cache {
    try {
      const text = readPrivate(this.#paths.lookups, 8 * 1024 * 1024);
      if (text !== null) return CacheSchema.parse(JSON.parse(text));
    } catch {
      // A damaged cache only costs new requests, and those need consent again.
    }
    return { version: 1, entries: {} };
  }

  get(item: PackageName): LookupResult | null {
    const { entries } = this.#load();
    const key = cacheKey(item);
    const hit = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (!hit || this.#now() - hit.at > FRESH_MS) return null;
    return hit.repository
      ? { ...item, repository: hit.repository, why: null }
      : { ...item, repository: null, why: hit.why ?? 'unknown' };
  }

  put(results: LookupResult[]): void {
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => {
      const cache = this.#load();
      for (const result of results)
        cache.entries[cacheKey(result)] = { at: this.#now(), repository: result.repository, why: result.why };
      writePrivate(this.#paths.lookups, `${JSON.stringify(cache)}\n`);
    });
  }

  /** Packages already known to come from a repository, for finding a dependency again without a request. */
  packagesOf(repo: RepoRef): PackageName[] {
    const wanted = `${repo.owner}/${repo.name}`.toLowerCase();
    return Object.entries(this.#load().entries)
      .filter(
        ([, hit]) =>
          hit.repository && `${hit.repository.owner}/${hit.repository.name}`.toLowerCase() === wanted,
      )
      .map(([key]) => {
        const at = key.indexOf(':');
        return { ecosystem: key.slice(0, at) as Ecosystem, name: key.slice(at + 1) };
      });
  }
}

const NpmSchema = z.object({
  repository: z
    .union([z.string(), z.object({ url: z.string() })])
    .nullish()
    .catch(null),
});
const PypiSchema = z.object({
  info: z.object({
    project_urls: z.record(z.string(), z.string().nullable()).nullish().catch(null),
    home_page: z.string().nullish().catch(null),
  }),
});

function fromNpm(data: unknown): RepoRef | null {
  const { repository } = NpmSchema.parse(data);
  if (!repository) return null;
  return typeof repository === 'string' ? npmRepository(repository) : githubRepository(repository.url);
}

/** Labels are free text, so prefer the ones that conventionally mean source code. */
function fromPypi(data: unknown): RepoRef | null {
  const { project_urls: urls, home_page: home } = PypiSchema.parse(data).info;
  const labelled = new Map(
    Object.entries(urls ?? {}).map(([label, url]) => [label.toLowerCase().replace(/[^a-z]/g, ''), url]),
  );
  for (const label of ['source', 'sourcecode', 'repository', 'code', 'github', 'homepage']) {
    const repo = githubRepository(labelled.get(label) ?? '');
    if (repo) return repo;
  }
  return githubRepository(home ?? '');
}

export async function lookupPackage(item: PackageName, fetcher: typeof fetch): Promise<LookupResult> {
  const name = encodeURIComponent(item.name);
  const url = new URL(
    item.ecosystem === 'npm'
      ? `https://registry.npmjs.org/${name}/latest`
      : `https://pypi.org/pypi/${name}/json`,
  );
  const none = (why: string): LookupResult => ({ ...item, repository: null, why });
  try {
    const answer = await boundedFetch(
      fetcher,
      url,
      // A generic client name, because registries ask for one. It is the same for everybody.
      { method: 'GET', headers: { accept: 'application/json', 'user-agent': PRODUCT.bin } },
      { timeoutMs: 15_000, maxBytes: 8 * 1024 * 1024 },
    );
    if (answer.status === 404) return none('the registry does not know this name');
    if (answer.status !== 200) throw new HttpProblem('unreachable', `the registry answered ${answer.status}`);
    const data = parseJson(answer.text);
    const repository = item.ecosystem === 'npm' ? fromNpm(data) : fromPypi(data);
    return repository
      ? { ...item, repository, why: null }
      : none('the registry entry does not name exactly one github.com repository');
  } catch (error) {
    if (error instanceof z.ZodError) return none('the registry answer has an unexpected form');
    throw error;
  }
}
