import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  type BoardKeys,
  type KeptLine,
  linesIn,
  MOST_BYTES_A_YEAR,
  openLine,
  recordFile,
} from '../../protocol/src/record.ts';

/** The files of the record in this repository. Lines are added at the end, and nothing here can do anything else. */

/** Somebody changed a file by hand. */
export class Damaged extends Error {
  readonly place: string;
  constructor(place: string) {
    super(`${place} cannot be read any more`);
    this.place = place;
  }
}

/**
 * Every line that is here, whether it still counts or not. After a new key the noticeboard can sign an old line once more,
 * and then the later signature is the right one.
 */
export async function readOwn(folder: string, keys: BoardKeys): Promise<KeptLine[]> {
  const files = readdirSync(folder).filter((name) => /^\d{4}\.jsonl$/.test(name));
  const lines = new Map<string, KeptLine>();
  for (const file of files.sort()) {
    const text = readFileSync(path.join(folder, file), 'utf8');
    // The first year begins with an empty file, because the noticeboard waits for one.
    const ends = text === '' || text.endsWith('\n');
    if (!ends || Buffer.byteLength(text) > MOST_BYTES_A_YEAR) throw new Damaged(file);
    for (const [at, one] of text.split('\n').slice(0, -1).entries()) {
      const line = await opened(linesIn(one)[0], keys);
      if (!line || recordFile(line.line.day) !== file) throw new Damaged(`${file}, line ${at + 1},`);
      lines.set(line.digest, line);
    }
  }
  return [...lines.values()];
}

/** Null when none of these keys signed it. */
export async function opened(content: unknown, keys: BoardKeys): Promise<KeptLine | null> {
  for (const { key } of keys) {
    const line = await openLine(content, key);
    if (line) return line;
  }
  return null;
}

export function add(folder: string, lines: readonly KeptLine[]): void {
  for (const { line, envelope } of lines) {
    const file = path.join(folder, recordFile(line.day));
    const text = `${JSON.stringify(envelope)}\n`;
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    // Every program reads only so much of a file, so nobody would see what stands behind it.
    if (size + text.length > MOST_BYTES_A_YEAR) throw new Error(`${recordFile(line.day)} is full.`);
    appendFileSync(file, text);
  }
}
