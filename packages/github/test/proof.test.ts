import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proofText } from '../src/index.ts';
import { isProof } from '../src/proof.ts';

test('the three lines count also when each of them was moved to the right, and nothing else does', () => {
  const [device, board] = ['dev_abc', 'https://board.example'];
  const text = proofText(device, board);
  const moved = text.replaceAll(/^/gm, '  ');
  for (const [name, given] of [
    ['as we show it', text],
    ['moved to the right', moved],
    ['from Windows, with empty lines around', `\r\n${moved.replaceAll('\n', '  \r\n')}\r\n\r\n`],
  ] as const)
    assert.equal(isProof(given, device, board), true, name);
  for (const [name, given] of [
    ['another line before', `I do not own this:\n${moved}`],
    ['another line after', `${moved}\n  but not really`],
    ['an empty line inside', moved.replace('\n', '\n\n')],
    ['on one line', moved.replaceAll('\n', ' ')],
    ['a space inside a word', text.replace('dev_abc', 'dev_ abc')],
    ['a quote', text.replaceAll(/^/gm, '> ')],
  ] as const)
    assert.equal(isProof(given, device, board), false, name);
});
