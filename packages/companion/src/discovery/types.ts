export type Ecosystem = 'npm' | 'pypi';

/**
 * `direct`: declared here and found in the lockfile. `declared_not_locked`: declared here, with no lockfile entry to
 * confirm it. `transitive`: only in the lockfile, because another package needs it.
 */
type Relation = 'direct' | 'declared_not_locked' | 'transitive';

export interface Dependency {
  ecosystem: Ecosystem;
  name: string;
  relation: Relation;
  /** Files that declare it, relative to the folder. Empty for a transitive one. */
  declared_in: string[];
  /**
   * True only when a lockfile says it came from the public registry. A name that is not proven public could be the
   * name of somebody's private package, so it is never offered for a lookup by default.
   */
  proven_public: boolean;
}

export interface Skipped {
  name: string;
  file: string;
  why: string;
}

export interface Scan {
  folder: string;
  dependencies: Dependency[];
  /** Repositories the folder's own Git configuration points at. */
  remotes: { owner: string; name: string; remote: string }[];
  skipped: Skipped[];
  /** Plain sentences about files that were not read, or only partly. */
  notes: string[];
  files: string[];
}

export class Collector {
  readonly #found = new Map<string, Dependency>();
  readonly skipped: Skipped[] = [];
  readonly notes: string[] = [];
  readonly files: string[] = [];

  add(dependency: Dependency): void {
    const key = `${dependency.ecosystem}:${dependency.name}`;
    const known = this.#found.get(key);
    if (!known) {
      this.#found.set(key, dependency);
      return;
    }
    const rank: Relation[] = ['direct', 'declared_not_locked', 'transitive'];
    if (rank.indexOf(dependency.relation) < rank.indexOf(known.relation))
      known.relation = dependency.relation;
    known.declared_in = [...new Set([...known.declared_in, ...dependency.declared_in])];
    known.proven_public ||= dependency.proven_public;
  }

  /** Removes a name that turned out to be private somewhere, wherever else it was seen. */
  drop(ecosystem: Ecosystem, name: string): void {
    this.#found.delete(`${ecosystem}:${name}`);
  }

  skip(name: string, file: string, why: string): void {
    if (this.skipped.length < 1000) this.skipped.push({ name, file, why });
  }

  dependencies(): Dependency[] {
    const rank: Relation[] = ['direct', 'declared_not_locked', 'transitive'];
    return [...this.#found.values()].sort(
      (a, b) =>
        rank.indexOf(a.relation) - rank.indexOf(b.relation) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
  }
}
