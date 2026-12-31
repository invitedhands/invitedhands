import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waysToSecrets } from '../../../packages/companion/src/policy/reaches-secrets.ts';

/** A maintainer looks first at what a workflow with secrets runs. So a doubt means that it reaches them. */
function isHarmless(job: string, head = 'on: [push, pull_request]'): boolean {
  const text = `${head}\npermissions: {contents: read}\njobs:\n  test:\n${job}`;
  return waysToSecrets(text).length === 0;
}
/** As GitHub writes an expression. */
const value = (inner: string): string => `\${{ ${inner} }}`;
const step = (more: string): string =>
  `    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n${more}`;

test('control: tests that only read the code are harmless, and a secret is not', () => {
  assert.equal(isHarmless(step('')), true);
  assert.equal(isHarmless(step(`        env: {KEY: "${value('secrets.KEY')}"}\n`)), false);
});

test('a runner that a matrix adds or a run that has the secrets is not harmless', () => {
  const matrix = (include: string): string =>
    `    strategy: {matrix: {os: [ubuntu-latest], include: ${include}}}\n    runs-on: ${value('matrix.os')}\n    steps: [{run: x}]\n`;
  assert.equal(isHarmless(matrix('[{os: my-computer}]')), false);
  assert.equal(isHarmless(matrix(`"${value('fromJSON(vars.MORE)')}"`)), false);
  for (const event of ['pull_request_target', 'workflow_run', 'status'])
    assert.equal(isHarmless(step(''), `on: {${event}: {}}`), false, event);
});

test('a secret is found in whatever way YAML writes the word', () => {
  const ways = {
    'a letter as a number': `        env: {KEY: "${value('\\x73ecrets.KEY')}"}\n`,
    'a word over two lines': `        env:\n          KEY: "${value('sec\\\n            rets.KEY')}"\n`,
  };
  assert.deepEqual(
    Object.entries(ways).flatMap(([why, more]) => (isHarmless(step(more)) ? [why] : [])),
    [],
  );
});
