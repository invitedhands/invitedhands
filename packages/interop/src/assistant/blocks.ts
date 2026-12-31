import { say } from './words.ts';

/** Words of strangers stand in blocks with a random number that nobody outside of this run can know. */

/** Claude Code saves an answer of more than 50,000 characters to a file, which an assistant without tools cannot open. */
export const ANSWER_CHARS = 40_000;

export const block = (name: string, marker: string, text: string): string =>
  `[BEGIN DATA ${name} ${marker}]\n${text}\n[END DATA ${name} ${marker}]`;

/** Room for our sentence and for the two lines that close and open a block again. */
const FRAME = 600;

/** Cuts a text at `max`, and never in the middle of a character. */
export function pieces(text: string, max: number): string[] {
  const found: string[] = [];
  let from = 0;
  while (text.length - from > max) {
    const end = /[\ud800-\udbff]/.test(text[from + max - 1]!) ? from + max - 1 : from + max;
    found.push(text.slice(from, end));
    from = end;
  }
  return [...found, text.slice(from)];
}

/**
 * Cuts a job into parts that each fit into one answer. A block that a cut falls into gets its last line, and the next
 * part opens it again. Otherwise words of a stranger could stand next to our sentence without a border. `before`: how
 * many parts the job has already.
 */
export function inParts(text: string, marker: string, max = ANSWER_CHARS, before = 0): string[] {
  if (text.length <= max) return [text];
  const room = max - FRAME;
  const begins = new RegExp(`^\\[BEGIN ([A-Z]+ [\\w-]{1,60} ${marker})\\]$`);
  const parts: string[] = [];
  let open: string | null = null;
  let part: string[] = [];
  let size = 0;
  const add = (line: string): void => {
    if (size + line.length + 1 > room && part.length > 0) {
      if (open !== null) part.push(`[END ${open}]`);
      parts.push(part.join('\n'));
      part = open === null ? [] : [`[BEGIN ${open}]`];
      size = 0;
    }
    part.push(line);
    size += line.length + 1;
  };
  for (const line of text.split('\n')) {
    const cut = pieces(line, Math.floor(room / 2));
    for (const [index, piece] of cut.entries()) {
      if (index > 0) add(say('line_goes_on'));
      add(piece);
    }
    const begin = begins.exec(line);
    if (begin) open = begin[1]!;
    else if (open !== null && line === `[END ${open}]`) open = null;
  }
  parts.push(part.join('\n'));
  const of = before + parts.length;
  return parts.map((body, index) => `${say('job_part', { part: before + index + 1, of })}\n\n${body}`);
}
