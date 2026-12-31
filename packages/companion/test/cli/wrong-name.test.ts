import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { POLICY_PATH } from '@invitedhands/protocol';
import { wrongNameHere } from '../../src/policy/wrong-name.ts';
import { linkFolder } from '../system.ts';
import { visit } from './browser.ts';
import { type Answer, HEAD, Person, put } from './helpers.ts';
import { FIRST, queueProject } from './queue-project.ts';
import { at, board } from './result-list.ts';

/** A policy that nobody finds, because its file is called something else. The fake GitHub shows it like the real one. */

const POLICY = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
const SAYS = (found: string) => `Your file is called ${found}. Rename it to ${POLICY_PATH}, then it counts.`;

function published(files: Record<string, string>) {
  const github = new FakeGitHub();
  github.addRepo({ owner: 'acme', name: 'queue', head: HEAD, files });
  const refusal = { status: 422, code: 'no', says: 'policy_missing' };
  return board([], undefined, { known: [], github, refusal });
}

test('on this computer: what is close enough is named, the right one and strangers are not', (t) => {
  for (const [name, found] of [
    ['.github/ai-contributions.yaml', true],
    ['ai-contributions.yml', true],
    ['.github/ai-contribution.yml', true],
    ['AI_Contributions.YAML', true],
    ['.github/ai-policy.yml', false],
    ['.github/ISSUE_TEMPLATE/ai-contribution.yml', false],
    ['docs/ai-contributions.yml', false],
  ] as const) {
    const { person } = queueProject(t);
    const root = path.join(person.home, 'other');
    put(path.join(root, name), POLICY);
    assert.equal(wrongNameHere(root), found ? SAYS(name) : null, name);
    put(path.join(root, POLICY_PATH), POLICY);
    assert.equal(wrongNameHere(root), null, 'the right one is there as well');
  }
});

test('a folder that leads elsewhere is not looked into', (t) => {
  const { person } = queueProject(t);
  const [root, target] = [path.join(person.home, 'other'), path.join(person.home, 'elsewhere')];
  put(path.join(target, 'ai-contributions.yaml'), POLICY);
  mkdirSync(root);
  linkFolder(target, path.join(root, '.github'));
  assert.equal(wrongNameHere(root), null);
});

test('policy check and the setup say it, at the terminal and on the page', async (t) => {
  const { person, repo } = queueProject(t);
  put(path.join(repo, POLICY_PATH), POLICY);
  const wrong = '.github/ai-contributions.yaml';
  renameSync(path.join(repo, POLICY_PATH), path.join(repo, wrong));
  const none = await person.run(['policy', 'check'], [], false, { cwd: repo });
  assert.equal(none.code, 2);
  assert.ok(none.text.includes(SAYS(wrong)), none.text);
  const named = await person.run(['policy', 'check', wrong], [], false, { cwd: repo });
  assert.match(
    named.text,
    /is valid\.[\s\S]*Please check: Your file is called \.github\/ai-contributions\.yaml\./,
  );

  const stop: Answer = [/What now\?/, { pick: /Stop without saving/ }];
  const setup = await person.run(['policy', 'init', repo], [...FIRST, stop]);
  assert.ok(setup.text.includes(`${SAYS(wrong)}\nIt was not read`), setup.text);

  const { browser } = await visit(t, person);
  await browser.get(`${browser.base}my-project`);
  await browser.press('Continue', { folder: repo });
  assert.ok(browser.text.includes(`${SAYS(wrong)} It was not read`), browser.text);
});

test('at GitHub: inbox, preview and register say it, and nothing when the file is simply not there', async (t) => {
  const { fetch } = published({ 'ai-contributions.yml': POLICY });
  const person = new Person(t, 'mona', { fetch });
  for (const args of [
    ['inbox', 'acme/queue', ...at],
    ['policy', 'preview', 'acme/queue'],
    ['projects', 'register', 'acme/queue', ...at],
  ]) {
    const { text } = await person.run(args, [], false);
    assert.ok(text.includes(SAYS('ai-contributions.yml')), `${args.join(' ')}\n${text}`);
  }
  const without = new Person(t, 'mona', { fetch: published({ 'README.md': 'Hello' }).fetch });
  const { text } = await without.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(text, /has no `\.github\/ai-contributions\.yml`[\s\S]*policy init/);
  assert.doesNotMatch(text, /is called/);
});
