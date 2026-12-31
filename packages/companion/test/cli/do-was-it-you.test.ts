import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hub } from '../runner/own-helpers.ts';
import { afterReading, content, Program, sentencesOf } from './agent-program.ts';
import type { Answer } from './helpers.ts';
import { doing, LATER, LOGIN, type OwnWorld, ownWorld, START, UPLOAD } from './own-world.ts';

/** Somebody else has the account of the maintainer and changes the project. Their own computer notices it. */

const YOU = /Was this you\?/;
const CLOSE: Answer = [/What do you want\?/, { pick: /Nothing, close/ }];

/** Another history with the same files. Returns the commit from before, which GitHub still has. */
function rewrite({ git }: OwnWorld): string {
  const before = git('rev-parse', 'main');
  git('update-ref', 'refs/heads/other', before);
  git('update-ref', 'refs/heads/main', git('commit-tree', 'main^{tree}', '-m', `not ${before}`));
  return before;
}
function add({ git }: OwnWorld): void {
  git('update-ref', 'refs/heads/main', git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'more'));
}

test('a rewritten main branch is a question before anything starts, and new commits are none', async (t) => {
  const world = ownWorld(t);
  const { person, told, git } = world;
  await person.run(doing('12'), [START, LOGIN, LATER]);
  add(world);
  await person.run(doing('Say it better, please.'), [START, LATER]);
  const before = rewrite(world);
  const runs = told.length;
  const no = await person.run(doing('Say it once more.'), [START, [YOU, 'no']]);
  assert.match(no.text, /does not hold the commit any more that was its last one then/);
  assert.match(no.text, new RegExp(`Before: ${before}\\n +Now: +${git('rev-parse', 'main')}`));
  assert.match(no.text, new RegExp(`/octo/demo/compare/${before}\\.\\.\\.[0-9a-f]{40}`));
  assert.match(
    no.text,
    /Nothing was started or uploaded\.[\s\S]*begin with your email account[\s\S]*invitedhands emergency/,
  );
  assert.equal(told.length, runs);
  await person.run(doing('--go-on'), [[YOU, 'yes'], LATER]);
  assert.ok(told.length > runs);
  await person.run(doing('Say it a last time.'), [START, LATER]);
});

test('it is asked again right before an upload, and even after a yes nothing old comes along', async (t) => {
  const world = ownWorld(t);
  const { person, sent, branches } = world;
  await person.run(doing('12'), [START, LOGIN, LATER]);
  rewrite(world);
  const LOOK: Answer = [/What do you want\?/, { pick: /Issue 12: a change is ready/ }];
  const no = await person.run(doing(), [LOOK, UPLOAD, [YOU, 'no'], CLOSE]);
  assert.match(no.text, /What your AI has finished stays here until then/);
  const yes = await person.run(doing(), [LOOK, UPLOAD, [YOU, 'yes'], CLOSE]);
  assert.match(yes.text, /does not hold the commit any more that this work began with/);
  assert.deepEqual([sent.length, branches().toSorted()], [0, ['main', 'other']]);
});

test('another main branch is a question too, and without an answer of GitHub nothing starts', async (t) => {
  const world = ownWorld(t);
  const { person, main, git, told } = world;
  await person.run(doing('12'), [START, LOGIN, LATER]);
  git('branch', 'theirs', 'main');
  main.name = 'theirs';
  const asked = await person.run(doing('Say it better, please.'), [START, [YOU, 'no']]);
  assert.match(asked.text, /The main branch was main, and now it is theirs\./);
  main.name = 'gone';
  const runs = told.length;
  const { code, text } = await person.run(doing('--go-on'));
  assert.equal(code, 6, text);
  assert.match(text, /GitHub gave no answer that can be used\. Nothing was done\./);
  assert.equal(told.length, runs);
});

test('another project under the same name is a question, and the same one under another name is named', async (t) => {
  const { person, main, told } = ownWorld(t);
  await person.run(doing('12'), [START, LOGIN, LATER]);
  const runs = told.length;
  main.now = { id: 8 };
  const other = await person.run(doing('Say it better, please.'), [START, [YOU, 'no']]);
  assert.match(other.text, /Another project has this name now\./);
  main.now = { name: 'demo-2' };
  for (const args of [['12'], ['--go-on']]) {
    const { code, text } = await person.run(doing(...args));
    assert.equal(code, 1, text);
    assert.match(text, /octo\/demo is called octo\/demo-2 at GitHub now\. Please use that name\./);
  }
  assert.equal(told.length, runs);
});

test('in an assistant the question fits a form, and the model learns nothing from it', async (t) => {
  const world = ownWorld(t, { github: hub({ issues: { 12: {}, 15: {} } }) });
  await world.person.run(doing('12'), [START, LOGIN, LATER]);
  rewrite(world);
  const runs = world.told.length;
  const program = await new Program(world.person, { version: '2025-11-25' }).start();
  program.answers.push(afterReading(/^Yes, start$/), afterReading(/^No$/), afterReading(/^Close this$/));
  const { said } = content(await program.call('let_my_ai_work', { repository: 'octo/demo', issues: [15] }));
  assert.deepEqual(said, ['Issue 15 is not finished, and goes on where it stopped.']);
  const seen = sentencesOf(...program.forms);
  assert.match(seen, /Was this you\? The main branch of octo\/demo was replaced or rewritten\./);
  assert.match(seen, /Every step in the right order, with its address: invitedhands emergency/);
  assert.equal(world.told.length, runs);
  await program.close();
});
