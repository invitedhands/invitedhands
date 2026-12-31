import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { type Line, linesOf } from '../../src/mcp/lines.ts';

/** What stands between two newlines, however the pipe cuts it into pieces. */

const LONGEST = 8;
async function read(pieces: (string | Buffer)[]): Promise<Line[]> {
  const input = new PassThrough();
  for (const piece of pieces) input.write(piece);
  input.end();
  const lines: Line[] = [];
  for await (const line of linesOf(input, LONGEST)) lines.push(line);
  return lines;
}
const texts = (...lines: string[]): Line[] => lines.map((text) => ({ text }));

test('a line is the same wherever it is cut, also in the middle of a letter', async () => {
  const whole = Buffer.from('ab\nzwölf\n€\n');
  for (let at = 0; at <= whole.length; at++)
    assert.deepEqual(await read([whole.subarray(0, at), whole.subarray(at)]), texts('ab', 'zwölf', '€'));
  const one = [...whole].map((byte) => Buffer.from([byte]));
  assert.deepEqual(await read(one), texts('ab', 'zwölf', '€'));
});

test('empty lines are nothing, and the last line needs no end', async () => {
  assert.deepEqual(await read(['\n\r\n', 'ab\n\n', 'cd']), texts('ab', 'cd'));
  assert.deepEqual(await read([]), []);
});

test('a line that is too long is said once, before it ends, and the next one is read', async () => {
  const long = { problem: 'too_long' };
  assert.deepEqual(await read(['12345678\n', '123456789\n', 'ok\n']), [
    { text: '12345678' },
    long,
    { text: 'ok' },
  ]);
  assert.deepEqual(await read(['12345', '67890', '12345', '\nok']), [long, { text: 'ok' }]);

  const input = new PassThrough();
  const lines = linesOf(input, LONGEST);
  input.write('123456789');
  assert.deepEqual((await lines.next()).value, long, 'nobody waits for an end that may never come');
  input.destroy();
});

test('what is no text is refused alone', async () => {
  const broken = Buffer.from([0x61, 0xff, 0x0a]);
  assert.deepEqual(await read(['a\n', broken, 'b\n']), [
    { text: 'a' },
    { problem: 'not_text' },
    { text: 'b' },
  ]);
});
