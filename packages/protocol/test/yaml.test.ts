import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLATFORM_LIMITS, readYaml } from '../src/index.ts';

const problem = (text: string): string => {
  const read = readYaml(text);
  return read.ok ? '' : read.problems.join();
};

test('a file means one thing only, however it is written', () => {
  assert.deepEqual(readYaml('a: 1\nb: {c: [x, "y"]}\n'), { ok: true, value: { a: 1, b: { c: ['x', 'y'] } } });
  assert.match(problem('enabled: false\nenabled: true\n'), /"enabled" appears twice/);
  assert.match(problem('a: {b: 1, "b": 2}\n'), /"b" appears twice/);
  // As data these are the same name, and the second one would win without a word.
  assert.match(problem('1: no\n"1": yes\n'), /"1" appears twice/);
  assert.match(problem('1: no\n1e0: yes\n'), /"1" appears twice/);
  assert.match(problem('? [a]\n: 1\n'), /a list or a map/);
  for (const text of ['a: &x 1\nb: *x\n', 'a: !custom 1\n', 'a: [\n', 'a: 1\n---\nb: 2\n'])
    assert.notEqual(problem(text), '', text);
  // `<<` is an ordinary name, so it cannot bring in settings from elsewhere.
  assert.deepEqual(readYaml('<<: {a: 1}\n'), { ok: true, value: { '<<': { a: 1 } } });
});

test('thousands of names in a small file are refused without comparing each with every other', () => {
  let names = '';
  for (let index = 0; names.length < PLATFORM_LIMITS.policyBytes - 40; index++)
    names += `k${index.toString(36)},`;
  const text = `x-a: {${names}}\n`;
  assert.match(problem(text), /more than 2000 entries/);
  const start = process.cpuUsage();
  for (let round = 0; round < 3; round++) problem(text);
  const { user, system } = process.cpuUsage(start);
  // Three quick rounds. Comparing all pairs took more than 400 ms for each of them.
  assert.ok((user + system) / 3000 < 300, `${Math.round((user + system) / 3000)} ms for one`);
});
