import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { planIssues } from '@invitedhands/protocol';
import type { Deps } from '../../src/context.ts';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import { Browser, decoded } from './browser.ts';
import { TOKEN } from './fake-issues.ts';
import { examplePlan, RAW, SETUP } from './plan-example.ts';
import { reader } from './queue-project.ts';
import { finding, signedPlan } from './signed-plan.ts';
import { BOARD, LOOK, SplitProject } from './split-project.ts';

/** Splitting large work on the local page. GitHub, the board, the assistant and the browser are made up. */

/** Gets the plan of volunteers and leaves it on this computer, as a person would before they look at the page. */
async function planned(t: TestContext, ...findings: Parameters<typeof finding>[]): Promise<SplitProject> {
  const project = new SplitProject(t);
  project.plan = await signedPlan(
    examplePlan(),
    findings.map((args) => finding(...args)),
  );
  // The page is opened as on Linux, so the plan has to be kept in the folder for Linux as well.
  project.over.platform = 'linux';
  const { code, text } = await project.run(
    ['split', '40', '--board', BOARD],
    [
      [/read the plan\?/, { pick: /terminal/ }],
      [/What now\?/, { pick: /Stop/ }],
    ],
  );
  assert.equal(code, 0, text);
  return project;
}

/** `byPerson`: opened with a command, and not by an assistant. */
async function visit(t: TestContext, project: SplitProject, byPerson = true, over: Partial<Deps> = {}) {
  const deps = project.person.deps(undefined, { ...project.over, ...over });
  const page = await openPage(new Context(deps), undefined, undefined, byPerson);
  t.after(() => page.close());
  return { page, browser: await Browser.open(page.freshLink()) };
}

/** On Linux, because the page asks for a token only there. */
async function begin(t: TestContext, project: SplitProject, byPerson = true, over: Partial<Deps> = {}) {
  const { page, browser } = await visit(t, project, byPerson, { platform: 'linux', ...over });
  await browser.get(`${browser.base}split`);
  await browser.press('Continue', { issue: '#40' });
  return { page, browser };
}

const READ = 'The plan is right. Continue';
const GO_ON = /Continue\. Nothing is created before one more yes/;
/** One decision on each page: the plan, and then the way in which the issues are created. */
async function toCreate(browser: Browser): Promise<void> {
  await browser.press(READ);
  assert.match(browser.text, /Create the issues for #40/);
}
const blocks = (html: string): string[] =>
  [...html.matchAll(/<pre>(.*?)<\/pre>/gs)].map(([, inside]) => decoded(inside!.replace(/<[^>]*>/g, '')));

test('every part stands there in full as it would be created, objections and decisions first', async (t) => {
  const project = await planned(t, ['high', 'The <b>second</b> part is too large.']);
  const { browser } = await begin(t, project);
  const shown = blocks(browser.html);
  for (const { title, body } of planIssues(examplePlan(), { parent: 40, by_volunteers: true })!) {
    assert.ok(shown.includes(body), `the text of ${title}`);
    assert.ok(browser.text.includes(title));
  }
  const places = [
    'Objections',
    'The <b>second</b> part is too large.',
    'Already decided. Read this first',
    'The number is called `seq` and starts at 1.',
    '1. Give every entry a number',
    '4. Show that the parts fit together',
    'Have you read every part?',
  ].map((part) => browser.text.indexOf(part));
  assert.ok(
    places.every((place) => place > 0),
    places.join(),
  );
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
  );
  assert.match(
    browser.html,
    /<strong class="decided">## Already decided/,
    'the frame is ours, the text is theirs',
  );
  assert.throws(() => browser.form(GO_ON), /no button/, 'there is no way to create anything yet');
  await toCreate(browser);
  const ways = ['Create all 4 issues at once (recommended)', 'Create them one by one'];
  const [first, second] = ways.map((way) => browser.text.indexOf(way));
  assert.ok(first! > 0 && second! > first!, browser.text);
  await browser.press('Back to the plan');
  assert.match(browser.text, /Already decided\. Read this first/);
  assert.deepEqual(project.github.requests, LOOK, 'showing it asks nobody');
});

test('a change on the page makes a new text, is saved, and a yes to the old text does not count', async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project);
  const oldPlan = browser.form(READ);
  await toCreate(browser);
  const old = browser.form(GO_ON, { token: TOKEN });
  await browser.press('Back to the plan');
  await browser.press(
    'Use my changes',
    { title: 'Number the entries', decisions: 'It is called `n`.' },
    /value="entry"/,
  );
  assert.match(browser.text, /1\. Number the entries/);
  assert.match(browser.text, /It is called `n`\./);
  assert.doesNotMatch(browser.text, /`seq` and starts at 1/);

  const answer = await browser.post(old.path, old.body);
  assert.equal(answer.status, 303);
  await browser.get(`${browser.base}split`);
  assert.match(browser.text, /The plan has changed since\. Read it again\. Nothing was created\./);
  assert.deepEqual(project.github.requests, LOOK);
  await browser.post(oldPlan.path, oldPlan.body);
  await browser.get(`${browser.base}split`);
  assert.match(
    browser.text,
    /The plan has changed since\. Read it again\./,
    'nor does having read the old text',
  );
  assert.throws(() => browser.form('Back to the plan'), /no button/);

  const again = await begin(t, project);
  assert.match(again.browser.text, /1\. Number the entries/, 'it is still there on a new page');
});

test('a change from a second window makes the person read the plan again', async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project);
  const elsewhere = browser.form('Use my changes', { title: 'Number the entries' }, /value="entry"/);
  await toCreate(browser);
  await browser.post(elsewhere.path, elsewhere.body);
  await browser.get(`${browser.base}split`);
  assert.match(browser.text, /1\. Number the entries/);
  assert.throws(() => browser.form(GO_ON, { token: TOKEN }), /no button/, 'nobody has read this text yet');
  await browser.press(READ);
  assert.match(browser.text, /Create the issues for #40/);
  assert.deepEqual(project.github.requests, LOOK);
});

test('parts can be moved, left out and added, and what does not work stands on top', async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project);
  await browser.press('Earlier', {}, /value="module"/);
  assert.match(browser.text, /2\. Allow the new version of Go/);
  await browser.press('Leave this part out', {}, /value="module"/);
  assert.doesNotMatch(browser.text, /Allow the new version of Go/);
  await browser.press('Add it', {
    ...{ title: 'Write in order', goal: 'Writers never overtake each other.', type: 'improvement' },
    ...{ by: 'volunteer', acceptance_criteria: 'Two writers keep their order.', touches: 'write.go' },
  });
  assert.match(browser.text, /3\. Write in order/);
  assert.match(browser.text, /4\. Show that the parts fit together/);

  await browser.press('Use my changes', { touches: 'go.mod' }, /value="read"/);
  const problem = browser.text.indexOf('This does not work yet:');
  assert.ok(problem > 0 && problem < browser.text.indexOf('The whole'));
  assert.match(browser.text, /First change what does not work yet/);
  assert.throws(() => browser.form(READ), /no button/, 'nobody can go on with it');
});

test('one yes creates the issues, and the last step is a link to the list on GitHub', async (t) => {
  const project = await planned(t);
  const { github } = project;
  const { browser } = await begin(t, project);
  await toCreate(browser);
  await browser.press(GO_ON, { token: TOKEN });
  assert.match(browser.text, /creates 4 issues in acme\/queue, under the name of mona/);
  assert.deepEqual(github.writes, [], 'only reading before the yes');
  assert.ok(!browser.html.includes(TOKEN));
  await browser.press('Yes, create them');
  assert.match(browser.text, /The issues exist\. One step is left/);
  assert.match(browser.text, /Nobody starts before you do this/);
  assert.match(browser.html, /href="https:\/\/github\.com\/acme\/queue\/issues\?q=[^"]+acme%2Fqueue%2340/);
  assert.match(browser.text, /The token is forgotten here\. Delete it at GitHub now/);
  assert.equal(github.created.length, 4);
  assert.ok(github.created.every(({ labels }) => !labels.includes('ai-contribution-welcome')));
  assert.ok(!browser.html.includes(TOKEN));
  assert.ok(!existsSync(project.person.paths.splits));
  await browser.press('Continue');
  assert.match(browser.text, /Number of the issue/, 'ready for the next one');
});

test('with gh one click and one yes create the issues, and the token waits behind a line', async (t) => {
  const project = await planned(t);
  const { github } = project;
  for (const name of ['enhancement', 'tests']) github.labels.set(name, '');
  const { browser } = await begin(t, project, true, { gh: github.gh });
  await toCreate(browser);
  assert.match(browser.html, /at once \(recommended\)[\s\S]*<details><summary>With a token instead/);
  assert.deepEqual(github.through_gh, [], 'nothing is asked before the click');
  await browser.press(/Continue with the login of "gh"/);
  assert.match(
    browser.text,
    /used for these 4 issues in acme\/queue and the labels that they need, and for nothing else/,
  );
  await browser.press('No');
  assert.doesNotMatch(browser.text, /token is forgotten/);
  await browser.press(/Continue with the login of "gh"/);
  await browser.press('Yes, create them');
  assert.match(browser.text, /The issues exist/);
  assert.doesNotMatch(browser.text, /[Tt]oken/);
  assert.equal(github.created.length, 4);
});

test('a page that an assistant opened never uses the login of gh, also when its form is forged', async (t) => {
  const project = await planned(t);
  const { gh } = project.github;
  const { browser } = await begin(t, project, false, { gh });
  await toCreate(browser);
  assert.doesNotMatch(browser.text, /Continue with the login/);
  const { path, body } = browser.form('Back to the plan');
  const forged = new URLSearchParams(body);
  forged.set('way', 'gh');
  await browser.post(path.replace('split-back', 'split-create'), forged.toString());
  await browser.get(`${browser.base}split`);
  assert.match(browser.text, /never uses your login\. Nothing was created/);
  assert.deepEqual(project.github.through_gh, []);
});

test('a no creates nothing, and the token has to be given again', async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project);
  await toCreate(browser);
  await browser.press(GO_ON, { token: TOKEN });
  await browser.press('No');
  assert.match(browser.text, /Nothing was created\. The token is forgotten here\./);
  assert.match(browser.html, /<input type="password" name="token" autocomplete="off"[^>]* required>/);
  assert.deepEqual(project.github.writes, []);
  await browser.press(GO_ON, { token: `ghp_${'a'.repeat(36)}` });
  assert.match(browser.text, /not the right kind of token/);
  assert.ok(!browser.html.includes('ghp_aaaa'));
});

test('when it stops halfway the page lists what exists, and a second try creates only the rest', async (t) => {
  const project = await planned(t);
  const { github } = project;
  github.trouble.set(5, 'lost');
  const { browser } = await begin(t, project);
  await toCreate(browser);
  await browser.press(GO_ON, { token: TOKEN });
  await browser.press('Yes, create them');
  assert.match(browser.text, /Not finished yet/);
  assert.match(browser.text, /These issues exist already: #41 Give every entry a number/);
  assert.match(browser.text, /The next try creates only what is missing/);
  await browser.press('Continue');
  assert.match(browser.text, /Some of these issues exist already, so the plan stays as it is/);
  for (const label of ['Use my changes', 'Leave this part out', 'Earlier', 'Add it', READ])
    assert.throws(() => browser.form(label), /no button/, label);
  await browser.press(GO_ON, { token: TOKEN });
  await browser.press('Yes, go on');
  assert.match(browser.text, /The issues exist/);
  assert.equal(github.created.length, 4);
});

test('a page that an assistant opened never takes a token and says how to start the other one', async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project, false);
  await toCreate(browser);
  assert.match(
    browser.text,
    /Your assistant opened this page, so it never asks for a token and never uses your/,
  );
  assert.match(browser.html, /<pre>\S+ split 40<\/pre>/);
  assert.doesNotMatch(browser.html, /type="password"/);
  assert.match(browser.text, /Create them one by one/, 'the other way is still there');

  // A form that somebody builds by hand gets the same answer.
  const { path, body } = browser.form('Back to the plan');
  const forged = new URLSearchParams(body);
  forged.set('token', TOKEN);
  await browser.post(path.replace('split-back', 'split-create'), forged.toString());
  await browser.get(`${browser.base}split`);
  assert.match(
    browser.text,
    /This page never takes a token and never uses your login\. Nothing was created\./,
  );
  assert.deepEqual(project.github.requests, LOOK);
});

test('a page of the command in the terminal of an agent program counts as opened by the assistant', async (t) => {
  const project = await planned(t);
  project.person.env = { ...project.person.env, CLAUDECODE: '1' };
  let html = '';
  const openBrowser = async (link: string): Promise<boolean> => {
    void (async () => {
      const browser = await Browser.open(link);
      html = browser.html;
      for (const stop of project.person.interrupts) stop();
    })();
    return true;
  };
  const { code, text } = await project.run(['split', '40', '--page'], [], { openBrowser });
  assert.equal(code, 0, text);
  assert.match(html, /The plan for #40/, 'the link leads straight to the plan');
  assert.doesNotMatch(html, /type="password"/);
});

test('where nobody can tell who is calling, the token is asked in the terminal', async (t) => {
  const { schema: _, ...answer } = RAW;
  // Windows gets the same answer. Its folders cannot be made up here.
  const project = new SplitProject(t, { reader: reader(answer) });
  const { browser } = await begin(t, project, true, { platform: 'darwin' });
  await browser.press('Ask Claude Code');
  await browser.press(/^Yes, start/);
  await toCreate(browser);
  assert.match(browser.text, /On this system this works only in the terminal/);
  assert.match(browser.html, /<pre>\S+ split 40<\/pre>/);
  assert.doesNotMatch(browser.html, /type="password"/);
});

test('a token in the environment works with an empty field and is never shown', async (t) => {
  const project = await planned(t);
  project.person.env = { ...project.person.env, INVITEDHANDS_GITHUB_TOKEN: TOKEN };
  const { browser } = await begin(t, project);
  await toCreate(browser);
  assert.match(browser.text, /Leave this empty to use the one in INVITEDHANDS_GITHUB_TOKEN/);
  assert.ok(!browser.html.includes(TOKEN));
  await browser.press(GO_ON);
  assert.match(browser.text, /Create 4 issues as mona\?/);
});

test("with few parts GitHub's own form is recommended, and its links carry no label", async (t) => {
  const project = await planned(t);
  const { browser } = await begin(t, project);
  await browser.press('Leave this part out', {}, /value="module"/);
  await toCreate(browser);
  assert.match(browser.text, /Create them one by one \(recommended\)/);
  assert.doesNotMatch(browser.text, /at once \(recommended\)/);
  const links = [
    ...browser.html.matchAll(/href="(https:\/\/github\.com\/acme\/queue\/issues\/new\?[^"]+)"/g),
  ];
  assert.equal(links.length, 3);
  for (const [, link] of links)
    assert.deepEqual([...new URL(decoded(link!)).searchParams.keys()], ['title', 'body']);
  assert.match(browser.text, /and not before/);
});

test('without a plan: volunteers after one more line in the setup, or their own assistant after a yes', async (t) => {
  const { schema: _, ...answer } = RAW;
  const agent = reader(answer);
  const project = new SplitProject(t, { reader: agent });
  const { browser } = await begin(t, project);
  assert.match(browser.text, /This line would be added/);
  await browser.press('Add this line');
  assert.equal(readFileSync(project.file, 'utf8'), `${SETUP}plans: {}\n`);
  assert.match(browser.text, /put the label ai-plan-welcome on it/);
  await browser.press('Look whether volunteers have a plan');
  assert.match(browser.text, /not known which board to ask\..* split 40 --board/);

  await browser.press('Ask Claude Code');
  assert.match(browser.text, /at most 20 minutes and about 4 US dollars/);
  assert.equal(agent.jobs.length, 0);
  await browser.press(/^Yes, start/);
  assert.equal(agent.jobs.length, 1);
  assert.match(browser.text, /The plan for #40/);
  assert.match(browser.text, /Nobody else has read it/);
  await browser.press('Throw this plan away');
  assert.match(browser.text, /The plan is gone from this computer/);
  assert.ok(!existsSync(project.person.paths.splits));
});

test('an older tab of another issue changes nothing', async (t) => {
  const project = new SplitProject(t);
  const { browser } = await begin(t, project);
  const old = browser.form('Add this line');
  const before = readFileSync(project.file, 'utf8');
  const { number } = project.github.open('Another large piece of work', 'Text');
  await browser.press('Another issue');
  await browser.press('Continue', { issue: `#${number}` });
  await browser.post(old.path, old.body);
  await browser.get(`${browser.base}split`);
  assert.match(browser.text, /That button was for another issue\. Nothing was changed\./);
  assert.equal(readFileSync(project.file, 'utf8'), before);
});
