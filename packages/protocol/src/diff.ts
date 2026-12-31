import { gitBlobId } from './canonical.ts';
import { type Changeset, type FileChange, FileChangeSchema, type Hunk } from './changeset.ts';
import { PLATFORM_LIMITS } from './constants.ts';
import { revealLine } from './text.ts';

/** From two texts to a change, and from a change to what a person reads. */

/** Shortest edit script (Myers) over lines, after trimming the common prefix and suffix. */
export function diffLines(before: string[], after: string[]): Hunk[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  if (a.length === 0 && b.length === 0) return [];
  const replacement: Hunk[] = [{ start: head, remove: a, add: b }];
  // Where only one side has lines, there is nothing to search for.
  if (a.length === 0 || b.length === 0) return replacement;
  // Each line becomes a number, so that long lines are compared once and not at every step.
  const numbers = new Map<string, number>();
  const toNumber = (line: string): number => {
    const known = numbers.get(line);
    if (known !== undefined) return known;
    numbers.set(line, numbers.size);
    return numbers.size - 1;
  };
  const from = new Int32Array(a.length);
  for (let i = 0; i < a.length; i++) from[i] = toNumber(a[i]!);
  const to = new Int32Array(b.length);
  for (let i = 0; i < b.length; i++) to[i] = toNumber(b[i]!);
  // A larger edit than this is over every size limit anyway, so fall back to one replacement hunk.
  const bound = Math.min(a.length + b.length, PLATFORM_LIMITS.maxDiffLines);
  // The furthest line reached on each diagonal; diagonal 0 is in the middle. A step reads only diagonals of the other
  // parity, so it can work in place.
  const middle = bound + 1;
  const frontier = new Int32Array(2 * bound + 3);
  /** The frontier before step `d`, from diagonal -d to d. No other has been reached by then. */
  const trace: Int32Array[] = [];
  let found = -1;
  outer: for (let d = 0; d <= bound; d++) {
    trace.push(frontier.slice(middle - d, middle + d + 1));
    for (let k = -d; k <= d; k += 2) {
      const at = middle + k;
      const down = k === -d || (k !== d && frontier[at - 1]! < frontier[at + 1]!);
      let x = down ? frontier[at + 1]! : frontier[at - 1]! + 1;
      while (x < from.length && x - k < to.length && from[x] === to[x - k]) x++;
      frontier[at] = x;
      if (x >= from.length && x - k >= to.length) {
        found = d;
        break outer;
      }
    }
  }
  if (found < 0) return replacement;
  // Walk back to collect single-line edits, then merge neighbours into hunks.
  const edits: { x: number; y: number; insert: boolean }[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = found; d > 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && v[d + k - 1]! < v[d + k + 1]!);
    const previous = down ? k + 1 : k - 1;
    x = v[d + previous]!;
    y = x - previous;
    edits.push({ x, y, insert: down });
  }
  edits.reverse();
  const hunks: Hunk[] = [];
  for (const edit of edits) {
    const start = head + edit.x;
    const last = hunks.at(-1);
    let target = last;
    if (!target || target.start + target.remove.length !== start) {
      target = { start, remove: [], add: [] };
      hunks.push(target);
    }
    if (edit.insert) target.add.push(b[edit.y]!);
    else target.remove.push(a[edit.x]!);
  }
  return hunks;
}

/** Builds a file change from exact before/after text. Returns null when nothing changed. */
export async function buildFileChange(
  path: string,
  before: string | null,
  after: string | null,
): Promise<FileChange | null> {
  if (before === after) return null;
  const hunks = diffLines(before === null ? [] : before.split('\n'), after === null ? [] : after.split('\n'));
  return FileChangeSchema.parse({
    path,
    op: before === null ? 'add' : after === null ? 'delete' : 'modify',
    before: before === null ? null : await gitBlobId(before),
    after: after === null ? null : await gitBlobId(after),
    hunks,
  });
}

const LONG_LINE = 300;

/**
 * Human-readable rendering. For display only: nothing parses this. Whoever reads it answers for the change, so
 * invisible characters are written out, and the space after each mark keeps content from posing as a file header.
 */
export function renderDiff(changeset: Changeset): string {
  const out: string[] = [];
  const show = (mark: '-' | '+', text: string): void => {
    out.push(`${mark} ${revealLine(text)}`);
    if (text.length > LONG_LINE)
      out.push(`\\ the line above has ${text.length} characters; read it to the end`);
  };
  for (const file of changeset.files) {
    out.push(`--- ${file.op === 'add' ? '/dev/null' : `a/${file.path}`}`);
    out.push(`+++ ${file.op === 'delete' ? '/dev/null' : `b/${file.path}`}`);
    let shift = 0;
    for (const hunk of file.hunks) {
      const oldStart = hunk.remove.length ? hunk.start + 1 : hunk.start;
      const newStart = hunk.add.length ? hunk.start + shift + 1 : hunk.start + shift;
      out.push(`@@ -${oldStart},${hunk.remove.length} +${newStart},${hunk.add.length} @@`);
      for (const text of hunk.remove) show('-', text);
      for (const text of hunk.add) show('+', text);
      shift += hunk.add.length - hunk.remove.length;
    }
  }
  return `${out.join('\n')}\n`;
}
