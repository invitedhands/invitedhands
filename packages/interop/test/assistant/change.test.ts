import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyFileChange, type Changeset, PLATFORM_LIMITS } from '@invitedhands/protocol';
import type { Assistant } from '../../src/assistant/index.ts';
import { COMMIT, PROJECT, writer } from './helpers.ts';

const DONE = { summary: 'Changed one value.', give_up_reason: null };

async function ready(files: string[] = ['src/parse.js'], options = {}): Promise<Assistant> {
  const assistant = await writer(options);
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files });
  return assistant;
}

const said = async (files: object[], read?: string[], options = {}): Promise<string> =>
  (await ready(read, options)).call('hand_in', { ...DONE, files });

const result = (assistant: Assistant): Changeset => {
  assert.ok(assistant.outcome.state === 'change' && assistant.outcome.changeset);
  return assistant.outcome.changeset;
};

const edit = (old: string, now: string) => ({ old, new: now });

test('edits, a new file and a deletion become one change that fits the project exactly', async () => {
  const assistant = await ready(['src/parse.js', 'README.md']);
  const files = [
    { path: 'src/parse.js', edits: [edit('const v40 = 40;', 'const v40 = 41;'), edit('v2 = 2', 'v2 = 3')] },
    { path: 'src/new.js', text: 'export const a = 1;\n' },
    { path: 'README.md', remove: true },
  ];
  assert.match(await assistant.call('hand_in', { ...DONE, files }), /^Accepted/);
  const { baseline_commit, files: changes } = result(assistant);
  assert.equal(baseline_commit, COMMIT);
  assert.deepEqual(
    changes.map(({ path, op }) => [path, op]),
    [
      ['README.md', 'delete'],
      ['src/new.js', 'add'],
      ['src/parse.js', 'modify'],
    ],
  );
  const before = PROJECT['src/parse.js'] as string;
  assert.equal(
    await applyFileChange(changes[2]!, before),
    before.replace('v40 = 40', 'v40 = 41').replace('v2 = 2', 'v2 = 3'),
  );
});

test('the text to replace occurs exactly once, and edits do not touch each other', async () => {
  const path = 'src/parse.js';
  const wrong = async (...edits: object[]): Promise<string> => said([{ path, edits }]);
  assert.match(
    await wrong(edit('const v', 'let v')),
    /files 1, edits 1, old: This text has to occur exactly once/,
  );
  assert.match(await wrong(edit('nowhere', 'x')), /exactly once/);
  assert.match(await wrong(edit('v40 = 40', 'a'), edit('40 = 40;', 'b')), /touches the same place/);
  assert.match(await wrong(edit('v40 = 40', 'v40 = 40')), /This changes nothing/);
});

test('a file that was not shown completely is neither changed nor removed', async () => {
  const change = { path: 'src/long.js', edits: [edit('const v6000 = 6000;', 'x')] };
  for (const file of [change, { path: 'src/long.js', remove: true }])
    assert.match(await said([file], ['src/long.js']), /Read this file completely/);
  assert.match(await said([change], ['README.md']), /Read this file completely/);
  assert.match(
    await said([{ path: 'src/wide.js', edits: [edit('const table', 'x')] }], ['src/wide.js']),
    /cannot be shown completely/,
  );
});

test('a whole new text is only taken for a new file', async () => {
  for (const path of ['src/parse.js', 'SRC/Parse.js', 'src/parse.js/a.js', 'src'])
    assert.match(await said([{ path, text: 'x\n' }]), /exists already/, path);
});

test('files that are off limits, and names that are no files, are refused', async () => {
  const mayChange = (path: string): boolean => !path.startsWith('.github/');
  for (const [path, sentence] of [
    ['AGENTS.md', /do not allow/],
    ['.github/workflows/x.yml', /do not allow/],
    ['../outside.js', /cannot have this name/],
    ['/etc/cron.d/x', /cannot have this name/],
    ['.git/hooks/pre-commit', /cannot have this name/],
    ['src\\x.js', /cannot have this name/],
  ] as const)
    assert.match(await said([{ path, text: 'x\n' }], undefined, { mayChange }), sentence, path);
  assert.match(await said([{ path: 'src/none.js', remove: true }]), /There is no file with this name/);
});

test('each file has one action and stands there once', async () => {
  assert.match(await said([{ path: 'a.js' }]), /exactly one of/);
  assert.match(await said([{ path: 'a.js', text: 'x', remove: true }]), /exactly one of/);
  assert.match(
    await said([
      { path: 'a.js', text: 'x' },
      { path: 'A.js', text: 'y' },
    ]),
    /files 2: This file stands in the answer more than once/,
  );
});

test('giving up is an answer, but not together with a change', async () => {
  const give_up_reason = 'The issue is solved already.';
  const assistant = await ready();
  assert.match(
    await assistant.call('hand_in', { ...DONE, give_up_reason, files: [{ path: 'a.js', text: 'x' }] }),
    /Either change at least one file/,
  );
  assert.match(await assistant.call('hand_in', { ...DONE, files: [] }), /Either change at least one file/);
  assert.match(await assistant.call('hand_in', { ...DONE, give_up_reason, files: [] }), /^Accepted/);
  assert.ok(assistant.outcome.state === 'change' && assistant.outcome.changeset === null);
});

test('line breaks of Windows stay as they are', async () => {
  const assistant = await ready(['src/windows.js']);
  const files = [{ path: 'src/windows.js', edits: [edit('one();\ntwo();', 'one();\nmore();\ntwo();')] }];
  assert.match(await assistant.call('hand_in', { ...DONE, files }), /^Accepted/);
  const after = await applyFileChange(result(assistant).files[0]!, PROJECT['src/windows.js'] as string);
  assert.equal(after, 'one();\r\nmore();\r\ntwo();\r\nthree();\r\n');
});

test('private words are found in new lines, in names of files and in the summary', async () => {
  const email = 'jo.example-person@mail.test-provider.dev';
  const hex = Buffer.from(email).toString('hex');
  for (const [files, summary] of [
    [[{ path: 'a.js', text: `// ${email}\n` }], 'x'],
    [[{ path: 'src/parse.js', edits: [edit('v2 = 2', hex)] }], 'x'],
    [[{ path: `docs/${email}.md`, text: 'x\n' }], 'x'],
    [[{ path: 'a.js', text: 'x\n' }], `By ${email}`],
  ] as const) {
    const assistant = await ready();
    assert.match(await assistant.call('hand_in', { ...DONE, summary, files }), /^Closed/);
    assert.equal(assistant.outcome.state === 'stopped' && assistant.outcome.reason, 'private');
    assert.ok(!JSON.stringify(assistant.outcome).includes(email));
  }
});

test('lines that were in the file before are nobody’s secret', async () => {
  const files = {
    ...PROJECT,
    'package.json': '{\n  "author": "someone@company.org",\n  "version": "1"\n}\n',
  };
  const assistant = await ready(['package.json'], { files });
  const change = [{ path: 'package.json', edits: [edit('"version": "1"', '"version": "2"')] }];
  assert.match(await assistant.call('hand_in', { ...DONE, files: change }), /^Accepted/);
});

test('nothing of a refused change is kept', async () => {
  const assistant = await ready();
  const files = [{ path: 'a.js', text: 'see https://evil.io/x\n' }];
  for (let index = 0; index < 3; index++) await assistant.call('hand_in', { ...DONE, files });
  assert.equal(assistant.outcome.state, 'refused');
  assert.ok(!JSON.stringify(assistant.outcome).includes('evil'));
});

test('a change that is too large says so, and names the file when it is one file alone', async () => {
  const line = 'x'.repeat(10_001);
  assert.match(
    await said([{ path: 'src/parse.js', edits: [edit('v2 = 2', line)] }]),
    /- files 1: This is larger than a change may be/,
  );
  // Each step is small enough alone.
  const assistant = await ready();
  const files = Array.from({ length: PLATFORM_LIMITS.maxFiles }, (_, n) => ({
    path: `new/${n}.js`,
    text: 'a\n',
  }));
  await assistant.call('hand_in', { ...DONE, files, finished: false });
  const more = { ...DONE, files: [{ path: 'new/more.js', text: 'a\n' }] };
  assert.match(await assistant.call('hand_in', more), /- answer: This is larger than a change may be/);
});
