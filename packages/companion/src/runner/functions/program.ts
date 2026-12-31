import type { Counted } from '@invitedhands/interop/assistant';
import { type Ended, openFunctions, SetupSchema } from './open.ts';
import { serve } from './serve.ts';

/**
 * Answers the functions of one assistant, as a process of its own. It is started without any login or key, and Node
 * lets it read nothing on this computer but this program. So a mistake in it, or a trick that works on it, finds
 * nothing private, and not even the project of another job.
 *
 * It gets the job as one line on its input, and after that line the files of the project. It says on its output where
 * the functions are, and later what became of the job. It ends when its input does, so it never outlives the program
 * that started it.
 */

export type Line = { url: string; key: string } | { asked: string } | { ended: Ended; counted: Counted };

const say = (line: Line): void => void process.stdout.write(`${JSON.stringify(line)}\n`);

/** A change can have 256 KB, and some signs count twice when they are written like this. */
const MOST_OF_ONE = 1_000_000;
/** An assistant that a stranger turned around must not fill the disk with its questions. */
const MOST_OF_ALL = 4_000_000;

/** Writes down every call as one line. The log of the job keeps it. */
function notebook(): (name: string, input: unknown) => void {
  let left = MOST_OF_ALL;
  return (name, input) => {
    if (left <= 0) return;
    const line = `${JSON.stringify(name)} ${JSON.stringify(input) ?? ''}`;
    const kept = line.slice(0, Math.min(MOST_OF_ONE, left)).toWellFormed();
    left -= kept.length;
    const missing = line.length - kept.length;
    say({ asked: missing > 0 ? `${kept} (${missing} more characters are left out)` : kept });
    if (left <= 0) say({ asked: 'Whatever it asked after this is left out, because it is too much.' });
  };
}

/** Takes the input apart: one line, then bytes that were counted before, then nothing until it ends. */
class Input {
  readonly #chunks: AsyncIterator<Buffer> = process.stdin[Symbol.asyncIterator]();
  #rest: Buffer = Buffer.alloc(0);

  async #more(): Promise<Buffer> {
    const { done, value } = await this.#chunks.next();
    if (done) throw new Error('the input ended too early');
    return value;
  }

  async line(): Promise<string> {
    const parts: Buffer[] = [];
    for (;;) {
      const chunk = await this.#more();
      const end = chunk.indexOf(10);
      parts.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end < 0) continue;
      this.#rest = chunk.subarray(end + 1);
      return Buffer.concat(parts).toString('utf8');
    }
  }

  async bytes(size: number): Promise<Buffer> {
    const bytes = Buffer.allocUnsafe(size);
    for (let at = 0; at < size; ) {
      if (this.#rest.length === 0) this.#rest = await this.#more();
      const taken = this.#rest.copy(bytes, at);
      this.#rest = this.#rest.subarray(taken);
      at += taken;
    }
    return bytes;
  }

  async end(): Promise<void> {
    while (!(await this.#chunks.next()).done);
  }
}

if (import.meta.main) {
  const input = new Input();
  const setup = SetupSchema.parse(JSON.parse(await input.line()));
  const files = new Map<string, Buffer>();
  for (const [name, size] of setup.project) files.set(name, await input.bytes(size));
  // An input that breaks off is an end as well.
  const over = input.end().catch(() => undefined);
  const { functions, ended, closed, counted } = await openFunctions(setup, files);
  let told = false;
  const tell = (): void => {
    if (!told) say({ ended: ended(), counted: counted() });
    told = true;
  };
  const note = notebook();
  const served = await serve({
    ...functions,
    async call(name, input) {
      const text = await functions.call(name, input);
      const { state } = ended();
      // An answer that tells who the person is stays nowhere, not even on their own computer.
      if (!told) note(name, state === 'stopped' ? '(left out)' : input);
      if (closed()) tell();
      return text;
    },
  });
  say({ url: served.url, key: served.key });
  await over;
  tell();
  served.close();
}
