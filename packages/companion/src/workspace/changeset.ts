import {
  buildFileChange,
  type Changeset,
  ChangesetSchema,
  type FileChange,
  foldName,
  PLATFORM_LIMITS,
  pathProblem,
  URI,
} from '@invitedhands/protocol';
import { asText } from './files.ts';
import type { MemoryTree } from './tree.ts';

/** What is different between two versions of a project that are both in memory. */

type Collected =
  { kind: 'changed'; changeset: Changeset } | { kind: 'unchanged' } | { kind: 'refused'; problems: string[] };

/**
 * Paths in a change that would silently replace something this program never looked at, or that an assistant never saw.
 * `hidden` are the paths of the project that were left out.
 */
export function withheldPaths({ files }: Changeset, hidden: readonly string[]): string[] {
  const names = new Set(hidden.map(foldName));
  return files
    .map(({ path }) => path)
    .filter((path) => {
      const parts = foldName(path).split('/');
      return parts.some((_, index) => names.has(parts.slice(0, index + 1).join('/')));
    });
}

/** The change of one file, null when there is none, or why nobody can read it. */
export async function readChange(
  path: string,
  before: Buffer | null,
  after: Buffer | null,
): Promise<FileChange | string | null> {
  if (before && after && before.equals(after)) return null;
  const problem = pathProblem(path);
  if (problem !== null) return `its name cannot be used (${problem})`;
  if ((after?.length ?? 0) > PLATFORM_LIMITS.fileBytes) return 'it is too large';
  const [old, now] = [before && asText(before), after && asText(after)];
  if ((before && old === null) || (after && now === null)) return 'it is no text';
  try {
    return await buildFileChange(path, old, now);
  } catch {
    return 'it has a line that is too long';
  }
}

export async function collectChangeset(
  before: MemoryTree,
  after: MemoryTree,
  commit: string,
): Promise<Collected> {
  const [old, now] = [(await before.walk()).files, (await after.walk()).files];
  const problems: string[] = [];
  const files: FileChange[] = [];
  for (const path of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    const change = await readChange(
      path,
      old.has(path) ? await before.read(path) : null,
      now.has(path) ? await after.read(path) : null,
    );
    if (typeof change === 'string') problems.push(`${path}: ${change}`);
    else if (change) files.push(change);
  }
  if (problems.length > 0) return { kind: 'refused', problems };
  if (files.length === 0) return { kind: 'unchanged' };
  const { data, error } = ChangesetSchema.safeParse({
    schema: URI.candidate,
    baseline_commit: commit,
    files,
  });
  return data
    ? { kind: 'changed', changeset: data }
    : { kind: 'refused', problems: error.issues.slice(0, 20).map(({ message }) => message) };
}
