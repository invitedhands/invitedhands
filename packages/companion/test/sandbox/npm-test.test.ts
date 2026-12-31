import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintNpmProject } from '../../src/sandbox/npm-project.ts';

const problems = (script: string, name = 'demo'): string[] =>
  lintNpmProject(JSON.stringify({ name, scripts: { test: script } }), null).problems;

test('a test script cannot --import the project itself, whose files would run next to the reporter', () => {
  for (const script of [
    'node --import demo --test',
    'node --import demo/setup.js --test',
    'node --import=demo/setup.js --test',
    'node --import  demo --test',
    'node --import tsx --import=demo --test',
  ])
    assert.match(problems(script).join(), /the project itself/, script);
  assert.match(problems('node --import @a/demo/x --test', '@a/demo').join(), /the project itself/);
  assert.deepEqual(problems('node --import tsx --import=demo-helpers --test'), []);
});
