import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { parsePolicy } from '@invitedhands/protocol';
import { linkFolder } from '../system.ts';
import { content, type Json, Program } from './agent-program.ts';
import { Browser } from './browser.ts';
import { ANSWER, HELP, HIDDEN_SCRIPT, propose, queueProject, withHiddenScript } from './queue-project.ts';

/** The guided setup from inside an agent program. The test plays the model with its tools and, on the page, the person. */

function assistant(t: TestContext, opens = true) {
  const queue = queueProject(t);
  const opened: string[] = [];
  const openBrowser = async (url: string) => opens && opened.push(url) > 0;
  const program = new Program(queue.person, { deps: { openBrowser, cwd: queue.repo } });
  t.after(() => program.close());
  const call = async (name: string, args: Json = {}) => {
    const reply = await program.call(name, args);
    return {
      failed: reply.result!.isError === true,
      said: JSON.stringify(reply.result),
      of: () => content(reply),
    };
  };
  return { ...queue, program, opened, call };
}

test('the assistant suggests, and only the person on the page turns it into a file', async (t) => {
  const { program, opened, call, file, repo } = assistant(t);
  const read = (await call('read_project_for_setup')).of();
  assert.equal(read.project, 'queue');
  assert.equal(read.has_a_file_already, false);
  assert.match(String(read.task), /go test \.\/\.\.\./);

  const first = (await call('suggest_project_setup', { draft: ANSWER })).of();
  assert.equal(first.usable, 7);
  assert.deepEqual(
    (first.only_the_person_can_decide as string[]).map((line) => line.split(':')[0]),
    ['tasks.types', 'submission.mode', 'changes.max_files', 'checks.eligible_labels'],
  );
  assert.match(JSON.stringify(first.not_usable), /the quote is not in CONTRIBUTING\.md/);
  assert.match(String(first.next), /Correct what you can support/);

  // A better draft replaces the first one.
  const proposals = [
    propose('instructions.general', 'Errors are returned, never thrown away.', [
      'CONTRIBUTING.md',
      3,
      'Errors are returned, never thrown away.',
    ]),
    propose('submission.mode', 'verified_only'),
  ];
  const second = (await call('suggest_project_setup', { draft: { proposals, questions: [] } })).of();
  assert.equal(second.usable, 1);
  assert.deepEqual(second.not_usable, []);
  assert.ok(!existsSync(file), 'no tool writes the file');

  const page = await call('open_project_setup');
  assert.equal(page.of().opened, true);
  assert.equal(opened.length, 1);
  const { host, pathname } = new URL(opened[0]!);
  const heard = program.output.join('\n');
  assert.ok(
    !heard.includes(host) && !heard.includes(pathname.slice(1)),
    'the model never learns the address',
  );

  const browser = await Browser.open(opened[0]!);
  assert.match(browser.text, /What would you like\?/, 'the first questions are for the person');
  assert.ok(browser.text.includes(repo));
  assert.doesNotMatch(browser.text, /Write short functions/);

  // The person is at work, so nothing on the page can change behind their back.
  for (const name of ['read_project_for_setup', 'open_project_setup'])
    assert.match(
      (await call(name)).said,
      /The person is working on the policy of a project on the page right now/,
    );
  const late = await call('suggest_project_setup', { draft: ANSWER });
  assert.ok(late.failed);
  await browser.press('Continue', HELP);
  assert.match(browser.text, /Check your policy[\s\S]*Errors are returned/);
  assert.doesNotMatch(browser.text, /Write short functions/);

  // Two clicks in the browser: the answers, and one look at what the assistant found.
  await browser.press('Save to my project', { image: '' });
  const saved = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(saved.ok);
  assert.equal(saved.policy.instructions?.general, '- Errors are returned, never thrown away.');
  assert.equal(saved.policy.submission.mode, 'preview', 'nobody said yes to that');
  assert.equal((await call('read_project_for_setup')).of().has_a_file_already, true);
});

test('by hand from the chat: the page opens with the first question and without suggestions', async (t) => {
  const { opened, call } = assistant(t);
  assert.equal((await call('open_project_setup')).of().opened, true);
  const browser = await Browser.open(opened[0]!);
  assert.match(browser.text, /What would you like\?/);
  await browser.press('Continue. I decide the rest myself', HELP);
  assert.match(browser.text, /Check your policy/);
  assert.doesNotMatch(browser.text, /found by your AI/);
});

test('a command of the assistant that the person replaces protects the script behind the new one', async (t) => {
  const { opened, call, file, ...queue } = assistant(t);
  withHiddenScript({ ...queue, file });
  const proposals = [
    propose('quality.test_profile', 'custom'),
    propose('test_plan.image', 'golang:1.25'),
    propose('test_plan.tests', 'go test ./...'),
    propose('test_plan.checks', 'go vet -tests=false ./...'),
  ];
  await call('suggest_project_setup', { draft: { proposals, questions: [] } });
  await call('open_project_setup');
  const browser = await Browser.open(opened[0]!);
  await browser.press('Continue', HELP);
  assert.doesNotMatch(browser.text, /tools\/lint\.mjs/);
  await browser.press('Change something first', { 'take-idea': 'yes' });
  assert.match(browser.html, />go vet -tests=false \.\/\.\.\.<\/textarea>/);
  await browser.press('Continue', { 's:test_plan.checks': 'npm run lint' });
  await browser.press('Save to my project', { image: '' });
  const saved = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(saved.ok);
  assert.deepEqual(saved.policy.changes.protected_paths, [HIDDEN_SCRIPT]);
});

test('without a browser the person gets a command for their own terminal, and nothing is saved', async (t) => {
  const { call, file } = assistant(t, false);
  await call('suggest_project_setup', { draft: ANSWER });
  const { failed, said } = await call('open_project_setup');
  assert.ok(failed);
  assert.match(said, /invitedhands policy init/);
  assert.ok(!existsSync(file));
});

test('the tools stay in the folder where the assistant works', async (t) => {
  const { call, repo, person } = assistant(t);
  mkdirSync(path.join(person.home, 'other', '.git'), { recursive: true });
  mkdirSync(path.join(repo, 'docs'));
  linkFolder(path.join(person.home, 'other'), path.join(repo, 'link'));
  for (const folder of ['..', '../other', '/', path.join(person.home, 'other'), 'link', 'docs', 'missing']) {
    const { failed, said } = await call('read_project_for_setup', { folder });
    assert.ok(failed, `${folder}: ${said}`);
  }
  assert.ok(!(await call('read_project_for_setup', { folder: '.' })).failed);
});

test('a draft in the wrong form is explained and costs nothing', async (t) => {
  const { call } = assistant(t);
  assert.ok((await call('suggest_project_setup', { draft: 'enabled: true' })).failed);
  const odd = (await call('suggest_project_setup', { draft: { proposals: 'all', save: true } })).of();
  assert.equal(odd.usable, 0);
  assert.ok((odd.not_usable as unknown[]).length > 0);
  const one = { proposals: [{ nonsense: 1 }, propose('instructions.general', 'Keep it small.')] };
  assert.equal((await call('suggest_project_setup', { draft: one })).of().usable, 1);
});

test('read_project_for_setup hands out a sanitised copy without .env, untracked files, or symlinks', async (t) => {
  const { call, repo, person } = assistant(t);
  const secret = path.join(person.home, 'outside-secret.txt');
  writeFileSync(secret, 'SUPER_SECRET_TOKEN=12345\n');
  if (process.platform !== 'win32') symlinkSync(secret, path.join(repo, 'linked-secret.md'));

  const read = (await call('read_project_for_setup')).of();
  const copyDir = String(read.read_from);
  assert.notEqual(copyDir, repo, 'must not point at the live repository');
  assert.ok(existsSync(path.join(copyDir, 'CONTRIBUTING.md')), 'tracked safe files are present');
  assert.ok(!existsSync(path.join(copyDir, '.env')), '.env must not be in the copy');
  assert.ok(!existsSync(path.join(copyDir, 'notes.txt')), 'untracked files must not be in the copy');
  assert.ok(!existsSync(path.join(copyDir, 'linked-secret.md')), 'symlinks must not be in the copy');
  assert.match(String(read.next), new RegExp(copyDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(String(read.next), /Do not read the original project folder/);

  await call('open_project_setup');
  assert.ok(!existsSync(copyDir), 'temporary copy is cleaned up when the page opens');
});

test('what the assistant is told and what it can find out comes only from the sanitised copy', async (t) => {
  const { call, repo } = assistant(t);
  const token = `ghp_${'a'.repeat(36)}`;
  const put = (name: string, text: string): void => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  };
  put(
    '.github/workflows/private.yml',
    'on: pull_request\njobs:\n  a:\n    steps:\n      - run: echo MARKER_UNTRACKED\n',
  );
  put(
    '.github/workflows/deploy.yml',
    `# ${token}\non: pull_request\njobs:\n  a:\n    steps:\n      - run: echo MARKER_SECRET\n`,
  );
  put('src/key.go', `// generated file MARKER_KEYFILE\nconst token = "${token}"\n`);
  put('docs/architecture.md', '# MARKER_DOC\n');
  put('node_modules/private/package.json', '{"note":"MARKER_MODULE"}\n');
  execFileSync('git', ['add', '.github/workflows/deploy.yml', 'src/key.go'], { cwd: repo });

  const read = (await call('read_project_for_setup')).of();
  assert.doesNotMatch(String(read.task), /MARKER_|private\.yml|deploy\.yml|architecture\.md/);

  const hidden = [
    ['notes.txt', readFileSync(path.join(repo, 'notes.txt'), 'utf8').split('\n')[0]!],
    ['src/key.go', '// generated file MARKER_KEYFILE'],
    ['node_modules/private/package.json', '{"note":"MARKER_MODULE"}'],
  ] as const;
  const proposals = hidden.map(([name, quote], at) =>
    propose('instructions.general', `Rule ${at}.`, [name, 1, quote]),
  );
  const said = (await call('suggest_project_setup', { draft: { proposals, questions: [] } })).of();
  assert.equal(said.usable, 0);
  assert.equal((said.not_usable as unknown[]).length, hidden.length);
  for (const { why } of said.not_usable as { why: string }[])
    assert.match(why, /does not exist or cannot be read/);
});

test('while a page is being opened, and while it is open, nothing can change or replace it', async (t) => {
  const queue = queueProject(t);
  const asked = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<boolean>();
  const openBrowser = () => {
    asked.resolve();
    return gate.promise;
  };
  const program = new Program(queue.person, { deps: { openBrowser, cwd: queue.repo } });
  t.after(() => program.close());
  const refused = async () => {
    for (const [name, args] of [
      ['suggest_project_setup', { draft: ANSWER }],
      ['open_project_setup', {}],
    ] as const) {
      const reply = await program.call(name, args);
      assert.match(JSON.stringify(reply.result), /on the page right now/, name);
    }
  };
  const first = program.call('open_project_setup');
  await asked.promise;
  await refused();
  gate.resolve(true);
  assert.equal(content(await first).opened, true);
  // Nobody has pressed anything there, and it is theirs all the same.
  await refused();
});
