import type { RecordRef } from '@invitedhands/protocol';
import { type BoardKeys, follow, linesIn, openLine, recordFile } from '@invitedhands/protocol/record';
import { readRecordFile } from './raw-file.ts';

/** The public record of a board. All of it comes with the program that checks, and nothing of it from the board. */
export interface RecordPlace {
  board: string;
  /** As `owner/name` at GitHub. */
  repository: string;
  keys: BoardKeys;
}

/** No record is older than our program. */
const FIRST_YEAR = 2026;

/**
 * Whether the board signed this line and it still stands at GitHub, in the file of its year and in one unbroken record
 * from the first line on. `next`: it would be the first one after that record, which GitHub can show some minutes late.
 * Throws when GitHub does not answer.
 */
export async function findInRecord(
  { repository, keys }: RecordPlace,
  { number, digest }: RecordRef,
  options: { fetch: typeof fetch },
): Promise<'there' | 'next' | 'missing'> {
  const read: unknown[] = [];
  let shown = false;
  for (let year = new Date().getUTCFullYear(); year >= FIRST_YEAR; year--) {
    const file = await readRecordFile(repository, recordFile(`${year}-01-01`), options);
    for (const content of linesIn(file ?? '')) {
      for (const { key } of keys) {
        const line = await openLine(content, key);
        shown ||= line?.number === number && line.digest === digest;
        if (line?.line.day.startsWith(`${year}-`)) read.push(content);
      }
    }
  }
  // This also holds each ended key to the lines that lead to its last one.
  const followed = await follow([], read, keys, Date.now());
  const sure = followed.state === 'two_lines' ? [] : followed.lines;
  if (sure.some((line) => line.number === number && line.digest === digest)) return 'there';
  // A line that GitHub shows, and that does not count, is not one that GitHub is late with.
  return !shown && number === (sure.at(-1)?.number ?? 0) + 1 ? 'next' : 'missing';
}
