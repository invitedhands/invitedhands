import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { Cancelled } from '../../src/errors.ts';
import { copyText, StreamPrompter } from '../../src/terminal.ts';

/** A keyboard and a screen that remember whether the terminal shows what is typed. */
function terminal(isTTY = true) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: (on: boolean) => raw.push(on) });
  const output = new PassThrough();
  const seen: string[] = [];
  output.on('data', (chunk) => seen.push(String(chunk)));
  return { raw, input, seen, prompter: new StreamPrompter(input, output, true) };
}
const soon = () => new Promise((resolve) => setImmediate(resolve));

test('a secret is read without the screen, between two ordinary questions', async () => {
  const { raw, input, seen, prompter } = terminal();
  const before = prompter.line('Name? ');
  input.write('ada\n');
  assert.equal(await before, 'ada');

  const secret = prompter.hidden('Token? ');
  assert.deepEqual(raw, [true]);
  input.write('\u001b[200~sekreT');
  await soon();
  input.write('x\u007f1\u001b[201~\u001b[A\r');
  assert.equal(await secret, 'sekreT1');
  assert.deepEqual(raw, [true, false], 'and the terminal is as before');

  const after = prompter.line('More? ');
  await soon();
  input.write('yes\n');
  assert.equal(await after, 'yes');
  assert.equal(seen.join(''), 'Name? Token? \nMore? ');
});

test('Ctrl+C, a closed prompt and the end of the input end a hidden question', async () => {
  for (const end of [
    ({ input }: ReturnType<typeof terminal>) => void input.write('half\u0003'),
    ({ prompter }: ReturnType<typeof terminal>) => prompter.close(),
    ({ input }: ReturnType<typeof terminal>) => void input.end(),
  ]) {
    const it = terminal();
    const answer = it.prompter.hidden('Token? ');
    end(it);
    await assert.rejects(answer, Cancelled);
    assert.deepEqual(it.raw, [true, false]);
  }
});

test('where the input cannot be hidden, nothing is asked', async () => {
  const { seen, prompter } = terminal(false);
  await assert.rejects(prompter.hidden('Token? '), /cannot hide what you type/);
  assert.deepEqual(seen, []);
});

test('an input that ended before stays ended', async () => {
  const { input, prompter } = terminal();
  const first = prompter.line('Name? ');
  input.end();
  await assert.rejects(first, Cancelled);
  await assert.rejects(prompter.hidden('Token? '), Cancelled);
});

test('text to copy stays exact, and only a line that hides something is written out', () => {
  const plain = 'a:\tb  \n# 👍🏽 ok\u200c';
  assert.equal(copyText(`${plain}\n# x\u001b[2J\n\n`), `a:\tb  \n# 👍🏽 ok\\u{200c}\n# x\\u{1b}[2J`);
});
