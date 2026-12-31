import type { Changeset } from '@invitedhands/protocol';

/**
 * The same text as `canonicalJson(changeset)` in a fraction of the time. The schema has fixed the shape and refused
 * malformed text, so all that is left to do is to put the keys in order.
 */
export function changesetText({ schema, baseline_commit, files }: Changeset): string {
  return JSON.stringify({
    baseline_commit,
    files: files.map(({ path, op, before, after, hunks }) => ({
      after,
      before,
      hunks: hunks.map(({ start, remove, add }) => ({ add, remove, start })),
      op,
      path,
    })),
    schema,
  });
}

/** The change without its lines, for every check that only asks which files it touches. */
export const outlineText = (changeset: Changeset): string =>
  changesetText({ ...changeset, files: changeset.files.map((file) => ({ ...file, hunks: [] })) });
