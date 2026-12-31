/** One line of the input, or why there is none. */
export type Line = { text: string } | { problem: 'too_long' | 'not_text' };

const NEWLINE = 10;
const RETURN = 13;

/** Splits the input into lines without ever holding more than one of the longest allowed ones in memory. */
export async function* linesOf(input: NodeJS.ReadableStream, longest: number): AsyncGenerator<Line> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Buffer[] = [];
  let size = 0;
  const finish = (): Line[] => {
    const line = Buffer.concat(parts);
    const tooLong = size > longest;
    parts = [];
    size = 0;
    if (tooLong || line.length === 0 || (line.length === 1 && line[0] === RETURN)) return [];
    try {
      return [{ text: decoder.decode(line) }];
    } catch {
      return [{ problem: 'not_text' }];
    }
  };
  for await (const data of input as AsyncIterable<Buffer | string>) {
    let chunk = typeof data === 'string' ? Buffer.from(data) : data;
    for (;;) {
      const end = chunk.indexOf(NEWLINE);
      const piece = end < 0 ? chunk : chunk.subarray(0, end);
      const wasShort = size <= longest;
      size += piece.length;
      if (size <= longest) parts.push(piece);
      else {
        parts = [];
        // Said at once and only once: the end of such a line may never come.
        if (wasShort) yield { problem: 'too_long' };
      }
      if (end < 0) break;
      yield* finish();
      chunk = chunk.subarray(end + 1);
    }
  }
  yield* finish();
}
