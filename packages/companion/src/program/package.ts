import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { posix as path } from 'node:path';

/**
 * Makes the package that npm publishes out of the source, with nothing but Node. Types become spaces, so every line
 * stays where it was, and names of files end in `.js`. The same source always gives the same bytes, so everybody can
 * make the package again and see whether the published one holds anything else.
 *
 * It reads and writes nothing itself, and nothing of the source is run.
 */

/** Files of the project with `/` in their names, below its root. */
export type Files = ReadonlyMap<string, Uint8Array>;

const PACKAGES = ['protocol', 'github', 'interop', 'companion'] as const;
/** What npm shows on its page, and what the licence asks for. */
const PAPERS = ['LICENSE', 'NOTICE', 'README.md'];
/** The files that make the package a plugin of Claude Code. It looks for them at the top. */
const PLUGIN = 'packages/plugins/claude-code/';
/** Everything that has to be read to make the package. */
export const isNeeded = (name: string): boolean =>
  [...PAPERS, 'package.json', 'package-lock.json'].includes(name) ||
  name.startsWith(PLUGIN) ||
  PACKAGES.some((one) => name === `packages/${one}/package.json` || name.startsWith(`packages/${one}/src/`));

/** What no TypeScript is and goes along as it is: what starts the program, and the programs for the container. */
const AS_IT_IS = [
  /^packages\/companion\/src\/(?:start\.mjs|sandbox\/guest\/[\w-]+\.(?:sh|mjs|py))$/,
  /^packages\/plugins\/claude-code\/(?:\.claude-plugin\/plugin\.json|\.mcp\.json|hooks\/hooks\.json|scripts\/[\w-]+\.mjs|skills\/[\w-]+\/SKILL\.md)$/,
];
/** Says what the code next to it offers. Only our own checks read it. */
const TYPES_ONLY = /^packages\/companion\/src\/sandbox\/guest\/[\w-]+\.d\.mts$/;
const CODE = /^packages\/\w+\/src\/(?:[\w-]+\/)*[\w-]+(?:\.test)?\.ts$/;
/** Everything else could take the place of what a reader of the source sees: `a.js` next to `a.ts`, or a library. */
const isExpected = (name: string): boolean =>
  !/(?:^|\/)node_modules\//i.test(name) &&
  (CODE.test(name) || TYPES_ONLY.test(name) || AS_IT_IS.some((rule) => rule.test(name)));

interface Manifest {
  name: string;
  version: string;
  description: string;
  repository?: object;
  bin?: Record<string, string>;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

type Read = (name: string) => string;
export const readerOf =
  (files: Files): Read =>
  (name) => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`${name} is missing`);
    const content = decoder.decode(bytes);
    if (content.includes('\r'))
      throw new Error(`${name} has line endings of Windows, so its bytes would differ`);
    return content;
  };

type Manifests = ReadonlyMap<string, Manifest>;
export const manifestsOf = (text: Read): Manifests =>
  new Map(PACKAGES.map((one) => [one, JSON.parse(text(`packages/${one}/package.json`)) as Manifest]));

export function makePackage(files: Files): Map<string, Uint8Array> {
  const text = readerOf(files);
  const manifests = manifestsOf(text);
  const own = manifests.get('companion')!;
  const [command, start] = Object.entries(own.bin ?? {})[0]!;
  refuseSurprises([...files.keys()].filter((name) => /^packages\/(?:\w+\/src|plugins)\//.test(name)));

  const made = new Map<string, Uint8Array>();
  for (const name of files.keys())
    if (PAPERS.includes(name) || AS_IT_IS.some((rule) => rule.test(name)))
      made.set(placeOf(name), encoder.encode(text(name)));
  for (const name of PAPERS) if (!made.has(name)) throw new Error(`${name} is missing`);
  const plugin = files.has(`${PLUGIN}.claude-plugin/plugin.json`)
    ? JSON.parse(text(`${PLUGIN}.claude-plugin/plugin.json`))
    : null;
  if (plugin) made.set('.claude-plugin/plugin.json', asJson({ ...plugin, version: own.version }));

  const { libraries } = addCode('packages/companion/src/cli.ts', text, manifests, made);
  // Without it nothing starts, and nobody would hear why.
  const starts = placeOf(path.join('packages/companion', start));
  if (!made.has(starts)) throw new Error(`${starts} is missing`);
  const { engines } = JSON.parse(text('package.json')) as { engines: Record<string, string> };
  const about = {
    ...{ name: own.name, version: own.version, description: own.description, license: 'Apache-2.0' },
    ...{ type: 'module', bin: { [command]: starts }, engines },
    dependencies: Object.fromEntries(libraries.map((one) => [one, own.dependencies[one]!])),
  };
  // npm shows it as the link to the source. The lock file of npm has no such field.
  made.set('package.json', asJson({ ...about, repository: own.repository }));
  made.set('npm-shrinkwrap.json', asJson(lockFor(about, text('package-lock.json'))));
  return new Map([...made].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Adds this file and everything of ours that it needs, unless it is there already. */
export function addCode(
  start: string,
  text: Read,
  manifests: Manifests,
  made: Map<string, Uint8Array>,
): { names: string[]; libraries: string[] } {
  const waiting = [start];
  const names: string[] = [];
  const libraries = new Set<string>();
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (made.has(placeOf(name))) continue;
    const { code, ours, others } = translate(name, text(name), manifests);
    made.set(placeOf(name), encoder.encode(code));
    names.push(name);
    waiting.push(...ours);
    for (const one of others) libraries.add(one);
  }
  return { names: names.sort(), libraries: [...libraries].sort() };
}

export const asJson = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);

/** `packages/companion/src/flow/job.ts` becomes `companion/flow/job.js`. */
export const placeOf = (name: string): string =>
  name
    .replace(PLUGIN, '')
    .replace(/^packages\/(\w+)\/src\//, '$1/')
    .replace(/\.ts$/, '.js');

export function refuseSurprises(names: readonly string[]): void {
  const places = new Map<string, string>();
  for (const name of names) {
    if (!isExpected(name)) throw new Error(`${name} has no place in the package`);
    // Windows and macOS do not tell upper and lower case apart.
    const place = placeOf(name).toLowerCase();
    const other = places.get(place);
    if (other) throw new Error(`${name} would take the place of ${other}`);
    places.set(place, name);
  }
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;

/**
 * Whether a lock file names exactly this library in this version at npm, with a fingerprint. An address with another
 * name or version would give other code under this name.
 */
export function isFromNpm(name: string, version: string, resolved: string, integrity: string): boolean {
  const basename = name.slice(name.indexOf('/') + 1);
  return (
    VERSION.test(version) &&
    SHA512.test(integrity) &&
    resolved === `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`
  );
}

/** The two libraries with their fingerprints, exactly as our own tests use them. npm obeys this file of a package. */
export function lockFor(
  about: { name: string; version: string; dependencies: Record<string, string> },
  ours: string,
): object {
  const { lockfileVersion, packages } = JSON.parse(ours) as {
    lockfileVersion: number;
    packages: Record<
      string,
      { version: string; resolved?: string; integrity?: string; dependencies?: object }
    >;
  };
  const libraries = Object.entries(about.dependencies).map(([name, version]) => {
    const key = `node_modules/${name}`;
    const entry = packages[key];
    if (!entry?.integrity || entry.version !== version)
      throw new Error(`package-lock.json has no fingerprint for ${name} ${version}`);
    if (entry.dependencies)
      throw new Error(`${name} brings other libraries, and this file would not name them`);
    const { resolved = '', integrity } = entry;
    if (!isFromNpm(name, version, resolved, integrity))
      throw new Error(`${name} ${version} does not come from npm, by package-lock.json`);
    // Only these three. npm would obey more, such as scripts or other places.
    return [key, { version, resolved, integrity }] as const;
  });
  const { name, version, ...rest } = about;
  return {
    ...{ name, version, lockfileVersion, requires: true },
    packages: { '': { name, version, ...rest }, ...Object.fromEntries(libraries) },
  };
}

/**
 * Where code may name a file: after `from` or `import`, in `import()` and in `import.meta.resolve()`. The same words can
 * stand in a text or in a comment, so this only finds places to look at, and the parser decides.
 */
const PLACES =
  /(?<![\w$.])(?<how>import\s*\(\s*|import\.meta\.resolve\s*\(\s*|import\s*|from\s*)(?<quote>['"])(?<named>[^'"\\\n]*)\k<quote>/g;
/** The name of a file or a package of ours anywhere else. It would not hold any more, and nobody would notice. */
const LEFT_OVER = /(['"`])(?:\.{1,2}\/[^'"`\n]*\.ts|(?<scope>@[\w-]+\/)[^'"`\n]*)\1/g;

function isValid(code: string): boolean {
  try {
    stripTypeScriptTypes(code);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether what stands between two quotes is a value in the code. Two numbers next to each other are never code, and in a
 * comment or inside of another text they change nothing. Where the first quote ends one text and the second begins the
 * next, a letter between them is no code either.
 */
function isValue(code: string, from: number, to: number): boolean {
  const withThis = (value: string): string => code.slice(0, from) + value + code.slice(to);
  return !isValid(withThis('0 0')) && isValid(withThis(`${code[from]}x${code[from]}`));
}

/**
 * Whether an `import` or `export` ends here. Then all before it is complete, and a number cannot stand in place of the
 * name. It looks only at what comes before, because a file has many of these and most stand at its top.
 */
const endsImport = (code: string, from: number, to: number): boolean =>
  isValid(code.slice(0, to)) && !isValid(`${code.slice(0, from)}0`);

interface Translated {
  code: string;
  /** Files of ours that it needs, as they are called in the source. */
  ours: string[];
  /** Names of libraries. */
  others: string[];
}

function translate(name: string, source: string, manifests: Manifests): Translated {
  const before = stripTypeScriptTypes(source);
  const ours: string[] = [];
  const others: string[] = [];
  const line = (at: number): string => `${name}:${before.slice(0, at).split('\n').length}`;
  const pieces: string[] = [];
  let end = 0;
  for (const { index, groups, 0: whole } of before.matchAll(PLACES)) {
    const { how = '', quote = '', named = '' } = groups ?? {};
    const from = index + how.length;
    const to = index + whole.length;
    if (!(how.trimEnd().endsWith('(') ? isValue : endsImport)(before, from, to)) continue;
    const found = resolve(name, named, manifests);
    if (typeof found === 'string') throw new Error(`${line(from)}: ${found}`);
    if (found.library) others.push(found.library);
    if (!found.file) continue;
    ours.push(found.file);
    const way = path.relative(path.dirname(placeOf(name)), placeOf(found.file));
    pieces.push(before.slice(end, from), quote, way.startsWith('.') ? way : `./${way}`, quote);
    end = to;
  }
  const code = pieces.join('') + before.slice(end);
  const scopes = [...manifests.values()].map((one) => one.name.replace(/[^/]*$/, ''));
  for (const { index, groups, 0: left } of code.matchAll(LEFT_OVER)) {
    if (groups?.scope && !scopes.includes(groups.scope)) continue;
    if (isValue(code, index, index + left.length))
      throw new Error(`${name} names ${left}. Use import.meta.resolve(), so that the name can be changed`);
  }
  return { code, ours, others };
}

/** One of our files, a library, neither for a part of Node, or a sentence about what is wrong. */
function resolve(
  from: string,
  named: string,
  manifests: Manifests,
): string | { file?: string; library?: string } {
  if (named.startsWith('node:')) return {};
  if (named.startsWith('.')) return { file: path.join(path.dirname(from), named) };
  for (const [folder, { name, exports }] of manifests) {
    if (named !== name && !named.startsWith(`${name}/`)) continue;
    const target = exports[`.${named.slice(name.length)}`];
    return target
      ? { file: path.join('packages', folder, target) }
      : `${name} offers no "${named.slice(name.length)}"`;
  }
  const library = /^(?:@[^/]+\/)?[^/]+/.exec(named)?.[0] ?? '';
  const [, folder = ''] = from.split('/');
  return manifests.get(folder)?.dependencies[library]
    ? { library }
    : `"${named}" is not in the dependencies of packages/${folder}`;
}

/** Whether a file with this name, counted from the top of the package, belongs to it. npm puts more next to them. */
export const isPart = (name: string): boolean =>
  !name.split('/').includes('node_modules') &&
  ([...PAPERS, 'package.json', 'npm-shrinkwrap.json'].includes(name) ||
    PACKAGES.some((one) => name.startsWith(`${one}/`)) ||
    AS_IT_IS.some((rule) => rule.test(PLUGIN + name)));

/** One line for each file, in the form that `sha256sum --check` reads. */
export const listOf = (made: Files): string =>
  [...made].map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`).join('');

/** Stands for all files together, in whatever order they are. */
export const fingerprint = (files: Files): string =>
  `sha256:${sha256(listOf(new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)))))}`;

export const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
