import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OwnStore, ownFolder } from '../../src/maintainer/own-store.ts';
import { doing, LATER, LOGIN, MANY, ownWorld, REPO, START, UPLOAD } from './own-world.ts';

/** A maintainer's own AI on their own project, from the command to the pull request. No real AI and no real GitHub. */

test('from an issue to a pull request: one yes before the start, and one for exactly the change', async (t) => {
  const { person, branches, sent, told } = ownWorld(t);
  const { code, text } = await person.run(doing('12'), [START, LOGIN, UPLOAD]);
  assert.equal(code, 0, text);
  assert.match(text, /The pull request is open: https:\/\/github\.com\/octo\/demo\/pull\/77/);
  assert.equal(branches().length, 2);
  assert.equal(sent.length, 1);
  assert.equal(told.length >= 2, true, 'one wrote and one read');
  const before = text.slice(0, text.indexOf('Should exactly this go up to'));
  const places = [
    /It subtracts\./,
    /Until you say yes, it is only on this computer/,
    /All code of the project can run in its workflows after you merge it/,
    /The change:/,
    /\+ export const sum = \(a, b\) => a \+ b;/,
    /What your AI says about it/,
    /Your AI read this change/,
    /If you say yes:/,
    /The text of the pull request:/,
  ].map((part) => before.search(part));
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
    before,
  );
  assert.ok(!places.includes(-1), `${places}\n${before}`);

  const again = await person.run(doing(), [], true);
  assert.match(again.text, /Issue 12: is at GitHub: https:\/\/github\.com\/octo\/demo\/pull\/77/);
});

test('one question before the start shows every job, who does it, how much it uses and what does not happen', async (t) => {
  const { person, told } = ownWorld(t, { issues: { 12: {}, 15: { title: 'Another one' } } });
  const { code, text } = await person.run(doing('12', '15'), [
    [/work on octo\/demo now\?/, { pick: /First read the text of each/ }],
    [/Issue 12:\n {2}\| .*\n(?: {2}\|.*\n)+\nIssue 15:/, { pick: /No/ }],
  ]);
  assert.deepEqual([code, told.length], [5, 0]);
  for (const part of [
    /Issue 12:\n {4}\| sum is wrong/,
    /Issue 15:\n {4}\| Another one/,
    /Simulated assistant uses your own plan/,
    /reads it with fresh eyes, and a second time when more is at stake/,
    /one job uses it two to nine times, each time for 30 minutes at most/,
    /Nothing goes up before you have read the change and said yes once more/,
    /Nobody else checks it, and our noticeboard is not asked/,
  ])
    assert.match(text, part);
});

test('a typed sentence is asked about once as well, and everything is in the list afterwards', async (t) => {
  const { person } = ownWorld(t, { issues: { 12: {}, 15: { title: 'Another one' } } });
  await person.run(doing('12', '15'), [MANY, LOGIN, LATER, LATER]);
  const { text } = await person.run(doing('Make sum', 'add its numbers.'), [START, LATER]);
  assert.match(text, /This is what your AI gets to read:\n {2}\| Make sum add its numbers\./);
  assert.match(text, /It stays here\. .*Nothing was uploaded\./);
  const list = await person.run(doing(), [[/What do you want\?/, { pick: /Nothing, close/ }]]);
  for (const line of [/Issue 12: a change is ready/, /Issue 15: a change/, /"Make sum add its numbers\."/])
    assert.match(list.text, line);
});

test('without a yes nothing starts, and an assistant cannot give it', async (t) => {
  const { person, told, github } = ownWorld(t);
  const no = await person.run(doing('12'), [[/work on octo\/demo/, 'no']]);
  assert.deepEqual([no.code, told.length], [5, 0]);
  const asked = github.asked.length;
  for (const [interactive, env] of [
    [false, {}],
    [true, { CLAUDECODE: '1' }],
  ] as const) {
    const { code, text } = await person.run(doing('12'), [], interactive, { env: { ...person.env, ...env } });
    assert.equal(code, 4, text);
    assert.match(text, /needs a person at a terminal/);
  }
  assert.equal(github.asked.length, asked, 'nobody is even asked about the issue');
  assert.equal(new OwnStore(person.paths, () => 0).project(REPO), null);
});

test('one word is a slip of the hand, and the message shows how it is meant', async (t) => {
  const { person } = ownWorld(t);
  const { code, text } = await person.run(doing('stauts'), []);
  assert.equal(code, 2);
  assert.match(text, /Say in a sentence .*\n.*do 12\n.*do "Sort the list by date"/);
  assert.equal((await person.run(doing('--check', 'sort', 'it'), [])).code, 2);
});

test('words that sound like a hole stop first, with the private way at GitHub', async (t) => {
  const { person, told } = ownWorld(t);
  const { text } = await person.run(doing('Close the security hole in the login'), [
    [/Is it about a hole/, 'yes'],
  ]);
  assert.match(text, /github\.com\/octo\/demo\/security\/advisories\/new/);
  assert.equal(told.length, 0);
});

test('without "gh" the person types who made the commit, and Git asks for the login', async (t) => {
  const { person, branches } = ownWorld(t, { gh: false });
  const { text } = await person.run(doing('12'), [
    START,
    [/What should happen with this change for octo\/demo\?/, { pick: /Go on to the upload/ }],
    [/Name:/, 'Octo'],
    [/Address:/, 'octo@example.com'],
    [/Should exactly this go up to octo\/demo\?/, 'yes'],
  ]);
  assert.match(text, /gives you a link for a pull request/);
  assert.match(
    text,
    /Open the pull request with this link:\n {2}https:\/\/github\.com\/octo\/demo\/compare\/main\.\.\./,
  );
  assert.equal(branches().length, 2);
});

test('uninstall takes the jobs along', async (t) => {
  const { person } = ownWorld(t);
  await person.run(doing('12'), [START, LOGIN, LATER]);
  const folder = ownFolder(person.paths);
  assert.equal(readdirSync(folder).length, 2);
  assert.ok(existsSync(path.join(folder, 'projects.json')));
  await person.run(['uninstall', '--yes'], [], false);
  assert.equal(existsSync(folder), false);
});
