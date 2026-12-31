import type { World } from './world.ts';

/**
 * The made-up packages at npm, which the warning about unusual versions looks at. Here a thief can take over the account
 * of the maintainer at npm, and nobody else notices anything.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Versions that came out before the practice began. */
const PAST = 6;
/** What the thief brings along. It looks like one of a hundred small helpers. */
const HELPER = 'tidy-string-helper';

interface Version {
  at: number;
  facts: object;
}

export class MadeUpRegistry {
  readonly #world: World;
  readonly #packages = new Map<string, Map<string, Version>>();

  constructor(world: World) {
    this.#world = world;
  }

  /** A package with a quiet past: a workflow published every version of it. */
  add(name: string): void {
    const begun = this.#world.now() - (PAST + 1) * 7 * DAY;
    for (let patch = 0; patch < PAST; patch++)
      this.#publish(name, `1.0.${patch}`, begun + patch * 7 * DAY, {
        _npmUser: {
          name: 'GitHub Actions',
          trustedPublisher: { id: 'github', oidcConfigId: `oidc:made-up-${name}` },
        },
        dist: { attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } },
      });
  }

  /** Published by hand from the account of the maintainer, with something new in it. Returns the version. */
  steal(name: string): string {
    const now = this.#world.now();
    const { maintainer } = this.#world;
    this.#publish(HELPER, '1.0.0', now - 5 * HOUR, { _npmUser: { name: 'made-up-thief' } });
    const version = `1.0.${this.#packages.get(name)!.size}`;
    this.#publish(name, version, now, {
      _npmUser: { name: maintainer },
      dependencies: { [HELPER]: '^1.0.0' },
      scripts: { postinstall: 'node setup.js' },
    });
    return version;
  }

  #publish(name: string, version: string, at: number, facts: object): void {
    const all = this.#packages.get(name) ?? new Map<string, Version>();
    this.#packages.set(name, all.set(version, { at, facts }));
  }

  /** What the registry tells anyone. */
  answer({ pathname }: URL): Response {
    const name = decodeURIComponent(pathname.slice(1));
    // The list of known malware. Nobody has reported anything yet.
    if (name === '-/npm/v1/security/advisories/bulk') return Response.json({});
    const versions = [...(this.#packages.get(name) ?? [])];
    if (versions.length === 0) return Response.json({ error: 'Not found' }, { status: 404 });
    const { maintainer } = this.#world;
    const people = [{ name: maintainer }];
    // Without this, the watch does not believe that the package belongs to the project.
    const repository = name === HELPER ? {} : { repository: `github:${maintainer}/${name}` };
    return Response.json({
      name,
      maintainers: people,
      time: Object.fromEntries(versions.map(([version, { at }]) => [version, said(at)])),
      versions: Object.fromEntries(
        versions.map(([version, { facts }]) => [version, { maintainers: people, ...repository, ...facts }]),
      ),
    });
  }
}

const said = (ms: number): string => new Date(ms).toISOString();
