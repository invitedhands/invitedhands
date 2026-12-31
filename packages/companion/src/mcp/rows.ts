/**
 * How much of a form a person really sees. Claude Code shows four lines of a text. Of a longer one it shows three and
 * "… (+10 more lines)", and a line that is wider than the window is cut and not wrapped. No key shows the rest. So a form
 * of ours has at most four lines, and each of them fits into 80 columns.
 */

export const ROWS = 4;
/** What a window of 80 columns leaves, measured on 2026-12-29 with version 2.1.358. */
const COLUMNS = 74;
/** A choice, or the words next to a field, in one row of the same window. */
export const LABEL = 45;

const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{3ffff}]/u;
const widthOf = (text: string): number =>
  [...text].reduce((sum, letter) => sum + (WIDE.test(letter) ? 2 : 1), 0);

/** As many letters as fit, and the rest. */
function split(text: string, columns: number): [head: string, tail: string] {
  let head = '';
  let width = 0;
  for (const letter of text) {
    width += widthOf(letter);
    if (width > columns) break;
    head += letter;
  }
  return [head, text.slice(head.length)];
}

/**
 * The rows of a line, broken between words. A line can come from a stranger and be very long, so every letter is measured
 * a fixed number of times and no row is measured again as a whole.
 */
export function rowsOf(line: string, columns = COLUMNS): string[] {
  const rows: string[] = [];
  let row = '';
  let width = 0;
  for (const word of line.match(/\S+\s*/g) ?? []) {
    const body = word.trimEnd();
    let bodyWidth = widthOf(body);
    if (row !== '' && width + bodyWidth > columns) {
      rows.push(row);
      row = '';
      width = 0;
    }
    if (bodyWidth <= columns - width) {
      row += word;
      width += bodyWidth + widthOf(word.slice(body.length));
      continue;
    }
    // Longer than a row by itself: cut wherever a row is full.
    let head = '';
    let headWidth = 0;
    let at = 0;
    for (const letter of body) {
      const wide = widthOf(letter);
      if (head !== '' && headWidth + wide > columns) {
        rows.push(head);
        head = '';
        headWidth = 0;
        if (bodyWidth <= columns) break;
      }
      head += letter;
      headWidth += wide;
      bodyWidth -= wide;
      at += letter.length;
    }
    // What the loop did not reach fits into one row.
    row = head + word.slice(at);
    width = widthOf(row);
  }
  return (row === '' ? rows : [...rows, row]).map((text) => text.trimEnd());
}

/** As many sentences together as fit into `room` rows. */
function inSentences(line: string, room: number): string[] {
  const parts: string[] = [];
  for (const sentence of line.split(/(?<=[.!?]) (?=\p{Lu})/u)) {
    const longer = `${parts.at(-1) ?? ''} ${sentence}`.trim();
    if (parts.length > 0 && rowsOf(longer, COLUMNS - MORE.length).length <= room) parts.splice(-1, 1, longer);
    else parts.push(sentence);
  }
  return parts;
}

const MORE = '… ';
/** Lines written by strangers start with it. */
const FOREIGN = /^\s*\| ?/;

/**
 * Puts lines onto pages of `room` rows. A line that does not fit on the rest of a page starts a new one. One that is
 * longer than a page is broken between sentences, and only a sentence that is longer still goes on behind three dots.
 * Each row of a stranger's line keeps its mark, or the second row would look like ours. The line that says whose words
 * follow stands on the same page as the first of them.
 */
export function pagesOf(lines: string[], room: number): string[][] {
  const pages: string[][] = [];
  let left = 0;
  const put = (rows: string[], withNext = 0): void => {
    if (rows.length === 0) return;
    if (rows.length + withNext > left) {
      pages.push([]);
      left = room;
    }
    pages.at(-1)!.push(...rows);
    left -= rows.length;
  };
  for (const [at, line] of lines.entries()) {
    if (FOREIGN.test(line)) {
      for (const row of rowsOf(line.replace(FOREIGN, ''), COLUMNS - 2)) put([`| ${row}`]);
      continue;
    }
    const whole = rowsOf(line);
    if (whole.length <= room) {
      put(whole, whole.length < room && FOREIGN.test(lines[at + 1] ?? '') ? 1 : 0);
      continue;
    }
    for (const part of inSentences(line, room)) {
      const rows = rowsOf(part, COLUMNS - MORE.length);
      for (let from = 0; from < rows.length; from += room)
        put(rows.slice(from, from + room).map((row, index) => (from > 0 && index === 0 ? MORE + row : row)));
    }
  }
  return pages;
}

/** One row for a choice. What was cut stands in the text, see `ask.ts`. */
export const labelOf = (text: string): string =>
  widthOf(text) <= LABEL ? text : `${split(text, LABEL - 1)[0].trimEnd()}…`;
