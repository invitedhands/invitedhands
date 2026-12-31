import type { Folder } from './folder.ts';
import type { Collector } from './types.ts';

const MANIFEST_BYTES = 1024 * 1024;
const LOCK_BYTES = 32 * 1024 * 1024;
const PUBLIC = 'https://registry.npmjs.org/';
const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNpmName = (name: string): boolean => name.length <= 214 && NAME.test(name);

function readJson(folder: Folder, out: Collector, file: string, maxBytes: number): Json | null {
  const read = folder.read(file, maxBytes);
  if (!read.ok) {
    if (read.reason === 'refused') out.notes.push(`${file} was not read: ${read.why}.`);
    return null;
  }
  out.files.push(file);
  try {
    const data: unknown = JSON.parse(read.text);
    if (isObject(data)) return data;
  } catch {
    // Reported below, together with JSON that is not an object.
  }
  out.notes.push(`${file} was not used: it is not a valid JSON object.`);
  return null;
}

/** Why a declared version does not point to the public registry, or null. */
function notFromRegistry(spec: unknown): string | null {
  if (typeof spec !== 'string') return 'the version is not text';
  if (/^(?:file|link|portal|patch):/.test(spec) || /^\.{0,2}\//.test(spec)) return 'a local file or folder';
  if (spec.startsWith('workspace:')) return 'a workspace of this project';
  if (spec.startsWith('npm:')) return 'an alias for another package';
  if (
    /^(?:git|github|gitlab|bitbucket|gist|https?|ssh)[+:]/.test(spec) ||
    /^[\w.-]+\/[\w.-]+(?:#|$)/.test(spec)
  )
    return 'a Git or web address, not a registry package';
  return null;
}

/** Scopes, or everything, that this folder's .npmrc sends to another registry. Values are never shown. */
function privateRegistries(folder: Folder, out: Collector): { all: boolean; scopes: Set<string> } {
  const read = folder.read('.npmrc', 64 * 1024);
  const scopes = new Set<string>();
  let all = false;
  // A .npmrc that cannot be read might redirect everything, so assume it does.
  if (!read.ok) return { all: read.reason === 'refused', scopes };
  for (const line of read.text.split('\n')) {
    const match = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*"?([^"\s]+)/.exec(line);
    if (!match || match[2]!.replace(/\/?$/, '/') === PUBLIC) continue;
    if (match[1]) scopes.add(match[1].toLowerCase());
    else all = true;
  }
  if (all) out.notes.push('.npmrc sets another registry, so no npm package here is treated as public.');
  return { all, scopes };
}

export function readNpm(folder: Folder, out: Collector): void {
  const manifest = readJson(folder, out, 'package.json', MANIFEST_BYTES);
  const lock = readJson(folder, out, 'package-lock.json', LOCK_BYTES);
  for (const other of ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'npm-shrinkwrap.json']) {
    if (folder.read(other, LOCK_BYTES).ok)
      out.notes.push(`${other} is not supported. Its packages are not listed as locked.`);
  }
  if (!manifest && !lock) return;
  const registries = privateRegistries(folder, out);
  const redirected = (name: string): boolean =>
    registries.all || registries.scopes.has(name.split('/')[0]!.toLowerCase());

  const declared = new Set<string>();
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const group = manifest?.[field];
    if (!isObject(group)) continue;
    for (const [name, spec] of Object.entries(group).slice(0, 5000)) {
      const why = isNpmName(name)
        ? (notFromRegistry(spec) ?? (redirected(name) ? 'its registry is not the public one' : null))
        : 'not a valid npm package name';
      if (why) out.skip(name, 'package.json', why);
      else declared.add(name);
    }
  }

  const locked = new Set<string>();
  if (lock) {
    if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) {
      out.notes.push(
        'package-lock.json uses an old or unknown format. Only versions 2 and 3 are read, so nothing counts as locked.',
      );
    } else if (isObject(lock.packages)) readLock(lock.packages, out, redirected, locked);
  }

  const refused = new Set(out.skipped.map((entry) => entry.name));
  for (const name of declared) {
    if (refused.has(name)) continue;
    out.add({
      ecosystem: 'npm',
      name,
      relation: locked.has(name) ? 'direct' : 'declared_not_locked',
      declared_in: ['package.json'],
      proven_public: locked.has(name),
    });
  }
  for (const name of locked) {
    if (declared.has(name) || refused.has(name)) continue;
    out.add({ ecosystem: 'npm', name, relation: 'transitive', declared_in: [], proven_public: true });
  }
}

function readLock(
  packages: Json,
  out: Collector,
  redirected: (name: string) => boolean,
  locked: Set<string>,
): void {
  for (const [key, entry] of Object.entries(packages)) {
    const at = key.lastIndexOf('node_modules/');
    // The root project and workspace folders have no node_modules in their key.
    if (at < 0 || !isObject(entry)) continue;
    const installed = key.slice(at + 'node_modules/'.length);
    const name = typeof entry.name === 'string' ? entry.name : installed;
    let why: string | null = null;
    if (!isNpmName(name)) why = 'not a valid npm package name';
    else if (entry.link === true) why = 'a workspace or linked folder';
    else if (name !== installed) why = 'an alias for another package';
    else if (typeof entry.resolved !== 'string') why = 'the lockfile does not say where it came from';
    else if (!entry.resolved.startsWith(PUBLIC) || redirected(name))
      why = 'it does not come from the public npm registry';
    if (!why) locked.add(name);
    else if (!out.skipped.some((known) => known.name === name && known.file === 'package-lock.json'))
      out.skip(name, 'package-lock.json', why);
  }
}
