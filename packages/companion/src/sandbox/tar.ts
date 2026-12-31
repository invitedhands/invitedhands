import type { Tree } from '../workspace/tree.ts';
import { SandboxError } from './errors.ts';

/** A project as a tar archive, for containers in which only a shell and `tar` can be expected. */

const BLOCK = 512;
/** Older than anything that is built from them, so that `make` and others see finished work as current. */
const MODIFIED = Date.UTC(2020, 0, 1) / 1000;

function header(name: Buffer, type: '0' | 'L', size: number, mode: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  const octal = (value: number, at: number, length: number): void => {
    block.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'latin1');
  };
  name.copy(block, 0, 0, 100);
  octal(mode, 100, 8);
  octal(65534, 108, 8);
  octal(65534, 116, 8);
  octal(size, 124, 12);
  octal(MODIFIED, 136, 12);
  block.write('        ', 148, 'latin1');
  block.write(type, 156, 'latin1');
  block.write('ustar  \0', 257, 'latin1');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return block;
}

const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** Without `end`, another archive can follow in the same stream. `folder` goes in front of every name. */
export async function* sourceArchive(
  tree: Tree,
  { end, folder = '' }: { end: boolean; folder?: string },
): AsyncGenerator<Uint8Array, void, undefined> {
  const { files } = await tree.walk();
  for (const [path, entry] of files) {
    const content = await tree.read(path);
    if (content.length !== entry.size) throw new SandboxError('engine', `${path} changed while it was read`);
    const name = Buffer.from(`${folder}${path}`);
    // The way of GNU tar for long names, which every tar for Linux understands.
    if (name.length > 99) {
      const long = Buffer.concat([name, Buffer.alloc(1)]);
      yield Buffer.concat([
        header(Buffer.from('././@LongLink'), 'L', long.length, 0o644),
        long,
        padding(long.length),
      ]);
    }
    yield header(name, '0', content.length, entry.executable ? 0o755 : 0o644);
    yield content;
    yield padding(content.length);
  }
  if (end) yield Buffer.alloc(2 * BLOCK);
}
