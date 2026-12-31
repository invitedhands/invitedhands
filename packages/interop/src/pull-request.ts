import {
  type Changeset,
  ChangesetSchema,
  diffLines,
  type FileChange,
  gitBlobId,
  type Hunk,
  PLATFORM_LIMITS,
  pathProblem,
  protectedEverywhere,
  URI,
  utf8,
} from '@invitedhands/protocol';
import { decode, plain } from './text.ts';

/**
 * Decides whether a pull request that already exists, from any platform or person, can be independently checked
 * here, and turns it into our own change format. Pure: the GitHub reader supplies every fact.
 */

/** One side of a changed file, taken from the Git tree of that commit. */
export interface PullFileSide {
  /** The mode in the Git tree, for example `100644`. GitHub's list of changed files does not contain it. */
  mode: string;
  /** The object id in the Git tree. */
  id: string;
  /** Size in bytes. Null for a submodule. */
  size: number | null;
  /** The exact bytes. Null when they were not downloaded, for example because the file is too large. */
  content: Uint8Array | null;
}

export interface PullFile {
  path: string;
  /** The file at `merge_base`, or null when it did not exist there. */
  before: PullFileSide | null;
  /** The file at `head_commit`, or null when it no longer exists there. */
  after: PullFileSide | null;
}

/**
 * What a reader has to bring. One reading describes one commit. Take `head_commit` and the newest commit of the target
 * branch once, then use only GitHub's comparison of these two (`compare/{newest}...{head_commit}`) and the trees and blobs
 * it leads to. The file list of a pull request number describes whatever was pushed last, so its author could show one
 * version and have another checked.
 */
export interface PullRequestReading {
  repo: { owner: string; name: string; is_public: boolean; is_archived: boolean; is_disabled: boolean };
  number: number;
  state: 'open' | 'closed' | 'merged';
  head_commit: string;
  /** `merge_base_commit` of that comparison: the last commit that the target branch and the pull request share. */
  merge_base: string;
  /** The number of files in that comparison, not in the pull request. Above the limit, `files` may stay empty. */
  changed_files: number;
  /** Every changed file. A renamed file is two entries: the old path without `after`, the new one without `before`. */
  files: PullFile[];
  /** False when a list or a Git tree was cut short, so a file or its mode may be missing. */
  complete: boolean;
}

export type PullProblemCode =
  | 'not_public'
  | 'archived'
  | 'not_open'
  | 'no_changes'
  | 'too_many_files'
  | 'incomplete'
  | 'unsafe_path'
  | 'protected_path'
  | 'submodule'
  | 'symlink'
  | 'unknown_file_type'
  | 'permissions'
  | 'file_too_large'
  | 'not_read'
  | 'not_text'
  | 'git_lfs'
  | 'long_line'
  | 'too_many_edits'
  | 'too_many_lines'
  | 'change_too_large'
  | 'path_conflict';

export interface PullProblem {
  code: PullProblemCode;
  /** Null when the problem concerns the whole pull request. */
  path: string | null;
  /** A full sentence in plain language. It can contain a path, so escape it before putting it into Markdown. */
  message: string;
}

export type PullAssessment =
  { checkable: true; changeset: Changeset } | { checkable: false; problems: PullProblem[] };

const { maxFiles, maxDiffLines, maxHunks, lineChars, fileBytes, candidateBytes } = PLATFORM_LIMITS;
const REGULAR = new Set(['100644', '100755']);
const LFS_POINTER = 'version https://git-lfs.github.com/spec/v1\n';
const KIB = 1024;

const whole = (code: PullProblemCode, message: string): PullProblem => ({ code, path: null, message });

/** Hostile file names are shown without their invisible characters. */
const shown = (path: string): string => (pathProblem(path) === null ? path : plain(path, 120));

const about = (file: PullFile, code: PullProblemCode, what: string): PullProblem => ({
  code,
  path: shown(file.path),
  message: `${shown(file.path)} ${what}.`,
});

function typeProblem(file: PullFile): PullProblem | null {
  const { before, after } = file;
  const modes = [before?.mode, after?.mode].filter((mode) => mode !== undefined);
  if (modes.length === 0) return about(file, 'incomplete', 'is listed, but neither version could be found');
  if (modes.includes('160000'))
    return about(file, 'submodule', 'is a submodule, so its content is in another repository');
  if (modes.includes('120000')) return about(file, 'symlink', 'is a symbolic link');
  if (modes.some((mode) => !REGULAR.has(mode)))
    return about(file, 'unknown_file_type', 'is not an ordinary file');
  if (before && after && before.mode !== after.mode)
    return about(file, 'permissions', 'changes its file permissions');
  if (!before && after?.mode === '100755')
    return about(file, 'permissions', 'is a new file that can be run as a program');
  return null;
}

function fileProblem(file: PullFile): PullProblem | null {
  const unsafe = pathProblem(file.path);
  if (unsafe !== null) return about(file, 'unsafe_path', `has a name that is not safe to use: it ${unsafe}`);
  const type = typeProblem(file);
  if (type) return type;
  if (protectedEverywhere(file.path)) {
    return about(
      file,
      'protected_path',
      'controls what is installed, run or permitted in this project, so a person has to check it',
    );
  }
  const size = Math.max(file.before?.size ?? 0, file.after?.size ?? 0);
  if (size > fileBytes) return about(file, 'file_too_large', `is larger than ${fileBytes / KIB} KiB`);
  return null;
}

/**
 * Everything that can be said without file contents. Call it first, and download contents only when it returns
 * an empty list.
 */
export function pullRequestProblems(pull: PullRequestReading): PullProblem[] {
  const problems: PullProblem[] = [];
  if (!pull.repo.is_public) problems.push(whole('not_public', 'The repository is not public.'));
  if (pull.repo.is_archived || pull.repo.is_disabled)
    problems.push(whole('archived', 'The repository is archived or disabled.'));
  if (pull.state !== 'open') problems.push(whole('not_open', `The pull request is ${pull.state}.`));
  const count = Math.max(pull.changed_files, pull.files.length);
  if (count > maxFiles) {
    // The list may be cut short here, so naming single files would look more complete than it is.
    return [
      ...problems,
      whole(
        'too_many_files',
        `The pull request changes ${count} files. At most ${maxFiles} can be checked, and a renamed file counts twice.`,
      ),
    ];
  }
  if (count === 0) return [...problems, whole('no_changes', 'The pull request changes no files.')];
  if (!pull.complete || pull.files.length < pull.changed_files)
    problems.push(
      whole('incomplete', 'GitHub did not return every changed file, so something could be missed.'),
    );
  return [...problems, ...pull.files.flatMap((file) => fileProblem(file) ?? [])];
}

/** The text of one side, or the problem with it. A missing side is null. */
async function textOf(file: PullFile, side: PullFileSide | null): Promise<string | null | PullProblem> {
  if (side === null) return null;
  if (side.content === null) return about(file, 'not_read', 'could not be read');
  if (side.content.length > fileBytes)
    return about(file, 'file_too_large', `is larger than ${fileBytes / KIB} KiB`);
  const text = decode(side.content);
  if (text === null) return about(file, 'not_text', 'is not a text file in UTF-8');
  // GitHub and the reader are asked several times. This proves that all answers describe the same version.
  if ((await gitBlobId(side.content)) !== side.id)
    return about(file, 'not_read', 'was read, but it is not the version in this pull request');
  if (text.startsWith(LFS_POINTER))
    return about(file, 'git_lfs', 'is stored with Git LFS, so its real content is not in the pull request');
  return text;
}

const lines = (text: string | null): string[] => (text === null ? [] : text.split('\n'));
const changedLines = (hunks: Hunk[]): number =>
  hunks.reduce((sum, hunk) => sum + hunk.remove.length + hunk.add.length, 0);

async function convert(file: PullFile): Promise<FileChange | PullProblem> {
  const before = await textOf(file, file.before);
  if (before !== null && typeof before !== 'string') return before;
  const after = await textOf(file, file.after);
  if (after !== null && typeof after !== 'string') return after;
  const hunks = diffLines(lines(before), lines(after));
  if (hunks.length === 0)
    return about(file, 'incomplete', 'is listed as changed, but both versions are equal');
  if (changedLines(hunks) > maxDiffLines)
    return about(file, 'too_many_lines', `alone changes more than ${maxDiffLines} lines`);
  if (hunks.length > maxHunks)
    return about(file, 'too_many_edits', `changes in more than ${maxHunks} separate places`);
  if (hunks.some((hunk) => [...hunk.remove, ...hunk.add].some((line) => line.length > lineChars)))
    return about(file, 'long_line', `changes a line with more than ${lineChars} characters`);
  return {
    path: file.path,
    op: before === null ? 'add' : after === null ? 'delete' : 'modify',
    before: file.before?.id ?? null,
    after: file.after?.id ?? null,
    hunks,
  };
}

/** For callers to whom `pullRequestProblems` has returned an empty list. */
export async function assessContents(pull: PullRequestReading): Promise<PullAssessment> {
  const no = (problems: PullProblem[]): PullAssessment => ({ checkable: false, problems });

  const problems: PullProblem[] = [];
  const files: FileChange[] = [];
  let total = 0;
  for (const file of pull.files) {
    const result = await convert(file);
    if ('code' in result) {
      problems.push(result);
      // Comparing very different versions is the expensive part. One such file already decides the answer.
      if (result.code === 'too_many_lines') break;
      continue;
    }
    files.push(result);
    total += changedLines(result.hunks);
    if (total > maxDiffLines) {
      problems.push(
        whole(
          'too_many_lines',
          `The pull request changes more than ${maxDiffLines} lines, counting added and removed lines.`,
        ),
      );
      break;
    }
  }
  if (problems.length > 0) return no(problems);

  const parsed = ChangesetSchema.safeParse({
    schema: URI.candidate,
    baseline_commit: pull.merge_base,
    files,
  });
  if (!parsed.success) {
    const why = plain(parsed.error.issues[0]?.message ?? '', 200);
    return no([whole('path_conflict', `The changed files cannot be applied safely together: ${why}.`)]);
  }
  // The canonical form only orders the keys, so it has the same length.
  if (utf8.encode(JSON.stringify(parsed.data)).length > candidateBytes) {
    return no([whole('change_too_large', `The change is larger than ${candidateBytes / KIB} KiB.`)]);
  }
  return { checkable: true, changeset: parsed.data };
}
