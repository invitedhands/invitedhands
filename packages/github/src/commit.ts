import { applyFileChange, type Changeset, foldName, namedRecord } from '@invitedhands/protocol';
import type { CommitIdentity } from './author.ts';
import { type GitOptions, SubmissionError } from './git.ts';

/**
 * One commit from a verified change, put together with Git plumbing in an empty bare repository: nothing is checked
 * out, so hooks, filters, symlinks and submodules of the project never come into play.
 */

export type RunGit = (args: string[], extra?: Partial<GitOptions>) => Promise<string>;

interface IndexEntry {
  mode: string;
  blob: string;
}

/** `a/b/c.md` is in `a` and in `a/b`. */
function foldersOf(path: string): string[] {
  const names = path.split('/').slice(0, -1);
  return names.map((_, index) => names.slice(0, index + 1).join('/'));
}

/** Each folder of these files by its folded name. Refuses two spellings of one. */
function spellingsOf(paths: readonly string[]): Map<string, string> {
  const spelled = new Map<string, string>();
  for (const folder of paths.flatMap(foldersOf)) {
    const other = spelled.get(foldName(folder));
    if (other !== undefined && other !== folder)
      throw new SubmissionError(`${folder} only differs in letter case from ${other}`);
    spelled.set(foldName(folder), folder);
  }
  return spelled;
}

/**
 * Finds files in the index. Refuses anything that a checkout on some system would mix up with one of them. Git itself
 * only ignores the case of A to Z, so every name in the project is compared here.
 */
async function findEntries(run: RunGit, paths: readonly string[]): Promise<Map<string, IndexEntry>> {
  const wanted = new Map(paths.map((path) => [foldName(path), path]));
  /** Each folder that a wanted file is in, with that file. */
  const folders = new Map(paths.flatMap((path) => foldersOf(foldName(path)).map((folder) => [folder, path])));
  const spelled = spellingsOf(paths);
  const found = new Map<string, IndexEntry>();
  let otherwise: string | undefined;
  for (const line of (await run(['ls-files', '--stage', '-z'])).split('\0').filter(Boolean)) {
    const [, mode, blob, name] = /^(\d{6}) ([0-9a-f]{40}) \d\t(.+)$/s.exec(line) ?? [];
    if (!mode || !blob || !name) throw new SubmissionError('the files of the project could not be listed');
    const folded = foldName(name);
    for (const folder of foldersOf(folded)) {
      const file = wanted.get(folder);
      if (file !== undefined) throw new SubmissionError(`${file} is also a folder with ${name}`);
    }
    // Said at the end, because what is wrong with a file says more.
    for (const folder of foldersOf(name)) {
      const other = spelled.get(foldName(folder));
      if (other !== undefined && other !== folder)
        otherwise ??= `${other} only differs in letter case from the folder ${folder}`;
    }
    const inside = folders.get(folded);
    if (inside !== undefined) throw new SubmissionError(`${inside} needs a folder where ${name} is a file`);
    const path = wanted.get(folded);
    if (path === undefined) continue;
    if (name !== path) throw new SubmissionError(`${path} only differs in letter case from ${name}`);
    if (mode !== '100644' && mode !== '100755') throw new SubmissionError(`${path} is not a regular file`);
    found.set(path, { mode, blob });
  }
  if (otherwise) throw new SubmissionError(otherwise);
  return found;
}

/** Asks Git what the new tree changes. Anything but the verified files, for whatever reason, stops here. */
async function requireExactly(
  run: RunGit,
  changeset: Changeset,
  before: string,
  after: string,
): Promise<void> {
  const fields = (await run(['diff-tree', '-r', '-z', '--raw', '--no-renames', before, after])).split('\0');
  const actual: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, blob] = /^:\d{6} \d{6} [0-9a-f]{40} ([0-9a-f]{40}) [AMD]$/.exec(fields[i]!) ?? [];
    actual.push(`${blob} ${fields[i + 1]}`);
  }
  const expected = changeset.files.map((file) => `${file.after ?? '0'.repeat(40)} ${file.path}`);
  if (actual.sort().join('\0') !== expected.sort().join('\0'))
    throw new SubmissionError('the commit would contain something other than the verified change');
}

/**
 * A commit without the moment when it was made, and without the line of the public record that was the newest one at
 * that moment. Everything else in it stays, so a signature makes it another one.
 */
const withoutTime = (commit: string): string => {
  const end = commit.indexOf('\n\n');
  const [head, message] = [commit.slice(0, end), commit.slice(end)];
  const record = namedRecord(message);
  return (
    head.replace(/^((?:author|committer) .*>) \d+ [+-]\d{4}$/gm, '$1') +
    (record ? message.replace(`\nRecord ${record.number} ${record.digest}\n`, '\n') : message)
  );
};

/** The commit in that place, if an earlier attempt left there what would be pushed now. Forks of public projects are public. */
export async function thereAlready(
  run: RunGit,
  { place, branch, commit }: { place: string; branch: string; commit: string },
): Promise<string | null> {
  try {
    const fetch = ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules'];
    await run([...fetch, place, `refs/heads/${branch}`]);
    const there = (await run(['rev-parse', 'FETCH_HEAD'])).trim();
    const [theirs, ours] = await Promise.all([there, commit].map((id) => run(['cat-file', 'commit', id])));
    return withoutTime(theirs!) === withoutTime(ours!) ? there : null;
  } catch {
    return null;
  }
}

interface CommitParts {
  /** Where the commit of the change comes from. */
  project: string;
  changeset: Changeset;
  message: string;
  author: CommitIdentity;
  /** The time in the commit. */
  at: number;
}

/** Makes an empty repository in the folder of `run`, and in it the commit. */
export async function commitOnTop(
  run: RunGit,
  { project, changeset, message, author, at }: CommitParts,
): Promise<string> {
  await run(['init', '--quiet', '--bare', '.']);
  await run([
    'fetch',
    '--quiet',
    '--depth=1',
    '--no-tags',
    '--no-recurse-submodules',
    project,
    changeset.baseline_commit,
  ]);
  const fetched = (await run(['rev-parse', 'FETCH_HEAD'])).trim();
  if (fetched !== changeset.baseline_commit) throw new SubmissionError('upstream returned another commit');
  await run(['read-tree', fetched]);
  const staged: string[] = [];
  const { files } = changeset;
  const entries = await findEntries(
    run,
    files.map(({ path }) => path),
  );
  for (const change of files) {
    const existing = entries.get(change.path);
    const before = existing ? await run(['cat-file', 'blob', existing.blob]) : null;
    const after = await applyFileChange(change, before);
    if (after === null) {
      staged.push(`0 ${'0'.repeat(40)}\t${change.path}\0`);
      continue;
    }
    const blob = (await run(['hash-object', '-w', '--no-filters', '--stdin'], { input: after })).trim();
    if (blob !== change.after) throw new SubmissionError(`${change.path} was not stored as verified`);
    staged.push(`${existing?.mode ?? '100644'} ${blob}\t${change.path}\0`);
  }
  await run(['update-index', '-z', '--index-info'], { input: staged.join('') });
  const tree = (await run(['write-tree'])).trim();
  await requireExactly(run, changeset, fetched, tree);
  const when = `${Math.floor(at / 1000)} +0000`;
  const made = await run(['commit-tree', tree, '-p', fetched], {
    input: message,
    env: {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_DATE: when,
    },
  });
  return made.trim();
}
