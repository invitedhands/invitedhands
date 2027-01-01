import { foldName, pathProblem } from '@invitedhands/protocol/basics';
import { asText, type TREE_LIMITS, WorkspaceError } from './files.ts';

/** What a commit holds, and what of it nobody gets to see here because it is no plain file with a safe name. */

/** One line of a commit, as Git has it. */
export interface GitEntry {
  mode: string;
  is_blob: boolean;
  oid: string;
  /** Null when it is so large that it was not downloaded. */
  size: number | null;
  path: Buffer;
  /** Left out on purpose and never downloaded, so its size is not known either. */
  omitted?: 'binary_asset';
}

interface SkippedEntry {
  path: string;
  reason: 'symlink' | 'submodule' | 'unsafe_path' | 'case_collision' | 'too_large' | 'binary_asset';
  detail: string;
}

interface ListedFile {
  /** Git blob id. */
  oid: string;
  size: number;
  executable: boolean;
}

export interface Listing {
  files: Map<string, ListedFile>;
  /** In the commit and not in the project here. A candidate may not touch these paths. */
  skipped: SkippedEntry[];
  /** Git's id of each path in `skipped`, to notice that it is another one in the next commit. */
  skipped_ids: Map<string, string>;
  total_bytes: number;
}

/** The names that entries take, each in the one spelling that some disks would see in all of them. */
class Claims {
  /** How many entries have a name. */
  readonly #entries = new Map<string, number>();
  /** How a folder is written, or null when it is written in more than one way. */
  readonly #folders = new Map<string, string | null>();
  readonly #seen = new Set<string>();

  add(path: string, safe: boolean): void {
    const folded = foldName(path);
    this.#entries.set(folded, (this.#entries.get(folded) ?? 0) + 1);
    // Unsafe names can be of any length and depth, and nothing of them is ever made.
    if (!safe) return;
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const folder = path.slice(0, end);
      if (this.#seen.has(folder)) break;
      this.#seen.add(folder);
      const name = foldName(folder);
      const known = this.#folders.get(name);
      this.#folders.set(name, known === undefined || known === folder ? folder : null);
    }
  }

  /** Another entry has this name, a file has the name of a folder on the way, or such a folder is spelled two ways. */
  shared(path: string): boolean {
    if (this.#entries.get(foldName(path))! > 1) return true;
    for (let end = path.indexOf('/'); end > 0; end = path.indexOf('/', end + 1)) {
      const name = foldName(path.slice(0, end));
      if (this.#entries.has(name) || this.#folders.get(name) === null) return true;
    }
    return false;
  }
}

/** Decides what of a commit a project consists of here. */
export function planTree(entries: Iterable<GitEntry>, limits: typeof TREE_LIMITS): Listing {
  const files = new Map<string, ListedFile>();
  const skipped: SkippedEntry[] = [];
  const skipped_ids = new Map<string, string>();
  const skipAs =
    (oid: string) =>
    (path: string, reason: SkippedEntry['reason'], detail: string): void => {
      skipped.push({ path: path.slice(0, 300), reason, detail });
      skipped_ids.set(path.slice(0, 300), oid);
    };
  const claims = new Claims();
  let count = 0;
  for (const entry of entries) {
    const { mode, is_blob, oid, size } = entry;
    const skip = skipAs(oid);
    if (++count > limits.files)
      throw new WorkspaceError(`the repository has more than ${limits.files} files`);
    const path = asText(entry.path);
    if (path === null) {
      skip(entry.path.toString('latin1'), 'unsafe_path', 'the name is not valid text');
      continue;
    }
    const problem = pathProblem(path);
    claims.add(path, problem === null);
    if (problem) skip(path, 'unsafe_path', problem);
    else if (mode === '120000') skip(path, 'symlink', 'symbolic links are not created');
    else if (mode === '160000' || !is_blob) skip(path, 'submodule', 'submodules are not downloaded');
    else if (mode !== '100644' && mode !== '100755' && mode !== '100664') {
      skip(path, 'unsafe_path', `unsupported file mode ${mode}`);
    } else if (entry.omitted) {
      // Nothing else would show that only this changed between two commits.
      const id = mode === '100755' ? `${oid} program` : oid;
      skipAs(id)(path, entry.omitted, 'binary asset not downloaded');
    } else if (size === null || size > limits.file_bytes) {
      const most = limits.file_bytes;
      skip(path, 'too_large', size === null ? `more than ${most} bytes` : `${size} bytes, limit ${most}`);
    } else files.set(path, { oid, size, executable: mode === '100755' });
  }
  for (const [path, { oid }] of [...files]) {
    if (claims.shared(path)) {
      files.delete(path);
      skipAs(oid)(path, 'case_collision', 'another entry has the same name on some systems');
    }
  }
  const total = [...files.values()].reduce((sum, file) => sum + file.size, 0);
  if (total > limits.total_bytes)
    throw new WorkspaceError(`the files need ${total} bytes, limit ${limits.total_bytes}`);
  return { files, skipped, skipped_ids, total_bytes: total };
}
