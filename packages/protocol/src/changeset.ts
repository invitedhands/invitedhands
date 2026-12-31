import { z } from 'zod';
import { digestOf, gitBlobId, utf8 } from './canonical.ts';
import { PLATFORM_LIMITS, URI } from './constants.ts';
import { pathProblem } from './paths.ts';
import { BlobIdSchema, CommitSchema } from './primitives.ts';
import { foldName } from './text.ts';

/**
 * A candidate change as structured data rather than a text diff.
 *
 * Text diffs are ambiguous: the parser that checks path limits and the tool that applies the patch can disagree
 * about what a header means. Here every consumer applies the same hunks with the same function, and the Git blob
 * ids before and after each file are checked at both ends. Modes, symlinks, submodules, renames and binary files
 * cannot be expressed at all, so they need no filter.
 */

const line = z
  .string()
  .max(PLATFORM_LIMITS.lineChars)
  .refine((text) => !text.includes('\n') && !text.includes('\0') && text.isWellFormed(), 'invalid line');

const HunkSchema = z.strictObject({
  /** Zero-based index into the baseline file split on "\n". */
  start: z.int().min(0).max(1_000_000),
  remove: z.array(line).max(PLATFORM_LIMITS.maxDiffLines),
  add: z.array(line).max(PLATFORM_LIMITS.maxDiffLines),
});

export const FileChangeSchema = z.strictObject({
  path: z.string().refine((path) => pathProblem(path) === null, 'unsafe path'),
  op: z.enum(['add', 'modify', 'delete']),
  before: BlobIdSchema.nullable(),
  after: BlobIdSchema.nullable(),
  hunks: z.array(HunkSchema).min(1).max(PLATFORM_LIMITS.maxHunks),
});

export const ChangesetSchema = z
  .strictObject({
    schema: z.literal(URI.candidate),
    baseline_commit: CommitSchema,
    files: z.array(FileChangeSchema).min(1).max(PLATFORM_LIMITS.maxFiles),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const file of value.files) {
      const folded = foldName(file.path);
      if (seen.has(folded)) ctx.addIssue({ code: 'custom', message: `duplicate path ${file.path}` });
      seen.add(folded);
      const shape = { add: [false, true], modify: [true, true], delete: [true, false] }[file.op];
      if ((file.before !== null) !== shape[0] || (file.after !== null) !== shape[1]) {
        ctx.addIssue({ code: 'custom', message: `blob ids do not match operation for ${file.path}` });
      }
      if (file.op === 'modify' && file.before === file.after) {
        ctx.addIssue({ code: 'custom', message: `no-op modification of ${file.path}` });
      }
      // A new file has nothing to remove and a deleted file nothing to add, so either is exactly one block.
      const whole = { add: 'remove', modify: null, delete: 'add' } as const;
      const empty = whole[file.op];
      if (
        empty &&
        (file.hunks.length !== 1 || file.hunks[0]!.start !== 0 || file.hunks[0]![empty].length > 0)
      ) {
        ctx.addIssue({ code: 'custom', message: `hunks do not match operation for ${file.path}` });
      }
      let previousEnd = -1;
      for (const hunk of file.hunks) {
        // Unchanged lines at the edges would give one change several digests.
        if (
          hunk.remove.length > 0 &&
          hunk.add.length > 0 &&
          (hunk.remove[0] === hunk.add[0] || hunk.remove.at(-1) === hunk.add.at(-1))
        ) {
          ctx.addIssue({ code: 'custom', message: `hunk replaces lines with themselves in ${file.path}` });
        }
        if (hunk.start <= previousEnd) {
          ctx.addIssue({ code: 'custom', message: `overlapping or unsorted hunks in ${file.path}` });
        }
        if (hunk.remove.length === 0 && hunk.add.length === 0) {
          ctx.addIssue({ code: 'custom', message: `empty hunk in ${file.path}` });
        }
        previousEnd = hunk.start + hunk.remove.length;
      }
    }
    // Two spellings of one folder are two folders for Git, and one on Windows and macOS.
    const spelled = new Map<string, string>();
    for (const file of value.files) {
      const parts = file.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join('/');
        const other = spelled.get(foldName(folder)) ?? folder;
        if (other !== folder)
          ctx.addIssue({ code: 'custom', message: `${folder} only differs in letter case from ${other}` });
        spelled.set(foldName(folder), other);
      }
    }
    // A file cannot also be a directory: such a set applies differently depending on order.
    for (const file of value.files) {
      const parts = foldName(file.path).split('/');
      for (let i = 1; i < parts.length; i++) {
        if (seen.has(parts.slice(0, i).join('/'))) {
          ctx.addIssue({ code: 'custom', message: `${file.path} is nested under another changed file` });
        }
      }
    }
  });

export type Hunk = z.infer<typeof HunkSchema>;
export type FileChange = z.infer<typeof FileChangeSchema>;
export type Changeset = z.infer<typeof ChangesetSchema>;

export class ChangesetError extends Error {}

export function changesetStats(changeset: Changeset): {
  files: number;
  added: number;
  removed: number;
  lines: number;
} {
  let added = 0;
  let removed = 0;
  for (const file of changeset.files) {
    for (const hunk of file.hunks) {
      added += hunk.add.length;
      removed += hunk.remove.length;
    }
  }
  return { files: changeset.files.length, added, removed, lines: added + removed };
}

export function candidateDigest(changeset: Changeset): Promise<string> {
  return digestOf(changeset);
}

/** Applies one file change to its exact baseline content. Any mismatch throws; there is no fuzzy matching. */
export async function applyFileChange(change: FileChange, baseline: string | null): Promise<string | null> {
  if ((baseline === null) !== (change.before === null)) {
    throw new ChangesetError(`${change.path}: baseline presence does not match`);
  }
  if (baseline !== null && (await gitBlobId(baseline)) !== change.before) {
    throw new ChangesetError(`${change.path}: baseline content does not match its blob id`);
  }
  const lines = baseline === null ? [] : baseline.split('\n');
  const out: string[] = [];
  let cursor = 0;
  for (const hunk of change.hunks) {
    if (hunk.start < cursor || hunk.start + hunk.remove.length > lines.length) {
      throw new ChangesetError(`${change.path}: hunk is out of range`);
    }
    for (; cursor < hunk.start; cursor++) out.push(lines[cursor]!);
    for (const expected of hunk.remove) {
      if (lines[cursor++] !== expected)
        throw new ChangesetError(`${change.path}: removed line does not match`);
    }
    for (const text of hunk.add) out.push(text);
  }
  for (; cursor < lines.length; cursor++) out.push(lines[cursor]!);
  if (change.op === 'delete') {
    if (out.length !== 0) throw new ChangesetError(`${change.path}: delete must remove every line`);
    return null;
  }
  const result = out.join('\n');
  if (utf8.encode(result).length > PLATFORM_LIMITS.fileBytes)
    throw new ChangesetError(`${change.path}: too large`);
  if ((await gitBlobId(result)) !== change.after) {
    throw new ChangesetError(`${change.path}: result does not match its blob id`);
  }
  return result;
}
