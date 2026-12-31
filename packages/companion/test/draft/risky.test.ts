import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { riskyWorkflows } from '../../src/policy/workflows.ts';
import { write } from './projects.ts';

const HARMLESS = 'on: push\njobs: {a: {runs-on: ubuntu-latest, steps: [{run: npm test}]}}\n';
const RISKY = `on: pull_request_target
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - { uses: actions/checkout@v4, with: { ref: "\${{ github.event.pull_request.head.sha }}" } }
`;

test('a workflow with the rights of the project is found behind any number of others', (t) => {
  const many = Array.from({ length: 50 }, (_, index) => [`.github/workflows/a${index}.yml`, HARMLESS]);
  const files = { ...Object.fromEntries(many), '.github/workflows/z.yml': RISKY };
  const found = riskyWorkflows(new Folder(write(t, files)));
  assert.equal(found.length, 1);
  assert.match(found[0]!, /^\.github\/workflows\/z\.yml starts on pull_request_target and seems to fetch/);
});

test('a workflow that nobody could look at is named', (t) => {
  const large = `${RISKY}${`# ${'x'.repeat(98)}\n`.repeat(6000)}`;
  const one = riskyWorkflows(new Folder(write(t, { '.github/workflows/large.yml': large })));
  assert.equal(one.length, 1);
  assert.match(one[0]!, /^\.github\/workflows\/large\.yml could not be read\. So nobody looked/);
  const files = { '.github/workflows/a.yml': large, '.github/workflows/b.yml': large };
  assert.match(riskyWorkflows(new Folder(write(t, files))).join(), /a\.yml and 1 more could not be read/);
});
