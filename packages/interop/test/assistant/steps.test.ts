import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyFileChange, type Changeset } from '@invitedhands/protocol';
import { type Assistant, WORDS } from '../../src/assistant/index.ts';
import { layOver } from '../../src/assistant/view.ts';
import { lines, PRIVATE, PROJECT, view, writer } from './helpers.ts';

/** An author lays edits over the project, looks at them, and hands in at the end. The test plays the author. */

const PATH = 'src/parse.js';
const DONE = { summary: 'Repaired the value.', give_up_reason: null };
const edit = (old: string, next: string) => ({ path: PATH, edits: [{ old, new: next }] });

async function author(options: Parameters<typeof writer>[0] = {}): Promise<Assistant> {
  const assistant = await writer(options);
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files: [PATH] });
  return assistant;
}
const step = (assistant: Assistant, ...files: object[]): Promise<string> =>
  assistant.call('hand_in', { ...DONE, files, finished: false });
const finish = (assistant: Assistant, ...files: object[]): Promise<string> =>
  assistant.call('hand_in', { ...DONE, files, finished: true });
const read = (assistant: Assistant, question: object = { files: [PATH] }): Promise<string> =>
  assistant.call('read_project', question);
const result = ({ outcome }: Assistant): Changeset | null => {
  assert.ok(outcome.state === 'change');
  return outcome.changeset;
};

test('what an author did is counted, and an edit takes nothing out of the count', async () => {
  const assistant = await author();
  await read(assistant, { files: ['README.md', 'src/empty.js', 'src/logo.png', 'not-there.js'] });
  await read(assistant, { files: [PATH], from: 9 });
  await read(assistant, { find: 'v30', side: 'after' });
  await step(assistant, edit('v30 = 30', 'v30 = 31'));
  await step(assistant, edit('not there', 'x'));
  const seen = { shown: { parts: 1, of: 1 }, files_opened: 2, searches: 0, sent_back: 0 };
  assert.deepEqual(assistant.counted, seen, 'there was no state `after`, and a step is not the end');
  await read(assistant, { find: 'v30', side: 'after' });
  await finish(assistant, edit('not there', 'x'));
  await read(assistant);
  await finish(assistant, edit('v30 = 31', 'v30 = 32'));
  assert.equal(assistant.outcome.state, 'change');
  assert.deepEqual(assistant.counted, { ...seen, searches: 1, sent_back: 1 });
});

test('an author sees the own edits, and the change compares with the project itself', async () => {
  const assistant = await author();
  assert.match(await read(assistant, { files: [PATH], side: 'after' }), /only the state `before`/);
  assert.match(await step(assistant, edit('v30 = 30', 'v30 = 31')), /not handed in yet.* 9 more times/);
  assert.equal(assistant.outcome.state, 'open');
  assert.match(await read(assistant), /\tconst v30 = 31;/);
  assert.match(await read(assistant, { files: [PATH], side: 'before' }), /\tconst v30 = 30;/);
  assert.match(
    await step(assistant, edit('v30 = 31', 'v30 = 32'), { path: 'src/new.js', text: 'a();\n' }),
    /8 more/,
  );
  assert.match(await read(assistant, { find: 'v30 = 32' }), /1 places in 1 files/);
  assert.match(await read(assistant, { folder: 'src' }), /new\.js/);
  assert.match(await finish(assistant), /^Accepted/);
  const { files } = result(assistant)!;
  assert.deepEqual(
    files.map(({ path, op }) => [path, op]),
    [
      ['src/new.js', 'add'],
      [PATH, 'modify'],
    ],
  );
  const before = PROJECT[PATH] as string;
  assert.equal(await applyFileChange(files[1]!, before), before.replace('v30 = 30', 'v30 = 32'));
});

test('a file has to be read again after an edit, because it is another text now', async () => {
  const assistant = await author();
  await step(assistant, edit('v30 = 30', 'v30 = 31'));
  assert.ok((await step(assistant, edit('v31 = 31', 'v31 = 32'))).includes(WORDS.read_again));
  assert.ok((await finish(assistant, edit('v31 = 31', 'v31 = 32'))).includes(WORDS.read_again));
  await read(assistant);
  assert.match(await finish(assistant, edit('v31 = 31;', 'v31 = 32;')), /^Accepted/);
  const [file] = result(assistant)!.files;
  assert.deepEqual(file!.hunks.flatMap(({ add }) => add).length, 2);
});

test('what is refused in a step is not laid over the project, and uses up no try', async () => {
  const assistant = await author();
  for (let at = 0; at < 5; at++) assert.match(await step(assistant, edit('nowhere', 'x')), /exactly once/);
  assert.match(await step(assistant, { path: 'src/new.js' }), /exactly one of/);
  assert.match(await step(assistant), /Either change/);
  assert.match(await read(assistant, { files: [PATH], side: 'after' }), /only the state `before`/);
  assert.match(await finish(assistant, edit('v30 = 30', 'v30 = 31')), /^Accepted/);
});

test('the steps have an end, and handing in is still possible after it', async () => {
  const assistant = await author();
  for (let at = 0; at < 10; at++) {
    await step(assistant, edit(`v30 = ${30 + at}`, `v30 = ${31 + at}`));
    await read(assistant);
  }
  assert.match(await step(assistant, edit('v30 = 40', 'v30 = 41')), /^You cannot lay more edits/);
  assert.match(await finish(assistant), /^Accepted/);
  assert.match(result(assistant)!.files[0]!.hunks[0]!.add.join(), /v30 = 40/);
});

test('steps that take each other back leave no change behind', async () => {
  const assistant = await author();
  await step(assistant, edit('v30 = 30', 'v30 = 31'), { path: 'src/new.js', text: 'a();\n' });
  await read(assistant, { files: [PATH, 'src/new.js'] });
  assert.match(
    await finish(assistant, edit('v30 = 31', 'v30 = 30'), { path: 'src/new.js', remove: true }),
    /changes nothing/,
  );
  const other = await author();
  await step(other, edit('v30 = 30', 'v30 = 31'));
  const gaveUp = { ...DONE, files: [], give_up_reason: 'It needs a decision first.' };
  assert.match(await other.call('hand_in', gaveUp), /^Accepted/);
  assert.equal(result(other), null);
});

test('an author can take everything back in a step and begin again', async () => {
  const assistant = await author();
  await step(assistant, edit('v30 = 30', 'v30 = 31'));
  await read(assistant);
  assert.match(await step(assistant, edit('v30 = 31', 'v30 = 30')), /^Laid over/);
  assert.match(await finish(assistant), /Either change/);
  // The file was read before, and it is that text again.
  assert.match(await finish(assistant, edit('v31 = 31', 'v31 = 32')), /^Accepted/);
  const other = await author();
  await step(other, { path: 'src/new.js', text: 'a();\n' });
  await read(other, { files: ['src/new.js'] });
  await step(other, { path: 'src/new.js', remove: true });
  assert.match(await step(other, { path: 'src/new.js', text: 'b();\n' }), /^Laid over/);
});

test('a file cannot be written anew by removing it first', async () => {
  const assistant = await author();
  await step(assistant, { path: PATH, remove: true });
  assert.match(await read(assistant), /missing/);
  assert.ok((await finish(assistant, { path: PATH, text: 'short();\n' })).includes(WORDS.file_exists));
});

test('private words are found in every step, also when their halves stand in two of them', async () => {
  const [name, host] = PRIVATE.email.split('@') as [string, string];
  const whole = await author();
  assert.match(await step(whole, edit('v30 = 30', `v30 = "${PRIVATE.email}"`)), /^Closed/);
  assert.ok(whole.outcome.state === 'stopped' && whole.outcome.reason === 'private');
  const halves = await author();
  assert.match(await step(halves, edit('v30 = 30', `v30 = "${host}"`)), /^Laid over/);
  await read(halves);
  assert.match(await step(halves, edit('const v29', `// ${name}@\nconst v29`)), /^Closed/);
  const broken = await author();
  const input = { summary: 1, files: [{ [PRIVATE.email]: 1 }], finished: false };
  assert.match(await broken.call('hand_in', input), /^Closed/);
});

test('halves are found in files of different steps, in lines and in names, whichever comes first', async () => {
  const [name, host] = PRIVATE.email.split('@') as [string, string];
  const [half, rest] = [name.slice(0, 4), `${name.slice(4)}-at-${host}`];
  for (const [first, second] of [
    [
      { path: 'a.js', text: `${half}\n` },
      { path: 'b.js', text: `${rest}\n` },
    ],
    [
      { path: 'b.js', text: `${half}\n` },
      { path: 'a.js', text: `${rest}\n` },
    ],
    [
      { path: `x/${half}`, text: 'a\n' },
      { path: `${rest}/y`, text: 'b\n' },
    ],
  ] as const)
    for (const [one, two] of [
      [first, second],
      [second, first],
    ] as const) {
      const assistant = await author();
      assert.match(await step(assistant, one), /^Laid over/, one.path);
      assert.match(await step(assistant, two), /^Closed/, `${one.path}, then ${two.path}`);
    }
});

test('the name of a file and its first line are read together, also next to other files', async () => {
  const [name, host] = PRIVATE.email.split('@') as [string, string];
  const other = { path: 'b.js', text: 'b();\n' };
  const both = { path: `x/${name.slice(0, 4)}`, text: `${name.slice(4)}-at-${host}\n` };
  assert.match(await finish(await author(), other, both), /^Closed/);
  assert.match(await finish(await author(), both, other), /^Closed/);
});

test('an edit that does not fit is looked at as well, and a line that it only repeats is not', async () => {
  const wrongEdit = await author();
  assert.match(await step(wrongEdit, edit('nowhere', `x\n${PRIVATE.email}`)), /^Closed/);
  assert.ok(wrongEdit.outcome.state === 'stopped' && wrongEdit.outcome.reason === 'private');
  const badName = await author();
  assert.match(await finish(badName, { path: '../x', text: PRIVATE.email }), /^Closed/);
  // The person's own project has their address in it.
  const own = await author();
  assert.match(
    await step(own, edit(`// ${PRIVATE.email}\nnowhere`, `// ${PRIVATE.email}\nx`)),
    /exactly once/,
  );
});

test('an address does not become known by writing it into the project and reading it again', async () => {
  // In code it ends at the quote and leads to an example. On a page all of it is one address.
  const address = 'https://example.com"@evil.io/';
  const assistant = await author();
  assert.match(await step(assistant, edit('v30 = 30', `v30 = "${address}"`)), /^Laid over/);
  assert.ok((await read(assistant)).includes(address));
  await read(assistant, { find: 'evil' });
  const said = await assistant.call('hand_in', {
    ...DONE,
    summary: `See ${address}`,
    files: [],
    finished: true,
  });
  assert.ok(said.includes(`- summary: ${WORDS.address}`));
  // What stood in the file before may be named, also when it was only read after an edit.
  const files = { ...PROJECT, [PATH]: `// https://good.org/a\n${lines(60)}` };
  const other = await author({ before: view(files).project });
  await step(other, edit('v30 = 30', 'v30 = 31'));
  await read(other);
  const named = { ...DONE, summary: 'See https://good.org/a', files: [], finished: true };
  assert.match(await other.call('hand_in', named), /^Accepted/);
});

test('rules for files count in every step', async () => {
  const assistant = await author({ mayChange: (path) => path !== 'src/secret.js' });
  assert.match(await step(assistant, { path: 'src/secret.js', text: 'x\n' }), /do not allow a change/);
  assert.match(await step(assistant, { path: 'AGENTS.md', remove: true }), /do not allow a change/);
});

test('files are found by letters in their name', async () => {
  const assistant = await author();
  const found = await read(assistant, { name: 'PARSE' });
  assert.match(found, /Files 1 to 1 of 1 with these letters/);
  assert.match(found, /\nsrc\/parse\.js\n/);
  assert.match(await read(assistant, { name: 'src/w' }), /1 to 2 of 2/);
  assert.match(await read(assistant, { name: '.*' }), /No file has these letters/);
  assert.match(await read(assistant, { name: 'readme', below: 'src' }), /No file has these letters/);
  assert.match(await read(assistant, { name: 'a', find: 'b' }), /^Not understood/);
  const many = Object.fromEntries(Array.from({ length: 2500 }, (_, at) => [`many/file-${at}.js`, '']));
  const large = await writer({ before: view(many).project });
  const first = await large.call('read_project', { name: 'file-' });
  assert.match(first, /1 to 1000 of 2500[\s\S]*Ask again with `from` 1001/);
  assert.match(await large.call('read_project', { name: 'file-', from: 2001 }), /2001 to 2500 of 2500/);
});

test('a file that a step removed or added is so for the next one', async () => {
  const assistant = await author();
  await step(assistant, { path: PATH, remove: true }, { path: 'src/new.js', text: 'let a;\n' });
  const names = await read(assistant, { folder: 'src', side: 'after' });
  assert.ok(names.includes('new.js') && !names.includes('parse.js'), names);
  const now = layOver(view().project, new Map([[PATH, null]]));
  assert.equal(await now.read(PATH), null);
});
