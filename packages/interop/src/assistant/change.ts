import {
  buildFileChange,
  type Changeset,
  ChangesetSchema,
  type FileChange,
  foldName,
  pathProblem,
  URI,
} from '@invitedhands/protocol';
import type { ChangeAnswer, FileAnswer } from './forms.ts';
import { type Point, wrong } from './points.ts';
import type { Shown, SideName } from './shown.ts';
import { type Edited, linesOf, type Side } from './view.ts';
import type { Sentence } from './words.ts';

/**
 * Puts a change together from edits, so that the assistant needs no tool for writing. It can do that in several steps:
 * each one refers to the project as the last one left it, and the change always compares with the project itself.
 */

export interface ChangeRules {
  commit: string;
  /** The project itself. */
  before: Side;
  /** The project as the last step left it, and what the steps made of each file so far. */
  now: Side;
  edited: Edited;
  shown: Shown;
  leftOut: (path: string) => boolean;
  /** What the maintainer and the platform allow. */
  mayChange: (path: string) => boolean;
}

/** `edited` is only good for the next step when there are no points. */
export type Built = { points: Point[]; changeset: Changeset | null; edited: Edited };

export async function buildChange(answer: ChangeAnswer, rules: ChangeRules): Promise<Built> {
  const { files, give_up_reason, finished } = answer;
  const refused = (...points: Point[]): Built => ({ points, changeset: null, edited: rules.edited });
  const nothing = files.length === 0 && (rules.edited.size === 0 || !finished);
  if (give_up_reason === null ? nothing : files.length > 0 || !finished)
    return refused(wrong('answer', 'give_up_or_change'));
  if (give_up_reason !== null) return refused();
  const points: Point[] = [];
  const edited = new Map(rules.edited);
  const seen = new Set<string>();
  for (const [index, file] of files.entries()) {
    const place = `files ${index + 1}`;
    const name = foldName(file.path);
    const result = seen.has(name) ? wrong(place, 'twice') : await oneFile(file, place, rules);
    seen.add(name);
    if (typeof result === 'object' && result !== null) points.push(result);
    else edited.set(file.path, result);
  }
  if (points.length > 0) return refused(...points);
  const changes = await compared(edited, rules.before, files);
  if (!Array.isArray(changes)) return refused(changes);
  // What is as it was before counts as never edited. In a step that is all right: the author begins again.
  const left = new Map([...edited].filter(([path]) => changes.some((change) => change.path === path)));
  if (changes.length === 0)
    return finished || rules.edited.size === 0
      ? refused(wrong('answer', 'no_change'))
      : { points, changeset: null, edited: left };
  const { data } = ChangesetSchema.safeParse({
    schema: URI.candidate,
    baseline_commit: rules.commit,
    files: changes.sort((a, b) => (a.path < b.path ? -1 : 1)),
  });
  return data ? { points, changeset: data, edited: left } : refused(wrong('answer', 'too_large'));
}

/** What an edit adds. A line that it only repeats from the project says nothing about the assistant. */
export const newLines = ({ text, edits = [] }: FileAnswer): string =>
  [
    text ?? '',
    ...edits.flatMap(({ old, new: words }) => {
      const known = new Set(old.split('\n'));
      return words.split('\n').filter((line) => !known.has(line));
    }),
  ].join('\n');

/** The text of the file afterwards, or null when it is to be removed. */
async function oneFile(file: FileAnswer, place: string, rules: ChangeRules): Promise<Point | string | null> {
  const { path, edits, text, remove } = file;
  const { before, now } = rules;
  if ([edits, text, remove].filter((it) => it !== undefined).length !== 1) return wrong(place, 'one_action');
  if (pathProblem(path) !== null) return wrong(`${place}, path`, 'bad_name');
  if (rules.leftOut(path) || !rules.mayChange(path)) return wrong(`${place}, path`, 'not_yours');
  if (text !== undefined) {
    // Also not after it was removed in an earlier step: a file that exists is only changed by edits.
    const names = [...(await before.names()).sorted, ...(await now.names()).sorted];
    return isFree(path, names) ? text : wrong(`${place}, path`, 'file_exists');
  }
  const content = await now.content(path);
  if (content.kind === 'missing') return wrong(`${place}, path`, 'no_such_file');
  if (content.kind !== 'text') return wrong(place, 'not_readable');
  const unread = notRead(path, linesOf(content.text).length, rules);
  if (unread) return wrong(place, unread);
  if (!edits) return null;
  const after = applyEdits(content.text, edits, place);
  return after === content.text ? wrong(place, 'no_change') : after;
}

function notRead(path: string, lines: number, { shown, edited }: ChangeRules): Sentence | null {
  // As long as nobody edited it, both states show the same file.
  const sides: SideName[] = edited.has(path) ? ['after'] : ['before', 'after'];
  const whole = sides.filter(
    (side) => shown.get(side, path) && shown.firstUnseen(side, path, 1, lines) === null,
  );
  if (whole.length === 0) return edited.has(path) ? 'read_again' : 'read_first';
  return whole.some((side) => shown.get(side, path)!.cut) ? 'not_readable' : null;
}

/** All edits together against the project itself. What was added and removed again leaves nothing behind. */
async function compared(
  edited: Edited,
  before: Side,
  files: readonly FileAnswer[],
): Promise<FileChange[] | Point> {
  const changes: FileChange[] = [];
  for (const [path, after] of edited) {
    const content = await before.content(path);
    const old = content.kind === 'text' ? content.text : null;
    if (old === after) continue;
    try {
      const change = await buildFileChange(path, old, after);
      if (change) changes.push(change);
    } catch {
      const index = files.findIndex((file) => file.path === path);
      return wrong(index < 0 ? 'answer' : `files ${index + 1}`, 'too_large');
    }
  }
  return changes;
}

/** On a disk that ignores case, a new file could land on another one, or in a place where a file is in the way. */
function isFree(path: string, names: readonly string[]): boolean {
  const own = foldName(path);
  return names.every((name) => {
    const other = foldName(name);
    return other !== own && !own.startsWith(`${other}/`) && !other.startsWith(`${own}/`);
  });
}

/** All places are looked up in the file as it was shown, so the order of the edits does not matter. */
function applyEdits(text: string, edits: NonNullable<FileAnswer['edits']>, place: string): string | Point {
  // The assistant sees no difference between the two kinds of line breaks, so it cannot be asked to keep it.
  const windows = text.includes('\r\n') && !/(?<!\r)\n/.test(text);
  const native = (words: string): string => (windows ? words.replace(/\r?\n/g, '\r\n') : words);
  const found: { from: number; to: number; words: string; place: string }[] = [];
  for (const [index, edit] of edits.entries()) {
    const at = `${place}, edits ${index + 1}`;
    const old = native(edit.old);
    const from = text.indexOf(old);
    if (from < 0 || text.indexOf(old, from + 1) >= 0) return wrong(`${at}, old`, 'old_not_once');
    found.push({ from, to: from + old.length, words: native(edit.new), place: at });
  }
  found.sort((a, b) => a.from - b.from);
  let result = '';
  let next = 0;
  for (const { from, to, words, place: at } of found) {
    if (from < next) return wrong(at, 'overlap');
    result += text.slice(next, from) + words;
    next = to;
  }
  return result + text.slice(next);
}
