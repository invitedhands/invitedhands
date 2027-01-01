import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Context, type Deps } from '../../src/context.ts';
import { OwnStore } from '../../src/maintainer/own-store.ts';
import { openPage } from '../../src/page/server.ts';
import { NOW } from '../runner/helpers.ts';
import { EDITS } from '../runner/job-helpers.ts';
import { Browser } from './browser.ts';
import type { Person } from './helpers.ts';
import { type OwnWorldOptions, ownWorld, REPO } from './own-world.ts';
import { board, checkout, MIXED, ORIGIN, refusal } from './result-list.ts';

/** The page on which a maintainer lets their own AI work. No real AI and no real GitHub. */

const DO_IT = 'Let your own AI do it';
const BEGIN = /^Continue\. Nothing starts/;

/** A person on Linux who started the page with a command. Only there the login of `gh` is used. */
async function byCommand(t: TestContext, person: Person, byPerson = true, over: Partial<Deps> = {}) {
  const { platform = 'linux', ...rest } = over;
  const ctx = new Context({ ...person.deps(), ...rest });
  ctx.deps.platform = platform;
  const page = await openPage(ctx, undefined, undefined, byPerson);
  t.after(() => page.close());
  return { page, browser: await Browser.open(page.freshLink()) };
}

async function desk(t: TestContext, options: OwnWorldOptions = {}) {
  const world = ownWorld(t, options);
  const { page, browser } = await byCommand(t, world.person);
  const store = new OwnStore(world.person.paths, () => NOW);
  await browser.get(`${browser.base}do`);
  return { ...world, page, browser, jobs: () => store.jobs(REPO) };
}

test('on the page: one question before the start, the whole change, and one yes for the upload', async (t) => {
  const { browser, sent, told, jobs } = await desk(t);
  await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
  assert.match(browser.text, /Let Simulated assistant work on octo\/demo now\?/);
  assert.match(browser.text, /It subtracts\./);
  assert.match(browser.text, /Nobody else checks it, and our noticeboard is not asked/);
  assert.equal(told.length, 0);
  await browser.press('Yes, start');
  assert.match(browser.text, /May this program use "gh"/);
  await browser.press('Yes');
  assert.match(browser.text, /Should exactly this go up to octo\/demo\?/);
  assert.match(
    browser.html,
    /<pre>[^<]*\+ export const sum = \(a, b\) =&gt; a \+ b;/,
    'the change keeps its form',
  );
  assert.match(browser.text, /All code of the project can run in its workflows/);
  assert.match(browser.text, /The text of the pull request:/);
  assert.equal(sent.length, 0);
  await browser.press('I have read it. Upload it');
  assert.match(browser.text, /The pull request is open: https:\/\/github\.com\/octo\/demo\/pull\/77/);
  await browser.press('Close this');
  assert.match(browser.text, /Issue 12: is at GitHub/);
  assert.deepEqual([sent.length, jobs()[0]!.uploaded?.number], [1, 77]);
});

test('a no starts nothing, a change that waits can be read later, and what is thrown away is gone', async (t) => {
  const { browser, told, sent, jobs } = await desk(t);
  await browser.press(BEGIN, { repository: 'octo/demo', what: 'Make sum, please, add its numbers.' });
  assert.match(browser.text, /Make sum, please, add its numbers\./);
  await browser.press('No');
  assert.deepEqual([told.length, jobs().length], [0, 0]);
  await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
  await browser.press('Yes, start');
  await browser.press('Yes');
  await browser.press('Not now. It stays here');
  assert.match(browser.text, /Issue 12: a change is ready for you to read/);
  await browser.press('Look at it');
  await browser.press('Throw it away');
  assert.deepEqual([sent.length, jobs().length], [0, 0]);
  const { path } = browser.form(BEGIN);
  await browser.post(path.replace('do-start', 'do-look'), 'id=../../config');
  assert.equal((await browser.get(`${browser.base}do`)).status, 200);
});

test('Stop ends the work, and what waits goes on or is thrown away', async (t) => {
  let slow = true;
  const { browser, page, jobs } = await desk(t, {
    script: () => ({ edits: EDITS, ...(slow ? { delay_ms: 60_000 } : {}) }),
  });
  assert.ok(page);
  await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
  const { path, body } = browser.form('Yes, start');
  assert.equal((await browser.post(path, body)).status, 303);
  while (jobs().length === 0) await new Promise((done) => setTimeout(done, 10));
  await browser.get(`${browser.base}do`);
  assert.match(browser.text, /Stop/);
  assert.equal(page.busy, true, 'an AI works here');
  await browser.press(/^Stop/);
  assert.equal(page.busy, false);
  slow = false;
  await browser.get(`${browser.base}do`);
  assert.match(browser.text, /Issue 12: waits, and goes on where it stopped/);
  await browser.press('Go on with what waits');
  assert.match(browser.text, /May this program use "gh"/);
});

test('an old window cannot act on a project that is not shown any more', async (t) => {
  const { browser, person, jobs } = await desk(t, { script: () => ({ outcome: 'quota_exhausted' }) });
  await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
  await browser.press('Yes, start');
  await browser.press('Close this');
  const old = browser.form('Throw away what waits');
  // Meanwhile somebody looks at another project in another window.
  const store = new OwnStore(person.paths, () => NOW);
  const { id: _, ...mine } = jobs()[0]!;
  const theirs = store.add({ ...mine.job, repository: { owner: 'octo', name: 'other' } });
  // The list of the first project cannot look at a change of another one.
  await browser.post(old.path.replace('do-go', 'do-look'), `${old.body}&id=${theirs.id}`);
  await browser.get(`${browser.base}do`);
  assert.match(browser.text, /That button was for another project\. Nothing was changed\./);
  // Then the page shows the other project, and the old list is out of date.
  await browser.press(BEGIN, { repository: 'octo/other', what: '12' });
  await browser.post(old.path, old.body);
  assert.deepEqual([jobs().length, store.job(theirs.id)?.id], [1, theirs.id]);
});

test('without "gh" the page sends the person to a terminal for the upload, and the change stays', async (t) => {
  const { browser, jobs, branches } = await desk(t, { gh: false });
  await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
  await browser.press('Yes, start');
  await browser.press('I have read it. Go on to the upload');
  assert.match(browser.text, /works only in a terminal/);
  assert.match(browser.text, /invitedhands do/);
  await browser.press('Close this');
  assert.deepEqual([jobs().length, branches().length], [1, 1]);
});

for (const [name, byPerson, platform] of [
  ['a page that an assistant opened', false, 'linux'],
  ['a page on a system where nobody can tell who is calling', true, 'darwin'],
] as const)
  test(`${name} never uses the login of gh`, async (t) => {
    const world = ownWorld(t, {});
    const { browser } = await byCommand(t, world.person, byPerson, { platform });
    await browser.get(`${browser.base}do`);
    await browser.press(BEGIN, { repository: 'octo/demo', what: '12' });
    await browser.press('Yes, start');
    assert.doesNotMatch(browser.text, /May this program use "gh"/);
    await browser.press('I have read it. Go on to the upload');
    assert.match(browser.text, /the upload works only in a terminal/);
    assert.equal(world.sent.length, 0);
  });

test('a slip of the hand is explained and starts nothing', async (t) => {
  const { browser, github } = await desk(t);
  await browser.press(BEGIN, { repository: 'octo/demo', what: 'sort' });
  assert.match(browser.text, /Say in a sentence/);
  await browser.press(BEGIN, { repository: 'demo', what: '12' });
  assert.match(browser.text, /"demo" is not the name of a project/);
  assert.deepEqual(github.asked, []);
});

test('a button stands next to a request that is written, and next to each open issue in the list', async (t) => {
  const lists = { refused: [refusal('issue', 21, {}), refusal('pull_request', 30, {})] };
  const { fetch } = board([MIXED], undefined, { lists });
  const { person, repo } = checkout(t, { deps: { own: true }, fetch });
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());

  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { board: ORIGIN });
  const next = decodeURIComponent(browser.form(DO_IT).body);
  assert.match(next, /repository=acme\/queue&what=21$/);
  assert.equal(browser.html.split(`>${DO_IT}</button>`).length - 1, 1, 'not next to a pull request');

  await browser.get(`${browser.base}ask`);
  await browser.press(/myself/, { sentence: 'Sort by date.' });
  await browser.press('Continue', {
    ...{ title: 'Sort by date', what: 'The newest first, please.', criteria: 'One is first' },
  });
  const { body } = browser.form(DO_IT);
  const what = new URLSearchParams(body).get('what')!.replaceAll('\r\n', '\n');
  assert.equal(
    what,
    'Sort by date\n\nThe newest first, please.\n\nWhat must be true at the end:\n- One is first',
  );
});

test('while it is switched off, there is no such page', async (t) => {
  const { browser } = await desk(t, { deps: { own: false } });
  assert.equal((await browser.get(`${browser.base}do`)).status, 404);
  await browser.get(`${browser.base}inbox`);
  assert.doesNotMatch(browser.html, /own AI/);
});
