import { z } from 'zod';
import { ANSWER_CHARS, pieces } from './blocks.ts';
import type { Shown, SideName } from './shown.ts';
import { linesOf, type Names, type Side, visible } from './view.ts';
import { say } from './words.ts';

/** `read_project`: files, the names in a folder, places with certain words, or files by name. One question at a time. */

const LIMITS = { files: 20, names: 1000, places: 100, line: 2000, found_line: 300, name: 240, words: 200 };

const name = z.string().max(LIMITS.name);
const number = z.int().min(1).max(10_000_000);
export const ReadForm = z
  .strictObject({
    side: z.enum(['before', 'after']).optional(),
    files: z.array(name).min(1).max(LIMITS.files).optional(),
    folder: name.optional(),
    find: z.string().min(1).max(LIMITS.words).optional(),
    name: z.string().min(1).max(LIMITS.words).optional(),
    below: name.optional(),
    from: number.optional(),
  })
  .refine(
    ({ files, folder, find, name }) =>
      [files, folder, find, name].filter((it) => it !== undefined).length === 1,
  );
export type Question = z.infer<typeof ReadForm>;

/** Puts words of strangers between two lines that only this run can write. */
export type Frame = (name: string, text: string) => string;

export interface Reader {
  sides: Partial<Record<SideName, Side>>;
  /** The state that is meant when the assistant names none. */
  usual: SideName;
  shown: Shown;
  frame: Frame;
  /** Null when every file is at hand. Otherwise only these can be searched, because each one costs a request. */
  searchable: ((side: SideName) => readonly string[]) | null;
}

/** Room for the sentences around the words of strangers. */
const FRAME_CHARS = 1500;
const ROOM = ANSWER_CHARS - FRAME_CHARS;
const FILE_FRAME = 500;

export async function readProject(reader: Reader, question: Question): Promise<string> {
  const sideName = question.side ?? reader.usual;
  const side = reader.sides[sideName];
  if (!side) return say('no_side');
  const { files, folder, find, name, from = 1, below = '' } = question;
  if (files) return showFiles(reader, side, sideName, files, from);
  if (folder !== undefined) return showFolder(reader, side, folder, from);
  if (name !== undefined) return showNamed(reader, side, name, below, from);
  return showPlaces(reader, side, sideName, find!, below);
}

async function showFiles(
  { shown, frame }: Reader,
  side: Side,
  sideName: SideName,
  paths: readonly string[],
  start: number,
): Promise<string> {
  const answer: string[] = [];
  let room = ROOM;
  for (const [index, path] of paths.entries()) {
    const file = index + 1;
    const from = index === 0 ? start : 1;
    const content = await side.content(path);
    if (content.kind !== 'text') {
      answer.push(say(`file_${content.kind}`, { file }));
      continue;
    }
    const lines = linesOf(content.text);
    const total = lines.length;
    if (total === 0 || from > total) {
      answer.push(total === 0 ? say('file_empty', { file }) : say('file_past_end', { file, total }));
      if (total === 0) shown.lines(sideName, path, 1, 0, 0, false);
      continue;
    }
    const { rows, long } = numbered(lines, from, room - FILE_FRAME - path.length);
    if (rows.length === 0) {
      answer.push(say('files_left', { file }));
      break;
    }
    const to = from + rows.length - 1;
    const text = frame(`file-${file}`, `${path}\n${rows.join('\n')}`);
    shown.lines(sideName, path, from, to, total, long.length > 0);
    answer.push(`${say('file_lines', { file, from, to, total })}\n${text}`);
    if (long.length > 0)
      answer.push(say('lines_cut', { count: long.length, max: LIMITS.line, line: long[0]! }));
    if (to < total) answer.push(say('file_goes_on', { file, next: to + 1 }));
    else if (!content.text.endsWith('\n')) answer.push(say('file_no_break'));
    room -= text.length + FILE_FRAME;
    if (to < total) {
      if (file < paths.length) answer.push(say('files_left', { file: file + 1 }));
      break;
    }
  }
  if (!(await side.names()).complete) answer.push(say('names_incomplete'));
  return answer.join('\n\n');
}

/** As many lines as fit, each with its number. A single one always fits into an answer of its own. */
function numbered(lines: readonly string[], from: number, room: number): { rows: string[]; long: number[] } {
  const rows: string[] = [];
  const long: number[] = [];
  let size = 0;
  for (let at = from; at <= lines.length; at++) {
    const line = lines[at - 1]!;
    const row = `${at}\t${visible(pieces(line, LIMITS.line)[0]!)}`;
    if (size + row.length + 1 > room) break;
    size += row.length + 1;
    rows.push(row);
    if (line.length > LIMITS.line) long.push(at);
  }
  return { rows, long };
}

/** Names of folders come without a slash at the end, and `.` is how many programs call the top. */
const folderName = (folder: string): string => folder.replace(/^\.?\/+|^\.$/, '').replace(/(?<!\/)\/+$/, '');

const inside = (names: Names, folder: string): string[] =>
  folder === '' ? [...names.sorted] : names.sorted.filter((path) => path.startsWith(`${folder}/`));

async function showFolder({ frame }: Reader, side: Side, asked: string, from: number): Promise<string> {
  const names = await side.names();
  const folder = folderName(asked);
  const skip = folder === '' ? 0 : folder.length + 1;
  const entries = new Set<string>();
  for (const path of inside(names, folder)) {
    const slash = path.indexOf('/', skip);
    entries.add(slash < 0 ? path.slice(skip) : path.slice(skip, slash + 1));
  }
  const answer = listed([...entries], from, 'folder_names', frame) ?? [say('folder_missing')];
  if (names.unsafe > 0) answer.push(say('names_unsafe', { count: names.unsafe }));
  if (!names.complete) answer.push(say('names_incomplete'));
  return answer.join('\n\n');
}

/** Capital letters do not count, because people rarely remember them. */
async function showNamed(
  { frame }: Reader,
  side: Side,
  letters: string,
  below: string,
  from: number,
): Promise<string> {
  const names = await side.names();
  const wanted = letters.toLowerCase();
  const found = inside(names, folderName(below)).filter((path) => path.toLowerCase().includes(wanted));
  const answer = listed(found, from, 'files_named', frame) ?? [say('no_file_named')];
  if (!names.complete) answer.push(say('names_incomplete'));
  return answer.join('\n\n');
}

/** As many names as fit. Null when there is none from this number on. */
function listed(
  names: readonly string[],
  from: number,
  sentence: 'folder_names' | 'files_named',
  frame: Frame,
): string[] | null {
  const total = names.length;
  if (total < from) return null;
  const rows: string[] = [];
  let size = 0;
  for (const name of names.slice(from - 1, from - 1 + LIMITS.names)) {
    if (size + name.length + 1 > ROOM) break;
    size += name.length + 1;
    rows.push(name);
  }
  const to = from + rows.length - 1;
  const answer = [say(sentence, { from, to, total }), frame('names', rows.join('\n'))];
  if (to < total) answer.push(say('folder_goes_on', { next: to + 1 }));
  return answer;
}

async function showPlaces(
  { frame, searchable }: Reader,
  side: Side,
  sideName: SideName,
  words: string,
  below: string,
): Promise<string> {
  const names = await side.names();
  const possible = searchable ? new Set(searchable(sideName)) : null;
  const paths = inside(names, folderName(below)).filter((path) => possible?.has(path) ?? true);
  const rows: string[] = [];
  const count = { places: 0, files: 0, searched: 0, skipped: 0, cut: 0 };
  let size = 0;
  let full = false;
  for (const path of paths) {
    if (full) break;
    const content = await side.content(path);
    if (content.kind !== 'text') {
      count.skipped++;
      continue;
    }
    count.searched++;
    // Most files do not have the words, and cutting a text into lines is the slow part.
    if (!content.text.includes(words)) continue;
    const places = placesIn(content.text, words, LIMITS.places - count.places + 1);
    const fitting: string[] = [];
    let used = path.length + 1;
    for (const { row, cut } of places) {
      full = count.places === LIMITS.places || size + used + row.length + 1 > ROOM;
      if (full) break;
      fitting.push(row);
      used += row.length + 1;
      count.places++;
      if (cut) count.cut++;
    }
    if (fitting.length === 0) continue;
    count.files++;
    size += used;
    rows.push(path, ...fitting);
  }
  const { places, files, searched, skipped, cut } = count;
  const answer = [say('found', { places, files, searched, skipped })];
  if (rows.length > 0) answer.push(frame('places', rows.join('\n')));
  if (cut > 0) answer.push(say('found_cut', { count: cut, max: LIMITS.found_line }));
  if (full) answer.push(say('found_more'));
  if (searchable) answer.push(say('searched_part'));
  if (!names.complete) answer.push(say('names_incomplete'));
  return answer.join('\n\n');
}

function placesIn(text: string, words: string, max: number): { row: string; cut: boolean }[] {
  const found: { row: string; cut: boolean }[] = [];
  for (const [index, line] of linesOf(text).entries()) {
    const at = line.indexOf(words);
    if (at < 0) continue;
    const cut = line.length > LIMITS.found_line;
    // A little of what stands before the words helps to understand them.
    const start = cut ? Math.max(0, Math.min(at - 100, line.length - LIMITS.found_line)) : 0;
    const part = line.slice(start, start + LIMITS.found_line).toWellFormed();
    found.push({ row: `${index + 1}\t${visible(part)}`, cut });
    if (found.length >= max) break;
  }
  return found;
}
