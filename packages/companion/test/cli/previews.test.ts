import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import { content, Program } from './agent-program.ts';
import { Browser } from './browser.ts';
import { INIT, Person, POLICY, put, qualified, REPO, tempDir, World } from './helpers.ts';

/** We recommend "Only a preview first". Then nothing is sent, so the maintainer has to see it here or never does. */

const PREVIEWS_ONLY = POLICY.replace('mode: verified_only', 'mode: preview');

/** The whole way with the real board: one volunteer writes a change, others approve it, and a maintainer looks. */
async function finishedPreview(t: TestContext) {
  assert.notEqual(PREVIEWS_ONLY, POLICY);
  const world = await World.create();
  world.addProject(REPO, PREVIEWS_ONLY);
  world.addIssue(1);
  await qualified(t, world);
  world.requests.length = 0;
  const maintainer = new Person(t, 'mona', { fetch: world.fetch, now: () => world.now });
  return { world, maintainer, at: ['--board', world.config.origin] };
}

test('a finished preview comes first, and can be read in full without an account', async (t) => {
  const { world, maintainer, at } = await finishedPreview(t);
  const list = await maintainer.run(['inbox', 'acme/widgets', ...at], [], false);
  assert.equal(list.code, 0, list.text);
  assert.match(list.text, /^1 preview is finished\./);
  assert.match(list.text, /Finished, and only a preview, as you asked:\n {2}#1, .*Nothing was sent/);
  assert.match(list.text, /invitedhands inbox acme\/widgets --preview 1\n/);
  assert.match(
    list.text,
    /To get finished changes as pull requests from now on, answer "Yes, send it" in your policy/,
  );
  assert.match(list.text, /What is finished already is not sent afterwards/);

  const one = await maintainer.run(['inbox', 'acme/widgets', '--preview', '1', ...at], [], false);
  assert.equal(one.code, 0, one.text);
  assert.match(
    one.text,
    /^A preview: this is what volunteers would have offered you for issue #1 of acme\/widgets/,
  );
  assert.match(one.text, /Nothing was sent, and nobody signed it/);
  assert.match(one.text, /The change: 1 file, 2 lines\.\n[\s\S]* {2}\| \+/);
  assert.match(one.text, /Whoever looked for mistakes, or their AI: no objection, no findings\n {2}\| /);
  assert.doesNotMatch(one.text, /author|checked by|verified|evidence/i, 'no name, and no word of a proof');
  assert.ok(world.requests.every(({ signed, method }) => !signed && method === 'GET'));

  const none = await maintainer.run(['inbox', 'acme/widgets', '--preview', '2', ...at], [], false);
  assert.equal(none.code, 1);
  assert.match(none.text, /There is no finished preview for issue #2/);
});

test('the page has a button to read it, and an assistant learns only that there is one', async (t) => {
  const { world, maintainer } = await finishedPreview(t);
  const cwd = tempDir(t);
  const page = await openPage(new Context({ ...maintainer.deps(), cwd }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox-preview`);
  assert.match(browser.html, /name="repository"/, 'without a list there is nothing to read');
  await browser.press('Show the list', { repository: 'acme/widgets', board: world.config.origin });
  assert.match(browser.text, /1 preview is finished/);
  await browser.press('Read it');
  assert.match(browser.text, /this is what volunteers would have offered you for issue #1/);
  assert.match(browser.html, /<blockquote>\+/, 'the change is a quote');
  assert.match(browser.text, /answer "Yes, send it" under "My policy"/);
  await browser.get(`${browser.base}inbox`);
  assert.match(browser.text, /Finished, and only a preview/);

  await maintainer.run([...INIT, '--board', world.config.origin], [], false);
  const program = await new Program(maintainer).start();
  const list = content(await program.call('project_inbox', { repository: 'acme/widgets' }));
  await program.close();
  assert.equal(list.summary, '1 preview is finished.');
  assert.match(JSON.stringify(list.only_for_the_person), /inbox acme\/widgets --preview 1"/);
  assert.equal((list.untrusted as { preview: unknown[] }).preview.length, 1);
  assert.doesNotMatch(JSON.stringify(list), /changeset|would have offered/);
});

test('whoever switches to real pull requests reads first how many previews end with that', async (t) => {
  const { world, maintainer } = await finishedPreview(t);
  await maintainer.run([...INIT, '--board', world.config.origin], [], false);
  const project = `${maintainer.home}/widgets`;
  put(`${project}/.git/config`, '[remote "origin"]\n url = https://github.com/acme/widgets.git\n');
  put(`${project}/.github/ai-contributions.yml`, PREVIEWS_ONLY);
  const ends = /1 finished preview ends when you switch\. Its issue is offered again\./;
  const page = await openPage(new Context({ ...maintainer.deps(), cwd: project }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}my-project`);
  assert.match(browser.text, /Check your policy/);
  assert.doesNotMatch(browser.text, ends, 'nothing changes yet');
  await browser.get(`${browser.base}my-project-questions`);
  await browser.press('Continue', { submission: 'verified_only', last_look: 'anybody' });
  assert.match(browser.text, ends);
  assert.match(browser.html, /Replace the file in my project/);

  const seen = await maintainer.run(
    ['policy', 'init', project],
    [
      [/What now\?/, { pick: /Answer the first questions again/ }],
      [/What would you like\?/, ''],
      [/Documentation/, ''],
      [/really be sent to you\?/, { pick: /Yes, send it/ }],
      [/One at a time/, ''],
      [/Whose AI makes the final check/, { pick: /Any volunteer/ }],
      [/Whose AI does the security review/, ''],
      [ends, { pick: /Stop/ }],
    ],
  );
  assert.equal(seen.code, 5, seen.text);
});

test('a preview that was opened in one list is not shown under another one', async (t) => {
  const { world, maintainer } = await finishedPreview(t);
  const page = await openPage(new Context({ ...maintainer.deps(), cwd: tempDir(t) }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { repository: 'acme/widgets', board: world.config.origin });
  await browser.press('Read it');
  await browser.get(`${browser.base}inbox`);
  await browser.press('Look again', { repository: 'acme/other' });
  world.requests.length = 0;
  await browser.get(`${browser.base}inbox-preview`);
  assert.doesNotMatch(browser.text, /this is what volunteers would have offered you/);
  assert.ok(!world.requests.some(({ path }) => path.includes('preview')));
});

test('the button of an older tab does not open a preview in another list', async (t) => {
  const { world, maintainer } = await finishedPreview(t);
  const page = await openPage(new Context({ ...maintainer.deps(), cwd: tempDir(t) }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { repository: 'acme/widgets', board: world.config.origin });
  const older = browser.html;
  await browser.press('Look again', { repository: 'acme/other' });
  browser.html = older;
  world.requests.length = 0;
  await browser.press('Read it');
  assert.match(browser.text, /That button was for another project\. Nothing was changed\./);
  assert.ok(!world.requests.some(({ path }) => path.includes('preview')));
});
