import type { Folder } from './folder.ts';
import { asArray, asString, asTable, parseToml, type TomlTable, type TomlValue } from './toml.ts';
import type { Collector } from './types.ts';

const MANIFEST_BYTES = 1024 * 1024;
const LOCK_BYTES = 32 * 1024 * 1024;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PUBLIC = /^https:\/\/(?:pypi\.org\/simple|pypi\.python\.org\/simple)\/?$/;

/** PEP 503. The registry redirects other spellings, and we do not follow redirects. */
export const normalize = (name: string): string => name.replace(/[-_.]+/g, '-').toLowerCase();
const isPypiName = (name: string): boolean => name.length <= 100 && NAME.test(name);

/** Splits a PEP 508 requirement into a name, or says why it is not a registry package. */
function requirementName(text: string): { name: string } | { why: string } {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/s.exec(text);
  if (!match || !isPypiName(match[1]!)) return { why: 'not a valid requirement' };
  const rest = match[2]!;
  if (rest.startsWith('@')) return { why: 'a direct address, not a registry package' };
  if (rest !== '' && !/^[(<>=!~;]/.test(rest)) return { why: 'not a valid requirement' };
  return { name: normalize(match[1]!) };
}

function readToml(folder: Folder, out: Collector, file: string, maxBytes: number): TomlTable | null {
  const read = folder.read(file, maxBytes);
  if (!read.ok) {
    if (read.reason === 'refused') out.notes.push(`${file} was not read: ${read.why}.`);
    return null;
  }
  out.files.push(file);
  try {
    return parseToml(read.text);
  } catch (error) {
    out.notes.push(`${file} was not used: ${(error as Error).message}.`);
    return null;
  }
}

export function readPython(folder: Folder, out: Collector): void {
  const declared = new Map<string, Set<string>>();
  const refused = new Set<string>();
  const declare = (text: string, file: string): void => {
    const parsed = requirementName(text);
    if ('why' in parsed) {
      out.skip(text.slice(0, 60), file, parsed.why);
      const name = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(text)?.[1];
      if (name) refused.add(normalize(name));
    } else declared.set(parsed.name, (declared.get(parsed.name) ?? new Set()).add(file));
  };

  const project = readToml(folder, out, 'pyproject.toml', MANIFEST_BYTES);
  let otherIndex = false;
  if (project) otherIndex = readProject(project, out, declare, refused);
  if (readRequirements(folder, out, 'requirements.txt', declare, new Set())) otherIndex = true;

  const locked = new Set<string>();
  for (const file of ['uv.lock', 'poetry.lock']) {
    const lock = readToml(folder, out, file, LOCK_BYTES);
    if (lock) readLock(lock, file, out, locked, refused);
  }
  for (const other of ['Pipfile.lock', 'pdm.lock', 'pylock.toml']) {
    if (folder.read(other, LOCK_BYTES).ok)
      out.notes.push(`${other} is not supported. Its packages are not listed as locked.`);
  }
  if (otherIndex && declared.size > 0) {
    out.notes.push('Another package index is configured, so unlocked Python packages may be private.');
  }

  for (const [name, files] of declared) {
    if (refused.has(name)) continue;
    out.add({
      ecosystem: 'pypi',
      name,
      relation: locked.has(name) ? 'direct' : 'declared_not_locked',
      declared_in: [...files],
      proven_public: locked.has(name),
    });
  }
  for (const name of locked) {
    if (declared.has(name) || refused.has(name)) continue;
    out.add({ ecosystem: 'pypi', name, relation: 'transitive', declared_in: [], proven_public: true });
  }
}

/** Returns true when the file configures another index. */
function readProject(
  root: TomlTable,
  out: Collector,
  declare: (text: string, file: string) => void,
  refused: Set<string>,
): boolean {
  const file = 'pyproject.toml';
  const uv = asTable(asTable(root.get('tool'))?.get('uv'));
  for (const name of asTable(uv?.get('sources'))?.keys() ?? []) {
    refused.add(normalize(name));
    out.skip(name, file, 'tool.uv.sources sends it to another place than the public registry');
  }
  const project = asTable(root.get('project'));
  const list = (value: TomlValue | undefined): void => {
    for (const item of asArray(value)) if (typeof item === 'string') declare(item, file);
  };
  list(project?.get('dependencies'));
  for (const group of asTable(project?.get('optional-dependencies'))?.values() ?? []) list(group);
  for (const group of asTable(root.get('dependency-groups'))?.values() ?? []) list(group);
  if (asTable(asTable(root.get('tool'))?.get('poetry'))?.has('dependencies')) {
    out.notes.push(
      'pyproject.toml uses the older tool.poetry.dependencies table. It is not read, so direct packages may be shown as transitive.',
    );
  }
  return uv?.has('index') === true || uv?.has('index-url') === true || uv?.has('extra-index-url') === true;
}

function readRequirements(
  folder: Folder,
  out: Collector,
  file: string,
  declare: (text: string, file: string) => void,
  seen: Set<string>,
): boolean {
  if (seen.has(file) || seen.size >= 20) return false;
  seen.add(file);
  const read = folder.read(file, MANIFEST_BYTES);
  if (!read.ok) {
    if (read.reason === 'refused') out.notes.push(`${file} was not read: ${read.why}.`);
    return false;
  }
  out.files.push(file);
  let otherIndex = false;
  for (const line of read.text.replaceAll('\r', '').replace(/\\\n/g, ' ').split('\n')) {
    const text = line.replace(/(?:^|\s)#.*$/, '').trim();
    if (text === '') continue;
    const include = /^(?:-r|--requirement)[\s=]+(\S+)$/.exec(text);
    if (include) {
      const base = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
      const nested = readRequirements(folder, out, base + include[1]!.replace(/^\.\//, ''), declare, seen);
      otherIndex ||= nested;
    } else if (/^(?:-i|--index-url|--extra-index-url|--find-links|-f|--no-index)\b/.test(text))
      otherIndex = true;
    else if (/^(?:-e|--editable)\b/.test(text)) out.skip('(editable)', file, 'a local or Git checkout');
    else if (text.startsWith('-')) continue;
    // A bare path or address has no name to look up.
    else if (/^[./]|:\/\//.test(text.split(/[\s@]/)[0]!))
      out.skip('(address)', file, 'a file or web address');
    else declare(text.replace(/\s--hash=\S+/g, ''), file);
  }
  return otherIndex;
}

function readLock(
  lock: TomlTable,
  file: string,
  out: Collector,
  locked: Set<string>,
  refused: Set<string>,
): void {
  for (const item of asArray(lock.get('package'))) {
    const entry = asTable(item);
    const name = asString(entry?.get('name'));
    if (!entry || !name || !isPypiName(name)) continue;
    const source = asTable(entry.get('source'));
    // uv always names its source. Poetry leaves it out exactly for packages from PyPI.
    const isPublic =
      file === 'uv.lock' ? PUBLIC.test(asString(source?.get('registry')) ?? '') : source === null;
    if (isPublic) locked.add(normalize(name));
    else {
      refused.add(normalize(name));
      out.skip(name, file, 'it does not come from the public Python index');
    }
  }
}
