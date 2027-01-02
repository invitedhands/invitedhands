import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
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

/** Opens an ordinary file, never one behind a link. Windows has no flag for that, so there the look before has to do. */
function withFile<T>(file: string, flags: number, use: (handle: number, size: number) => T): T {
  const name = path.basename(file);
  const before = lstatSync(file, { throwIfNoEntry: false });
  if (before && !before.isFile()) throw new Damaged(name);
  const handle = openSync(file, flags | (constants.O_NOFOLLOW ?? 0));
  try {
    const found = fstatSync(handle);
    if (!found.isFile()) throw new Damaged(name);
    return use(handle, found.size);
  } finally {
    closeSync(handle);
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
    const text = withFile(path.join(folder, file), constants.O_RDONLY, (handle) =>
      readFileSync(handle, 'utf8'),
    );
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
    withFile(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, (handle, size) => {
      // Every program reads only so much of a file, so nobody would see what stands behind it.
      if (size + text.length > MOST_BYTES_A_YEAR) throw new Error(`${recordFile(line.day)} is full.`);
      writeFileSync(handle, text);
    });
  }
}
