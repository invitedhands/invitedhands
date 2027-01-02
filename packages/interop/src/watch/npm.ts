import { createHash } from 'node:crypto';

/**
 * What npm tells everybody about a package, reduced to what the signs need. All of it is text of strangers, so nothing
 * that is kept can have any length: one package could fill the memory of the watch, and then no project is watched.
 */

export interface NpmPackage {
  name: string;
  /** Oldest first. */
  versions: Version[];
  /** Versions that were published once and that npm does not have any more. */
  gone: { version: string; at: number }[];
  /** When its first version was published, also when that one is gone. */
  first: number;
  maintainers: string[];
}

export interface Version {
  version: string;
  at: number;
  /** An account at npm, or a workflow that npm trusts. Two workflows of one project are two publishers. */
  by: { kind: 'account' | 'workflow'; id: string };
  /** npm knows that a workflow built it. Which one that was, only `by` and `project` say. */
  built_by_workflow: boolean;
  /** npm has a proof that a workflow of the project it names built it. Nobody else can get one for that project. */
  attested: boolean;
  /** A person confirmed it at npm before it came out, with a second factor. */
  confirmed: boolean;
  /** What npm runs when it is installed. Only to compare: it is text of strangers and is shown to nobody. */
  scripts: string[];
  brings: Dependency[];
  maintainers: string[];
  /** Somebody who may publish it has an email address that no version before showed for them. */
  new_address: boolean;
  /** `owner/name` at GitHub, in small letters. */
  project: string | null;
}

export interface Dependency {
  /** What a person looks up. For another name (`npm:…`) it is the real one. */
  name: string;
  from: 'npm' | 'copy' | 'elsewhere';
  /** Two are the same when this is the same. */
  key: string;
}

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** npm allows no longer name, neither for a package nor for a person. */
const LONGEST_NAME = 214;
const NAME = /^(?:@[a-z0-9~_.-]+\/)?[a-z0-9~_.-]+$/i;
const isDots = (part: string): boolean => part === '.' || part === '..';
export const isPackageName = (name: string): boolean =>
  name.length <= LONGEST_NAME && NAME.test(name) && !name.replace(/^@/, '').split('/').some(isDots);
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9a-z.+-]+)?$/i;
/** The same limit as in npm's own program. */
const isVersion = (version: string): boolean => version.length <= 256 && VERSION.test(version);
/** Longer than that, a script is compared by its fingerprint. */
const LONGEST_SCRIPT = 200;
const MOST_PEOPLE = 500;

/**
 * Null when this is no answer of npm about this package. One version that cannot be read is left out, and a field of it
 * counts as empty, because everything else would go unwatched otherwise.
 */
export function readNpmPackage(name: string, answer: unknown): NpmPackage | null {
  const found = fields(answer);
  if (found.name !== name || !isPackageName(name)) return null;
  const times = new Map(
    Object.entries(fields(found.time))
      .filter(([version]) => isVersion(version))
      .map(([version, at]): [string, number] => [version, Date.parse(text(at))])
      .filter(([, at]) => !Number.isNaN(at)),
  );
  if (times.size === 0) return null;
  const known = fields(found.versions);
  const versions: Version[] = [];
  for (const [version, facts] of Object.entries(known)) {
    const at = times.get(version);
    if (at !== undefined) versions.push(readVersion(version, at, fields(facts)));
  }
  versions.sort((a, b) => a.at - b.at);
  markNewAddresses(versions, known);
  return {
    name,
    versions,
    gone: [...times].flatMap(([version, at]) => (Object.hasOwn(known, version) ? [] : [{ version, at }])),
    first: [...times.values()].reduce((first, at) => Math.min(first, at)),
    maintainers: people(found.maintainers),
  };
}

/** The addresses are compared here and go nowhere else. They belong to people. */
function markNewAddresses(versions: Version[], facts: Fields): void {
  const seen = new Map<string, Set<string>>();
  for (const version of versions) {
    const { maintainers, _npmUser } = fields(facts[version.version]);
    // For a workflow, npm shows an address of its own.
    const publisher = version.by.kind === 'account' ? [_npmUser] : [];
    for (const person of [...list(maintainers), ...publisher].map(fields)) {
      const [name, address] = [text(person.name), text(person.email).toLowerCase()];
      if (name === '' || address === '') continue;
      const known = seen.get(name) ?? new Set();
      if (known.size > 0 && !known.has(address)) version.new_address = true;
      seen.set(name, known.add(address));
    }
  }
}

const people = (value: unknown): string[] =>
  list(value)
    .map((person) => text(fields(person).name))
    .filter((name) => name !== '' && name.length <= LONGEST_NAME)
    .slice(0, MOST_PEOPLE);

function readVersion(version: string, at: number, facts: Fields): Version {
  const publisher = fields(facts._npmUser);
  const workflow = fields(publisher.trustedPublisher);
  const trusted = publisher.trustedPublisher !== undefined;
  const attested = fields(facts.dist).attestations !== undefined;
  return {
    version,
    at,
    by: trusted
      ? // npm has written the same number with and without this word in front.
        { kind: 'workflow', id: text(workflow.oidcConfigId).replace(/^oidc:/, '') }
      : { kind: 'account', id: text(publisher.name) },
    built_by_workflow: trusted || attested,
    attested,
    confirmed: publisher.approver !== undefined,
    scripts: scriptsOf(facts),
    brings: dependencies(facts),
    maintainers: people(facts.maintainers),
    new_address: false,
    project: projectOf(facts.repository),
  };
}

function scriptsOf(facts: Fields): string[] {
  const { preinstall, install, postinstall } = fields(facts.scripts);
  const found = [preinstall, install, postinstall].map(text).filter((script) => script !== '');
  // npm builds a package with a file `binding.gyp` by itself, unless one of these two does it.
  if (facts.gypfile === true && !preinstall && !install) found.push('node-gyp rebuild');
  return [...new Set(found)].map((script) =>
    script.length > LONGEST_SCRIPT ? createHash('sha256').update(script).digest('hex') : script,
  );
}

/** Everything that npm puts on the computer together with the package. */
function dependencies(facts: Fields): Dependency[] {
  const optional = fields(facts.peerDependenciesMeta);
  const peers = Object.entries(fields(facts.peerDependencies)).filter(
    ([name]) => fields(optional[name]).optional !== true,
  );
  const wanted = [
    ...Object.entries(fields(facts.dependencies)),
    ...Object.entries(fields(facts.optionalDependencies)),
    ...peers,
  ].map(([name, wish]) => dependency(name, text(wish)));
  const copies = facts.bundleDependencies ?? facts.bundledDependencies;
  const copied = copies === true ? wanted.map(({ name }) => name) : list(copies).map(text);
  const all = [
    ...wanted,
    ...copied.map((name): Dependency => ({ name: cut(name), from: 'copy', key: `copy of ${name}` })),
  ];
  return [...new Map(all.map((one) => [one.key, one])).values()];
}

const cut = (name: string): string => name.slice(0, LONGEST_NAME);

function dependency(name: string, wish: string): Dependency {
  const real = /^npm:(@?[^@]+)/.exec(wish)?.[1] ?? name;
  // A range of versions has no such signs. The first two are left over from a workspace, and nobody can install them.
  const address = !/^(?:workspace|catalog|npm):/.test(wish) && /[:/]/.test(wish);
  return address || !isPackageName(real)
    ? { name: cut(name), from: 'elsewhere', key: `${name} from ${wish}` }
    : { name: real, from: 'npm', key: real };
}

/** Only compared with a project that is known already, so it does not matter where such an address would lead. */
function projectOf(repository: unknown): string | null {
  const address = typeof repository === 'string' ? repository : text(fields(repository).url);
  const [, owner, name] =
    /^(?:github:|(?:git\+)?(?:https?|ssh|git):\/\/(?:[\w-]+@)?(?:www\.)?github\.com[/:]|git@github\.com:)?([\w-]+)\/([\w.-]+)/i.exec(
      address,
    ) ?? [];
  // GitHub has no longer names. Cutting one instead would make it another project.
  return owner && name && owner.length <= 39 && name.length <= 104
    ? `${owner}/${name.replace(/\.git$/i, '')}`.toLowerCase()
    : null;
}
