import {
  type Changeset,
  ChangesetSchema,
  canonicalJson,
  type FileChange,
  foldName,
  PLATFORM_LIMITS,
  pathProblem,
  URI,
  utf8,
} from '@invitedhands/protocol';
import { type InMemory, readChange } from '../workspace/index.ts';

/**
 * What a pull request changes, worked out from the two versions of the project and not from a list by GitHub. A picture
 * next to the code is no reason to look at nothing. So whatever cannot be shown is named, and the rest is read.
 */

interface PullChange {
  /** Null when nothing is left that somebody could read. */
  changeset: Changeset | null;
  not_shown: { path: string; why: string }[];
}

const SKIPPED = {
  symlink: 'it is a link',
  submodule: 'it is another project inside of this one',
  unsafe_path: 'its name is not safe',
  case_collision: 'another file has the same name on some systems',
  too_large: 'it is too large',
  binary_asset: 'it is a binary file',
} as const;

export async function changeBetween(
  before: InMemory,
  after: InMemory,
): Promise<PullChange | { too_large: string }> {
  const not_shown = differentInSkipped(before, after);
  const changes: FileChange[] = [];
  for (const path of [...new Set([...before.files.keys(), ...after.files.keys()])].sort()) {
    const [old, now] = [before.files.get(path), after.files.get(path)];
    if (old?.oid === now?.oid && old?.executable === now?.executable) continue;
    if (now && now.executable !== (old?.executable ?? false))
      not_shown.push({
        path,
        why: now.executable
          ? 'it can be started as a program now'
          : 'it can no longer be started as a program',
      });
    if (old?.oid === now?.oid) continue;
    // Still there, only as something that cannot be shown. It is named above, and is no deletion.
    if (!now && after.skipped_ids.has(path)) continue;
    const change = await readChange(
      path,
      old ? await before.tree.read(path) : null,
      now ? await after.tree.read(path) : null,
    );
    if (typeof change === 'string') not_shown.push({ path, why: change });
    else if (change) changes.push(change);
  }
  const hidden = before.skipped.map(({ path }) => path);
  const shown = changes.filter(({ path }) => {
    const takes_place = isBelow(path, hidden);
    if (takes_place)
      not_shown.push({
        path,
        why: 'it takes the place of a link, or of something else that cannot be shown',
      });
    return !takes_place;
  });
  if (shown.length > PLATFORM_LIMITS.maxFiles)
    return {
      too_large: `It changes ${shown.length} files, and at most ${PLATFORM_LIMITS.maxFiles} can be checked together.`,
    };
  if (shown.length === 0) return { changeset: null, not_shown };
  const changeset = ChangesetSchema.safeParse({
    schema: URI.candidate,
    baseline_commit: before.commit,
    files: shown,
  });
  if (
    !changeset.success ||
    utf8.encode(canonicalJson(changeset.data)).length > PLATFORM_LIMITS.candidateBytes
  )
    return { too_large: 'It changes more text than can be checked together.' };
  return { changeset: changeset.data, not_shown };
}

/** The same path or a place below it. The runner puts nothing there, because it would replace what it has not seen. */
function isBelow(path: string, hidden: readonly string[]): boolean {
  const name = foldName(path);
  return hidden.some((one) => name === foldName(one) || name.startsWith(`${foldName(one)}/`));
}

/** Links, projects inside of this one and the like. None of them is part of what a reader gets. */
function differentInSkipped(before: InMemory, after: InMemory): PullChange['not_shown'] {
  const now = after.skipped.flatMap(({ path, reason }) =>
    before.skipped_ids.get(path) === after.skipped_ids.get(path) ? [] : [{ path, why: SKIPPED[reason] }],
  );
  const gone = before.skipped.flatMap(({ path, reason }) =>
    after.skipped_ids.has(path) || after.files.has(path)
      ? []
      : [{ path, why: `${SKIPPED[reason]}, and it is deleted` }],
  );
  // Such a name can hold a line break with a sentence after it, or signs that control a screen.
  return [...now, ...gone].map(({ path, why }) => ({
    path: pathProblem(path) === null ? path : 'a file whose name cannot be shown',
    why,
  }));
}
