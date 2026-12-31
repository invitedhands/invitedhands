import { z } from 'zod';
import { parseJson } from './engine.ts';

/** Decides, from text alone, whether a project's dependencies can be fetched safely and its results read exactly. */

const REGISTRY = 'https://registry.npmjs.org/';
const dependencies = z.record(z.string(), z.string()).optional();
const LISTS = {
  dependencies,
  devDependencies: dependencies,
  optionalDependencies: dependencies,
  peerDependencies: dependencies,
};
type Lists = { [Name in keyof typeof LISTS]?: Record<string, string> | undefined };

const PackageSchema = z.looseObject({
  name: z.unknown().optional(),
  scripts: z.record(z.string(), z.unknown()).optional(),
  workspaces: z.unknown().optional(),
  overrides: z.unknown().optional(),
  ...LISTS,
});

const LockSchema = z.looseObject({
  lockfileVersion: z.union([z.literal(2), z.literal(3)]),
  packages: z.record(
    z.string(),
    z.looseObject({
      ...LISTS,
      resolved: z.string().optional(),
      integrity: z.string().optional(),
      link: z.boolean().optional(),
      inBundle: z.boolean().optional(),
    }),
  ),
  /** The same tree again, for old versions of npm. */
  dependencies: z.unknown().optional(),
});

interface NpmProject {
  problems: string[];
  needs_install: boolean;
}

/** Version ranges and registry aliases only: no Git, URL, folder, file, link or workspace specifiers. */
const REGISTRY_SPEC = /^(?:npm:(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@)?(?!\.)[\w.+*^~<>=| -]*$/i;

const named = (name: string): string => JSON.stringify(name).slice(0, 120);

/** npm asks every address in these lists, also in the ones inside a lockfile. */
const foreign = (lists: Lists): string[] =>
  Object.keys(LISTS)
    .flatMap((name) => Object.entries(lists[name as keyof Lists] ?? {}))
    .filter(([, spec]) => !REGISTRY_SPEC.test(spec))
    .map(([name]) => name);

/** All texts in a nested value, without recursion, because the depth comes from the project. */
function* texts(value: unknown): Generator<[key: string, text: string]> {
  const open: [string, unknown][] = [['', value]];
  for (let next = open.pop(); next; next = open.pop()) {
    const [key, item] = next;
    if (typeof item === 'string') yield [key, item];
    else if (typeof item === 'object' && item !== null) open.push(...Object.entries(item));
  }
}

function legacyProblems(tree: unknown): string[] {
  for (const [key, text] of texts(tree)) {
    if (key === 'integrity') continue;
    if (key === 'resolved' ? !isRegistryTarball(text) : !REGISTRY_SPEC.test(text))
      return [`the list for old versions of npm names something outside ${REGISTRY}`];
  }
  return [];
}

export function lintLockfile(text: string): string[] {
  const lock = parseJson(LockSchema, text);
  if (!lock) return ['package-lock.json is not a version 2 or 3 lockfile'];
  const problems = legacyProblems(lock.dependencies);
  for (const [path, entry] of Object.entries(lock.packages)) {
    const [outside] = foreign(entry);
    if (outside !== undefined)
      problems.push(
        `${path === '' ? 'the lockfile' : named(path)} wants ${named(outside)} from outside the public website for packages`,
      );
    if (path === '') continue;
    const where = named(path);
    const segments = path.split('/');
    if (
      segments[0] !== 'node_modules' ||
      segments.some((part) => part === '' || part === '..' || part === '.')
    )
      problems.push(`${where} is outside node_modules`);
    else if (entry.link) problems.push(`${where} is a link`);
    // A bundled package arrives inside its parent, whose integrity hash covers it.
    else if (entry.inBundle && entry.resolved === undefined) continue;
    else if (!isRegistryTarball(entry.resolved)) problems.push(`${where} does not come from ${REGISTRY}`);
    else if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity ?? ''))
      problems.push(`${where} has no sha512 integrity hash`);
    if (problems.length >= 10) break;
  }
  return problems;
}

function isRegistryTarball(resolved: string | undefined): boolean {
  if (!resolved?.startsWith(REGISTRY) || !URL.canParse(resolved)) return false;
  return new URL(resolved).href === resolved && /^[\w@%.+/~-]+\.tgz$/.test(resolved.slice(REGISTRY.length));
}

const FLAGS =
  /^--(?:test|test-force-exit|test-concurrency=\d+|test-timeout=\d+|test-name-pattern=[\w .-]+|experimental-strip-types|experimental-transform-types|experimental-test-module-mocks|experimental-test-coverage|experimental-vm-modules|enable-source-maps|no-warnings|conditions=[\w-]+)$/;
/** A package from node_modules, never a file from the repository: this code loads next to the reporter. */
const PACKAGE = /^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*(?:\/[\w.-]+)*$/;

/** True for one plain `node --test` command without shell syntax, the only shape whose results can be exact. */
export function isPlainNodeTest(script: string): boolean {
  const words = script.trim().match(/"[\w./*@=,:{}!-]+"|'[\w./*@=,:{}!-]+'|[^\s"']+/g) ?? [];
  if (words.join(' ') !== script.trim().replace(/ +/g, ' ') || words[0] !== 'node') return false;
  let index = 1;
  let test = false;
  for (; index < words.length && words[index]!.startsWith('-'); index++) {
    const word = words[index]!;
    if (word === '--import') {
      if (!PACKAGE.test(words[++index] ?? '')) return false;
    } else if (word.startsWith('--import=')) {
      if (!PACKAGE.test(word.slice('--import='.length))) return false;
    } else if (!FLAGS.test(word)) return false;
    test ||= word === '--test';
  }
  return test && words.slice(index).every((word) => /^(["']?)[\w.*@][\w./*@=,:{}!-]*\1$/.test(word));
}

/** The packages that a test script loads into the test runner. */
export const imported = (script: string): string[] =>
  [...script.matchAll(/(?<= )--import(?:=| +)([^ ]+)/g)].map((match) => match[1]!);

export function lintNpmProject(packageText: string | null, lockText: string | null): NpmProject {
  const manifest = packageText === null ? null : parseJson(PackageSchema, packageText);
  if (!manifest) return { problems: ['package.json is missing or not valid'], needs_install: false };
  const problems: string[] = [];
  if (manifest.workspaces !== undefined) problems.push('npm workspaces are not supported yet');
  problems.push(
    ...foreign(manifest).map(
      (name) => `${named(name)} is not a version from the public website for packages`,
    ),
  );
  for (const [name, spec] of texts(manifest.overrides)) {
    // `$name` stands for the version of a direct dependency, which was just checked.
    if (!REGISTRY_SPEC.test(spec.replace(/^\$/, '').replace(/^@[\w.-]+\//, '')))
      problems.push(`the override for ${named(name)} is not a version from the public website for packages`);
  }
  const wanted = Object.keys(LISTS).some(
    (name) => Object.keys(manifest[name as keyof Lists] ?? {}).length > 0,
  );
  const script = manifest.scripts?.test;
  if (typeof script !== 'string') problems.push('package.json has no test script');
  else if (!isPlainNodeTest(script)) {
    problems.push(
      'exact results can only be read when the test script is a plain "node --test" command; this one is not',
    );
  }
  // A package may import itself by name, which would load a file of the repository next to the reporter.
  if (
    typeof script === 'string' &&
    typeof manifest.name === 'string' &&
    imported(script).some((name) => name === manifest.name || name.startsWith(`${manifest.name}/`))
  )
    problems.push('the test script may not --import the project itself');
  for (const hook of ['pretest', 'posttest']) {
    if (manifest.scripts?.[hook] !== undefined) problems.push(`the ${hook} script is not supported`);
  }
  if (lockText !== null) problems.push(...lintLockfile(lockText));
  else if (wanted) problems.push('package-lock.json is missing, so dependencies cannot be checked');
  return { problems: problems.slice(0, 10), needs_install: wanted };
}
