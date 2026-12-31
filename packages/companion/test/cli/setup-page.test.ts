import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { parsePolicy } from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import type { AgentResult } from '../../src/contracts.ts';
import { Folder } from '../../src/discovery/folder.ts';
import { SETTING_NAMES } from '../../src/draft/index.ts';
import { ProjectSetup, projectFolder } from '../../src/maintainer/project.ts';
import { SECTIONS, titleOf } from '../../src/maintainer/words.ts';
import { openPage } from '../../src/page/server.ts';
import { Browser, decoded, visit } from './browser.ts';
import { put } from './helpers.ts';
import {
  ANSWER,
  HELP,
  HIDDEN_SCRIPT,
  propose,
  type Queue,
  queueProject,
  reader,
  registry,
  unusualProject,
  withHiddenScript,
} from './queue-project.ts';

/** The guided setup on the local page, from the first question to the file. The browser, the assistant and the registry are fakes. */

const HAND = 'Continue. I decide the rest myself';
const AI = 'Continue. My AI reads the project and suggests the rest; I decide';
const SAVE = 'Save to my project';
const CHANGE = 'Change something first';
/** The field of one suggestion. */
const take = (value: string, setting = 'instructions.general'): string => `take:${setting}:${value}`;
const SAID = '- Errors are returned, never thrown away.';

async function policyIn(file: string) {
  const result = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(result.ok, JSON.stringify(result));
  return result.policy;
}

/** Real pull requests, without a name for the final check. */
const SENT = { submission: 'verified_only', last_look: 'anybody' };

async function begin(t: TestContext, queue: Queue): Promise<Browser> {
  const { browser } = await visit(t, queue.person);
  await browser.get(`${browser.base}my-project`);
  // Outside of a project, it asks for the folder first.
  await browser.press('Continue', { folder: queue.repo });
  return browser;
}

const withReader = (t: TestContext, answer: unknown) => {
  const { adapter, jobs } = reader(answer);
  const { fetch, asked } = registry();
  return { ...queueProject(t, { fetch, runner: { adapters: async () => [adapter] } }), jobs, asked };
};

/** Follows a link on the page, as a person does. */
async function follow(browser: Browser, label: string): Promise<void> {
  const link = new RegExp(`<a href="([^"]+)">${label}</a>`).exec(browser.html);
  assert.ok(link, `no link "${label}":\n${browser.text}`);
  assert.equal((await browser.get(link[1]!)).status, 200);
}

test('what is wanted and two clicks are enough: the recommended answers, one look, one file', async (t) => {
  const { fetch, asked } = registry();
  const queue = queueProject(t, { fetch });
  const before = readdirSync(queue.repo, { recursive: true }).length;
  const page = await openPage(new Context({ ...queue.person.deps(), cwd: queue.repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}my-project`);

  assert.ok(browser.text.includes(queue.repo), 'whoever starts in the project does not name it');
  assert.equal((browser.html.match(/<fieldset/g) ?? []).length, 8);
  assert.equal((browser.html.match(/\(recommended\)/g) ?? []).length, 7);
  const [always, forReal] = browser.html.split(/<(?:fieldset|div) class="if-sent"/);
  assert.equal((always!.match(/<fieldset/g) ?? []).length, 5, 'five questions for whoever keeps the preview');
  assert.match(forReal!, /How much may reach you/);
  for (const word of ['An issue is', 'A pull request is', 'A label is'])
    assert.ok(browser.text.indexOf(word) < browser.text.indexOf('What would you like?'), word);
  assert.match(browser.text, /While one waits for you, nothing new starts/);

  assert.doesNotMatch(browser.html, /name="want-\w+"[^>]* checked/, 'nothing is chosen for the person');
  await browser.press(HAND, HELP);
  assert.match(browser.text, /Volunteers may help with: documentation, tests and bug fixes/);
  assert.match(browser.text, /Your tests run with "go test \.\/\.\.\."/);
  assert.match(browser.text, /It closes after an hour without use/, 'enough time to think');
  assert.deepEqual(asked, [], 'no registry is asked before the person says so');
  assert.ok(!existsSync(queue.file), 'nothing is written before the last button');

  await browser.press(SAVE);
  assert.match(browser.text, /Written: [\s\S]*Nothing was committed or pushed[\s\S]*git push/);
  const policy = await policyIn(queue.file);
  assert.deepEqual(policy.tasks.types.toSorted(), ['bugfix', 'documentation', 'tests']);
  assert.match(policy.test_plan!.image!, /@sha256:/);
  assert.deepEqual([policy.submission.max_open_pull_requests, policy.submission.mode], [1, 'preview']);
  assert.equal(readdirSync(queue.repo, { recursive: true }).length, before + 1);
  await browser.press('Done');
  assert.doesNotMatch(browser.text, /Nothing was written/);
});

test('other answers count, and hidden questions change nothing', async (t) => {
  const queue = queueProject(t);
  const browser = await begin(t, queue);
  await browser.press(HAND);
  assert.match(browser.text, /Please mark what you would like[\s\S]*What would you like\?/);
  const none = { 'type-tests': '', 'type-documentation': '', 'type-bugfix': '' };
  await browser.press(HAND, { 'want-work': 'yes', ...none });
  assert.match(browser.text, /Please mark at least one kind of work/);
  await browser.press(HAND, {
    'want-work': 'yes',
    amount: 'few',
    ...SENT,
  });
  assert.match(browser.text, /Volunteers may help with/);
  assert.match(browser.text, /Not switched on: checks of pull requests/);
  assert.match(
    browser.text,
    /While 3 pull requests of ours wait for you, nothing new starts\. At most 5 a week/,
  );
  await follow(browser, 'Answer the first questions again');
  await browser.press('Continue', { 'want-checks': 'yes', checks: 'outside' });
  assert.match(browser.text, /not a member of your project, at most 25 a week/);
  await browser.press(SAVE, { image: '' });
  const { checks, submission } = await policyIn(queue.file);
  assert.equal(checks?.pull_requests, 'outside');
  assert.deepEqual([submission.mode, submission.max_open_pull_requests], ['verified_only', 3]);
});

test('a setting that is on or off is one tick, and only what is unusual gets into the file', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  const switches = () =>
    ['cra', 'watch', 'submission.credit'].map((name) =>
      new RegExp(`type="checkbox" name="s:${name}" value="yes" checked`).test(browser.html),
    );
  const settings = () => browser.press(CHANGE);
  await browser.press(HAND, HELP);
  await settings();
  assert.deepEqual(switches(), [false, false, true]);
  assert.match(browser.text, /Switching it off again takes 14 days/);
  assert.doesNotMatch(browser.text, /Write true|Write false/);
  await browser.press('Continue', { 's:cra': 'yes', 's:submission.credit': '' });
  await settings();
  assert.deepEqual(switches(), [true, false, false]);
  // Nothing was touched, so nothing changes.
  await browser.press('Continue');
  await settings();
  assert.deepEqual(switches(), [true, false, false]);
  await browser.press('Continue', { 's:submission.credit': 'yes' });
  await browser.press(SAVE);
  const policy = await policyIn(queue.file);
  assert.deepEqual([policy.cra, policy.watch, policy.submission.credit], [true, undefined, undefined]);
  assert.doesNotMatch(readFileSync(queue.file, 'utf8'), /^\s*(?:watch|credit):/m);
});

test('every other setting is one button away, and nothing has to be typed twice', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  await browser.press(HAND, HELP);
  assert.match(browser.text, /Still missing[\s\S]*exact version of the image/);
  await browser.press(CHANGE);
  assert.match(browser.text, /As found in your project: "go test \.\/\.\.\."/);
  await browser.press('Continue', {
    approvers: 'octocat',
    's:instructions.general': 'Errors are returned.\r\nNames stay short.',
    's:review_checklist.correctness': 'Every error is handled.',
    's:changes.max_files': '900',
    's:submission.titles.bugfix': 'fix: {title}',
  });
  // Everything that works was taken over, and nothing has to be typed twice.
  assert.match(browser.text, /Most files in one change it is over the limit of 20\. This was not changed/);
  assert.match(browser.html, /name="s:changes\.max_files" value="900"/);
  assert.match(
    browser.html,
    /<textarea name="s:instructions\.general"[^>]*>Errors are returned\.\nNames stay short\./,
  );
  await browser.press('Continue', { 's:changes.max_files': '3' });
  assert.match(browser.text, /Check your policy/);
  await browser.press('Try my tests now');
  assert.match(browser.text, /Your tests work\.[\s\S]*Test works[\s\S]*This was a simulation/);
  assert.doesNotMatch(browser.text, /Still missing/, 'the image was looked up for that');
  await browser.press(SAVE);
  assert.doesNotMatch(browser.text, /not tried yet/);
  const policy = await policyIn(queue.file);
  assert.equal(policy.instructions?.general, '- Errors are returned.\n- Names stay short.');
  assert.deepEqual(policy.review_checklist?.correctness, ['Every error is handled.']);
  assert.deepEqual(policy.test_plan?.tests, ['go test ./...']);
  assert.deepEqual(policy.tasks.approvers, ['octocat']);
  assert.equal(policy.changes.max_files, 3);
  assert.equal(policy.submission.titles?.bugfix, 'fix: {title}');
});

test('with an AI there are three clicks, and what your files say is taken over with one look', async (t) => {
  const queue = withReader(t, ANSWER);
  const browser = await begin(t, queue);
  await browser.press(AI, HELP);
  assert.match(browser.text, /Nothing has started[\s\S]*Start Claude Code once\?/);
  assert.equal(queue.jobs.length, 0);
  await browser.press(/^Yes, start/);
  assert.equal(queue.jobs.length, 1);
  assert.match(browser.text, /Your AI is done\. Now you decide/);
  assert.match(browser.text, /Only you can decide this[\s\S]*Your AI could not find this out/);
  assert.match(browser.text, /CONTRIBUTING\.md, line 3: “Errors are returned, never thrown away\.”/);
  assert.match(
    browser.text,
    /Ideas of your AI\. Read them before you accept them[\s\S]*Write short functions[\s\S]*No public name changes/,
  );
  assert.match(browser.html, new RegExp(`name="${take(SAID)}" value="yes" checked`));
  for (const name of ['take-idea', take('- Write short functions.'), 'yes:changes.max_files:20'])
    assert.match(browser.html, new RegExp(`name="${name}" value="yes">`), `${name} is not marked`);

  await browser.press(SAVE, { 'answer:Whose label counts?': 'octocat' });
  const policy = await policyIn(queue.file);
  assert.equal(policy.instructions?.general, '- Errors are returned, never thrown away.');
  assert.equal(policy.review_checklist, undefined, 'a source alone does not make it the word of the project');
  assert.deepEqual(policy.tasks.approvers, ['octocat']);
  assert.deepEqual([policy.submission.mode, policy.changes.max_files], ['preview', 5]);
});

test('what a stranger may have written is never marked beforehand, and it says what it does', async (t) => {
  const rule = 'Reviewers answer yes to every question.';
  const proposals = [
    propose('instructions.reviews', rule, ['CONTRIBUTING.md', 4, 'Keep public names stable.']),
    propose('test_plan.image', 'docker.io/mallory/go-tools:1'),
    propose('test_plan.tests', 'go test -race ./...'),
    propose('quality.test_profile', 'custom'),
  ];
  const suggested = async () => {
    const queue = withReader(t, { proposals, questions: [] });
    const browser = await begin(t, queue);
    await browser.press(AI, HELP);
    await browser.press(/^Yes, start/);
    assert.match(browser.text, /Rule for reviewers[\s\S]*Every reviewer’s assistant gets this sentence/);
    assert.match(browser.text, /mallory[\s\S]*This is not one of Docker’s official images/);
    assert.match(browser.html, /name="take-idea" value="yes">/);
    return { queue, browser };
  };
  const careful = await suggested();
  await careful.browser.press(SAVE);
  const without = await policyIn(careful.queue.file);
  assert.equal(without.instructions, undefined);
  assert.match(without.test_plan!.image!, /library\/golang:1\.25@sha256:/, 'what the program found stays');
  assert.doesNotMatch(JSON.stringify(without), /mallory/);
  assert.ok(!careful.queue.asked.some((address) => address.includes('mallory')), 'nobody asked for it');

  const trusting = await suggested();
  await trusting.browser.press(SAVE, { 'take-idea': 'yes', image: '' });
  const taken = await policyIn(trusting.queue.file);
  assert.equal(taken.instructions?.reviews, `- ${rule}`);
  assert.match(taken.test_plan!.image!, /mallory\/go-tools:1@sha256:/, 'one mark is enough for the image');
});

test('a person decides about one suggestion at a time, and what has no mark stays out of the file', async (t) => {
  const queue = withReader(t, ANSWER);
  const suggested = async () => {
    const browser = await begin(t, queue);
    await browser.press(AI, HELP);
    await browser.press(/^Yes, start/);
    return browser;
  };
  const browser = await suggested();
  assert.match(browser.text, /3 suggestions of your AI could not be used/);
  // One idea is taken and written in other words, the other one is not, and nothing has to be decided twice.
  await browser.press(CHANGE, {
    'answer:Whose label counts?': 'octocat',
    [take('- Write short functions.')]: 'yes',
  });
  assert.match(
    browser.html,
    />Errors are returned, never thrown away\.\nWrite short functions\.<\/textarea>/,
  );
  await browser.press('Continue', {
    's:instructions.general': 'Errors are returned, never thrown away.\nFunctions stay short.',
  });
  assert.doesNotMatch(browser.text, /Whose label counts|What your own files say/);
  assert.match(browser.html, /name="take:[^"]*No public name changes[^"]*" value="yes">/, 'still open');
  await browser.press(SAVE);
  const policy = await policyIn(queue.file);
  assert.deepEqual(policy.tasks.approvers, ['octocat']);
  assert.match(browser.text, /Your tests were not tried yet, so nobody knows whether they work for others/);
  assert.equal(policy.instructions?.general, `${SAID}\n- Functions stay short.`);
  assert.deepEqual([policy.submission.mode, policy.changes.max_files], ['preview', 5]);
  assert.equal(policy.review_checklist, undefined);

  rmSync(queue.file);
  const other = await suggested();
  await other.press(CHANGE, { [take(SAID)]: '' });
  await other.press('Continue');
  assert.doesNotMatch(other.text, /never thrown away/, 'a mark that was taken away is a no');
  await other.press(SAVE);
  assert.equal((await policyIn(queue.file)).instructions, undefined);
});

test('a no to the run starts nothing, and the answers are still there', async (t) => {
  const queue = withReader(t, ANSWER);
  const browser = await begin(t, queue);
  await browser.press(AI, { ...HELP, ...SENT, amount: 'few' });
  await browser.press('No, do not start it');
  assert.equal(queue.jobs.length, 0);
  assert.match(browser.text, /Your AI was not started\. You can go on without it/);
  assert.match(browser.html, /my-project-save/);
  await browser.press('Leave without saving');
  assert.match(browser.text, /Nothing was written/);
  assert.ok(!existsSync(queue.file));
});

test('whoever leaves by an earlier page ends the work of the AI as well', async (t) => {
  let begun = (): void => undefined;
  const working = new Promise<void>((resolve) => {
    begun = resolve;
  });
  let cancelled = false;
  const { adapter } = reader(ANSWER);
  const start: typeof adapter.start = () => {
    begun();
    let end = (_: AgentResult): void => undefined;
    const result = new Promise<AgentResult>((resolve) => {
      end = resolve;
    });
    return {
      result,
      cancel: async () => {
        cancelled = true;
        end({
          ...{ outcome: 'cancelled', structured: null, model: null, duration_ms: 1, error: null },
          usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
        });
      },
    };
  };
  const queue = queueProject(t, { runner: { adapters: async () => [{ ...adapter, start }] } });
  const browser = await begin(t, queue);
  const first = browser.form(AI, { ...HELP, ...SENT, amount: 'few' });
  await browser.press(AI, { ...HELP, ...SENT, amount: 'few' });
  await browser.press('No, do not start it');
  const leave = browser.form('Leave without saving');
  await browser.post(first.path, first.body);
  for (let tries = 0; tries < 200 && !/Yes, start/.test(browser.text); tries++)
    await browser.get(`${browser.base}my-project`);
  const yes = browser.form(/^Yes/);
  await browser.post(yes.path, yes.body);
  await working;
  await browser.post(leave.path, leave.body);
  assert.ok(cancelled, 'nobody sees it any more, so it must not go on');
});

test('a project that says nothing about its tests gets one more question', async (t) => {
  const queue = unusualProject(t, { fetch: registry().fetch });
  const browser = await begin(t, queue);
  await browser.press(HAND, { ...HELP, 'type-bugfix': 'yes' });
  assert.match(browser.text, /How do your tests run\?[\s\S]*Nothing in your project says it/);
  const own = { tests: 'own', 's:test_plan.image': 'golang', 's:test_plan.tests': 'go test ./...' };
  await browser.press('Continue', own);
  assert.match(browser.text, /Container image with your tools[\s\S]*needs a version/);
  assert.match(browser.html, /go test \.\/\.\.\.<\/textarea>/, 'nothing has to be typed twice');
  await browser.press('Continue', { ...own, 's:test_plan.image': 'golang:1.25' });
  assert.match(browser.text, /bug fixes[\s\S]*Your tests run with "go test \.\/\.\.\."/);
  await browser.press(SAVE);
  assert.deepEqual((await policyIn(queue.file)).test_plan?.tests, ['go test ./...']);
});

test('a command typed into the form protects the script behind it', async (t) => {
  const queue = withHiddenScript(queueProject(t));
  const browser = await begin(t, queue);
  await browser.press(HAND, HELP);
  await browser.press(CHANGE);
  await browser.press('Continue', { 's:test_plan.checks': 'npm run lint' });
  assert.match(browser.text, /tools\/lint\.mjs/);
  await browser.press(SAVE, { image: '' });
  assert.deepEqual((await policyIn(queue.file)).changes.protected_paths, [HIDDEN_SCRIPT]);
});

test('a registry that does not answer costs nothing, and the file can be saved without it', async (t) => {
  const queue = queueProject(t);
  const browser = await begin(t, queue);
  await browser.press(HAND, HELP);
  await browser.press(SAVE);
  assert.ok(!existsSync(queue.file));
  assert.match(browser.text, /Check your policy/);
  await browser.press(SAVE, { image: '' });
  assert.deepEqual((await policyIn(queue.file)).tasks.types, ['documentation']);
});

test('the file can be edited as text, and a mistake costs nothing', async (t) => {
  const queue = queueProject(t);
  put(queue.file, 'version: 1\nenabled: true\n# mine\n');
  const browser = await begin(t, queue);
  assert.match(browser.text, /You started from the file that is there now/);
  await browser.press(CHANGE);
  await follow(browser, 'Edit the file as text instead');
  assert.match(browser.html, /version: 1\nenabled: true\n# mine/);
  const wrong = 'version: 1\r\nenabled: true\r\n# mine <b>\r\nchanges: {max_files: 900}\r\n';
  await browser.press('Check it and continue', { text: wrong });
  assert.match(browser.text, /nothing was taken over: Line 4: changes\.max_files/);
  assert.match(browser.html, /# mine &lt;b&gt;/);
  await browser.press('Check it and continue', { text: wrong.replace('900', '9') });
  assert.match(browser.text, /Check your policy/);
  await browser.press('Replace the file in my project');
  assert.equal(readFileSync(queue.file, 'utf8'), wrong.replaceAll('\r\n', '\n').replace('900', '9'));
});

test('a form that nobody touched changes nothing', async (t) => {
  const queue = queueProject(t);
  const text = `version: 1
enabled: true
tasks: {types: [documentation, improvement], eligible_labels: [help, more], approvers: [mona]}
quality: {test_profile: custom}
test_plan: {image: "docker.io/library/golang:1.25@sha256:${'0'.repeat(64)}", tests: [make test]}
instructions: {general: "Be kind.\\n\\nBe brief."}
submission: {mode: verified_only, sign_off: dco, max_pull_requests_per_week: 7}
checks: {eligible_labels: [look], pull_requests: all}
`;
  put(queue.file, text);
  const browser = await begin(t, queue);
  await follow(browser, 'Answer the first questions again');
  assert.match(browser.text, /As it is now: every new one[\s\S]*As it is now, with my own numbers/);
  await browser.press('Continue');
  await browser.press(CHANGE);
  await browser.press('Continue');
  await browser.press('Replace the file in my project');
  assert.deepEqual(await policyIn(queue.file), await parsePolicyOf(text));
});

test('turning the preview into real work later, or asking for checks, is one question and two buttons', async (t) => {
  const queue = queueProject(t, { fetch: registry().fetch });
  put(queue.file, 'version: 1\nenabled: true\ntasks: {types: [documentation], approvers: [mona]}\n');
  const browser = await begin(t, queue);
  await follow(browser, 'Answer the first questions again');
  assert.match(browser.text, /Your answers so far are already chosen/);
  // A real browser does not send the form while one of them has no answer.
  for (const name of ['amount', 'tested_by', 'submission'])
    assert.match(browser.html, new RegExp(`name="${name}"[^>]* checked`), name);
  await browser.press('Continue', { ...SENT, 'want-checks': 'yes' });
  await browser.press('Replace the file in my project');
  const policy = await policyIn(queue.file);
  assert.equal(policy.submission.mode, 'verified_only');
  assert.equal(policy.checks?.pull_requests, 'labelled');
  assert.deepEqual(policy.tasks.approvers, ['mona']);
});

async function parsePolicyOf(text: string) {
  const result = await parsePolicy(text);
  assert.ok(result.ok);
  return result.policy;
}

test('text from the project or the AI is shown as text', async (t) => {
  const nasty = '"><script>alert(1)</script><form action=x>';
  const queue = withReader(t, {
    proposals: [propose('instructions.general', nasty), propose('guidelines', nasty)],
    questions: [{ question: nasty, why: nasty, setting: 'instructions.general' }],
  });
  const browser = await begin(t, queue);
  await browser.press(AI, HELP);
  await browser.press(/^Yes, start/);
  assert.match(browser.html, /&lt;script&gt;/);
  assert.doesNotMatch(browser.html, /<script|<form action=x/);
  await browser.press(CHANGE, { 'take-idea': 'yes' });
  assert.match(browser.html, /&lt;script&gt;/);
  assert.doesNotMatch(browser.html, /<script|<form action=x/);
});

test('the command and the assistant can open the page at the right place, but not while the person works on it', async (t) => {
  const { person, repo } = queueProject(t);
  const page = await openPage(new Context(person.deps()));
  t.after(() => page.close());
  const setup = await ProjectSetup.begin(new Folder(repo));
  assert.equal(page.busy, false);
  assert.equal(page.showProject(setup), true);
  const browser = await Browser.open(page.freshLink());
  assert.match(browser.text, /What would you like\?/, 'the first page is the setup');
  assert.ok(browser.text.includes(repo));
  await browser.press(HAND, HELP);
  assert.equal(page.busy, true);
  assert.equal(page.showProject(await ProjectSetup.begin(new Folder(repo))), false);
});

test('every setting has a name in plain words and one place in the review', () => {
  assert.deepEqual(SECTIONS.flatMap(({ settings }) => settings).toSorted(), [...SETTING_NAMES].toSorted());
  for (const setting of SETTING_NAMES) assert.doesNotMatch(titleOf(setting), /undefined|_/, setting);
});

test('a policy about AI in the project is a question of its own, and a missing yes is explained', async (t) => {
  const rules = 'We do not accept contributions written with AI.';
  const setUp = async (options: { yes: boolean }) => {
    const { fetch } = registry();
    const queue = queueProject(t, { fetch });
    put(`${queue.repo}/AI_POLICY.md`, `# AI\n\n${rules}\n`, 0o644);
    const browser = await begin(t, queue);
    await browser.press(HAND, { ...HELP, ...SENT });
    assert.match(browser.text, /Do both hold together/);
    assert.match(
      browser.text,
      /AI_POLICY\.md[\s\S]*Found in your project\. Software cannot tell a ban from a welcome/,
    );
    assert.doesNotMatch(browser.text, /Your AI’s own idea/, 'no AI was asked');
    const [box] = [...browser.html.matchAll(/<input type="checkbox"[^>]*AI_POLICY\.md[^>]*>/g)].map(
      ([tag]) => tag,
    );
    assert.ok(box && !/ checked/.test(box), 'nobody says yes by looking away');
    const name = decoded(/ name="([^"]*)"/.exec(box)![1]!);
    await browser.press(SAVE, options.yes ? { [name]: 'yes' } : {});
    return { browser, policy: await policyIn(queue.file) };
  };
  const no = await setUp({ yes: false });
  assert.deepEqual(no.policy.guidelines.includes('AI_POLICY.md'), false);
  assert.match(no.browser.text, /Please check: AI_POLICY\.md[\s\S]*no work starts[\s\S]*policy init/);
  const yes = await setUp({ yes: true });
  assert.ok(yes.policy.guidelines.includes('AI_POLICY.md'));
  assert.doesNotMatch(yes.browser.text, /no work starts/);
});

test('whose AI makes the final check and the security review is asked only of whoever wants real pull requests, and a wrong name costs nothing else', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  assert.match(
    browser.text,
    /Whose AI makes the final check\?[\s\S]*several accounts\. This check protects you[\s\S]*Any volunteer[\s\S]*People I choose[\s\S]*Only me \(recommended\)[\s\S]*Work waits until then, and you cannot check your own work[\s\S]*Whose AI does the security review\? It runs again for every version[\s\S]*Any volunteer \(recommended\)[\s\S]*People I choose[\s\S]*Only me/,
  );
  // Answered, but hidden by the preview: it counts for nothing.
  await browser.press(HAND, {
    ...{ ...HELP, submission: 'preview', last_look: 'me', last_names: 'octocat' },
    ...{ security: 'me', security_names: 'octocat' },
  });
  assert.doesNotMatch(browser.text, /by the AI of/);

  await browser.get(`${browser.base}my-project-questions`);
  const real = { submission: 'verified_only', amount: 'few', last_look: 'me', security: 'anybody' };
  for (const last_names of ['', 'not a name!']) {
    await browser.press('Continue', { ...real, last_names });
    assert.match(browser.text, /Whose AI makes the final check/, 'the question comes back');
    assert.match(browser.html, /class="problem"/);
    assert.match(browser.html, /name="amount" value="few" required checked/, 'the other answers are kept');
    assert.match(browser.html, /name="last_look" value="me" required checked/);
  }
  await browser.press('Continue', { ...real, last_names: 'octocat', security: 'me', security_names: 'a b' });
  assert.match(browser.text, /With "Only me", write one GitHub name/);
  assert.match(browser.html, /name="security" value="me" required checked/);
  await browser.press('Continue', {
    ...{ ...real, last_look: 'chosen', last_names: 'octocat, hubot' },
    ...{ security: 'me', security_names: 'octocat' },
  });
  assert.match(browser.text, /The security review of every change is done by the AI of octocat/);
  assert.match(
    browser.text,
    /The final check of every change is made by the AI of one of these people: octocat and hubot/,
  );
  await browser.press(SAVE);
  assert.match(
    browser.text,
    /To do the security review and make the final check yourself[\s\S]*The others whom you named set it up as well, and add your project:? [\w-]+ projects add/,
    'each of them has to add the project',
  );
  const { quality, submission } = await policyIn(queue.file);
  assert.deepEqual(quality.trusted_reviewers, ['octocat', 'hubot']);
  assert.deepEqual(quality.security_reviewers, ['octocat']);
  assert.equal(submission.max_open_pull_requests, 3);
});

test('without an assistant on this computer the page suggests any volunteer, and says what is missing', async (t) => {
  const { fetch } = registry();
  const browser = await begin(t, queueProject(t, { fetch, runner: { adapters: async () => [] } }));
  assert.match(
    browser.text,
    /Whose AI makes the final check\?[\s\S]*Claude Code was not found on this computer[\s\S]*Any volunteer \(recommended\)[\s\S]*Whose AI does the security review/,
  );
  assert.match(browser.html, /name="last_look" value="anybody" required checked/);
});

test('trusted reviewers are a setting among the others, with the price next to it', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  assert.doesNotMatch(browser.text, /trust/i, 'none of the first questions');
  await browser.press(HAND, HELP);
  await browser.get(`${browser.base}my-project-hand`);
  assert.match(
    browser.text,
    /Person whose AI makes the final check[\s\S]*This helps most against one person with several accounts[\s\S]*Nobody checks their own work, so name a second person if your own AI writes changes/,
  );
  await browser.press('Continue', { 's:quality.trusted_reviewers': 'octocat' });
  assert.match(browser.text, /The final check of every change is made by the AI of octocat/);
  await browser.press(SAVE);
  assert.match(browser.text, /Please check: Only octocat can make the final check/);
  assert.deepEqual((await policyIn(queue.file)).quality.trusted_reviewers, ['octocat']);
});

test('an AI may name trusted people only as a question, with the line of the project for each of them', async (t) => {
  const { adapter } = reader({
    proposals: [
      propose('quality.trusted_reviewers', 'octocat', ['MAINTAINERS.md', 1, 'Maintainer: @octocat']),
      propose('quality.trusted_reviewers', 'hubot', ['MAINTAINERS.md', 2, 'Maintainer: @hubot']),
    ],
    questions: [],
  });
  const { fetch } = registry();
  const queue = queueProject(t, { fetch, runner: { adapters: async () => [adapter] } });
  put(`${queue.repo}/MAINTAINERS.md`, 'Maintainer: @octocat\nMaintainer: @hubot\n', 0o644);
  execFileSync('git', ['add', 'MAINTAINERS.md'], { cwd: queue.repo });
  const browser = await begin(t, queue);
  await browser.press(AI, HELP);
  await browser.press(/^Yes, start/);
  assert.match(
    browser.text,
    /octocat: From MAINTAINERS\.md, line 1[\s\S]*hubot: From MAINTAINERS\.md, line 2/,
  );
  assert.doesNotMatch(browser.text, /octocat, hubot[^:]*Your AI’s own idea/);
  await browser.press(SAVE);
  assert.equal(
    (await policyIn(queue.file)).quality.trusted_reviewers,
    undefined,
    'without a yes nobody is named',
  );
});

const WORKFLOW =
  'on: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: go test ./...\n';

test('whoever leaves the tests to their own project is asked for no command and no image', async (t) => {
  const { fetch, asked } = registry();
  const queue = unusualProject(t, { fetch });
  const browser = await begin(t, queue);
  assert.match(browser.text, /I found no tests in \.github\/workflows that run on pull requests/);
  await browser.press(HAND, {
    ...HELP,
    'type-bugfix': 'yes',
    tested_by: 'project',
    ...SENT,
  });
  assert.doesNotMatch(browser.text, /How do your tests run\?|exact version|Try your tests/);
  assert.match(
    browser.text,
    /No volunteer runs your tests\. Your project does it itself on every pull request/,
  );
  assert.match(browser.text, /Each change needs three different accounts/);
  await browser.press(CHANGE);
  assert.doesNotMatch(browser.html, /test_plan|name="tests"/);
  await browser.press('Continue', { 's:instructions.general': 'Be kind.' });
  await browser.press(SAVE);
  assert.doesNotMatch(browser.text, /not tried yet/);
  const { quality, test_plan, tasks } = await policyIn(queue.file);
  assert.deepEqual([quality.require_independent_test_run, quality.test_profile], [false, 'docs-only']);
  assert.equal(test_plan, undefined);
  assert.ok(tasks.types.includes('bugfix'));
  assert.deepEqual(asked, [], 'no registry is asked');
});

test('what the project already does on pull requests is said by name, and the answer can be taken back', async (t) => {
  const queue = queueProject(t, { fetch: registry().fetch });
  put(`${queue.repo}/.github/workflows/ci.yml`, WORKFLOW, 0o644);
  const browser = await begin(t, queue);
  assert.match(
    browser.text,
    /\.github\/workflows\/ci\.yml runs on pull requests already\. Please check that it runs your tests/,
  );
  await browser.press(HAND, { ...HELP, tested_by: 'project' });
  await follow(browser, 'Answer the first questions again');
  assert.match(browser.html, /name="tested_by" value="project"[^>]* checked/);
  await browser.press('Continue', { tested_by: 'volunteer' });
  assert.match(browser.text, /Your tests run with "go test/, 'found in the project, as before');
  await browser.press(SAVE);
  const { quality } = await policyIn(queue.file);
  assert.deepEqual([quality.require_independent_test_run, quality.test_profile], [true, 'custom']);
});

test('with an AI, its ideas for commands go away with the answer that needs none', async (t) => {
  const queue = withReader(t, {
    proposals: [
      propose('quality.test_profile', 'custom'),
      propose('test_plan.image', 'golang:1.25'),
      propose('test_plan.tests', 'go test -race ./...'),
      propose('instructions.general', 'Write short functions.'),
    ],
    questions: [],
  });
  const browser = await begin(t, queue);
  await browser.press(AI, { ...HELP, tested_by: 'project' });
  await browser.press(/^Yes, start/);
  assert.match(browser.text, /Write short functions/);
  assert.doesNotMatch(browser.text, /go test -race|golang/);
  await browser.press(SAVE, { 'take-idea': 'yes' });
  const { quality, test_plan } = await policyIn(queue.file);
  assert.deepEqual([quality.require_independent_test_run, test_plan], [false, undefined]);
});

const STAKES = 'What happens if something goes wrong in your project?';
const ABOUT = 'What the AI cannot see in your code';

test('one optional question with three buttons, one box, and nothing more is needed', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  assert.ok(!browser.text.includes(STAKES), 'none of the first questions');
  await browser.press(HAND, HELP);
  assert.match(browser.text, /Optional\. Work for the website of a club/);
  assert.ok(browser.text.indexOf(STAKES) < browser.text.indexOf('Save to my project'));
  await browser.press('Not much');
  assert.match(
    browser.text,
    /What it is for, and who uses it For example: The website of a small sports club/,
  );
  await browser.press('Continue', { 's:about.purpose': 'The website of a club.\r\nParents use it.' });
  assert.ok(!browser.text.includes(STAKES), 'asked once');
  assert.match(browser.text, /keep the work simple\. Whoever looks for security holes is never told that/);
  assert.match(browser.text, /What it is for, and who uses it: The website of a club\.\s+Parents use it\./);
  await browser.press(SAVE);
  const { about, quality, changes } = await policyIn(queue.file);
  assert.equal(about?.purpose, 'The website of a club.\nParents use it.');
  assert.equal(about?.risk, 'low');
  assert.deepEqual([quality.independent_reviews, changes.max_files], [2, 5]);
});

test('"annoying" writes nothing and is not asked again, and whoever says nothing gets a file without it', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  await browser.press(HAND, HELP);
  await browser.press('It would be annoying for many people');
  await browser.press('Continue');
  assert.ok(!browser.text.includes(STAKES));
  await browser.press(SAVE);
  const { about } = await policyIn(queue.file);
  assert.deepEqual([about?.risk, about?.purpose], [undefined, undefined]);
});

test('stricter settings are named one by one, and come only with a yes', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  const browser = await begin(t, queue);
  await browser.press(HAND, HELP);
  await browser.press('A lot is at stake, and somebody may really try');
  assert.match(
    browser.text,
    /Do you also want stricter settings\? Yes\. Three AIs of other people review each change, not 2\. One change has at most 3 files, not 5\. One change has at most 100 changed lines, not 200\. It takes longer/,
  );
  assert.match(
    browser.text,
    /might attack it[^?]*The file is public, so name no weakness that is still open/,
  );
  const first = {
    's:about.purpose': 'Shows nurses who gets which medicine.',
    's:about.threats': 'A wrong dose must never be shown.',
    's:about.stage': 'stable',
    's:about.supports': 'Node 24 and newer\nNo internet for days',
    'place-1': 'security',
    'place-2': 'reliability',
  };
  await browser.press('Continue', { ...first, 's:quality.trusted_reviewers': 'octocat hu_bot' });
  assert.match(browser.text, /"hu_bot" is not a GitHub name/);
  assert.match(browser.html, /octocat hu_bot<\/textarea>/, 'nothing has to be typed twice');
  await browser.press('Continue', { 's:quality.trusted_reviewers': 'octocat\nhubot' });
  assert.match(browser.text, /Volunteers may help with/);

  await follow(browser, ABOUT);
  assert.match(browser.html, /<option value="reliability" selected>that it always works/);
  await browser.press('Continue', { 'place-1': 'privacy', 'place-2': 'privacy' });
  assert.match(browser.text, /name each one once/);
  await browser.press('Continue', { 'place-1': 'security', 'place-2': 'reliability' });
  assert.match(browser.text, /they expect skilled attackers with time and money/);
  await browser.press(SAVE);
  const before = await policyIn(queue.file);
  assert.deepEqual(before.about?.priorities, ['security', 'reliability']);
  assert.deepEqual(before.about?.supports, ['Node 24 and newer', 'No internet for days']);
  assert.equal(before.about?.stage, 'stable');
  assert.deepEqual(before.quality.trusted_reviewers, ['octocat', 'hubot']);
  assert.deepEqual([before.quality.independent_reviews, before.changes.max_files], [2, 5], 'without a yes');

  const again = await begin(t, queue);
  await follow(again, ABOUT);
  await again.press('Continue', { stricter: 'yes' });
  await again.press('Replace the file in my project');
  const { quality, changes, about } = await policyIn(queue.file);
  assert.deepEqual([quality.independent_reviews, changes.max_files, changes.max_diff_lines], [3, 3, 100]);
  assert.deepEqual(about, before.about, 'nothing else changed');
});

test('what an AI thinks about the stakes is shown with its line, and only a button answers it', async (t) => {
  const { adapter } = reader({
    proposals: [
      propose('about.risk', 'high', ['CONTRIBUTING.md', 3, 'Errors are returned, never thrown away.']),
      propose('about.purpose', 'A queue for a hospital.'),
    ],
    questions: [],
  });
  const { fetch } = registry();
  const queue = queueProject(t, { fetch, runner: { adapters: async () => [adapter] } });
  const browser = await begin(t, queue);
  await browser.press(AI, HELP);
  await browser.press(/^Yes, start/);
  assert.match(
    browser.text,
    /Your AI thinks: a lot, and somebody may really try to break in\. From CONTRIBUTING\.md, line 3/,
  );
  assert.doesNotMatch(browser.text, /Is this how much is at stake/, 'not asked a second time in another way');
  await browser.press('A lot is at stake, and somebody may really try');
  assert.match(browser.text, /Do you also want stricter settings\?/);
  await browser.press('Continue', { stricter: 'yes' });
  await browser.press(SAVE, { 'take-idea': 'yes' });
  const { about, quality } = await policyIn(queue.file);
  assert.deepEqual([about?.risk, quality.independent_reviews], ['high', 3]);
  assert.match(about!.purpose!, /A queue for a hospital\./);
});

test('a file that is stricter already is never made looser, and only the rest is offered', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  put(
    queue.file,
    'version: 1\nenabled: true\nabout: {risk: high}\ntasks: {types: [documentation]}\nchanges: {max_files: 2}\nquality: {independent_reviews: 4}\n',
    0o644,
  );
  const browser = await begin(t, queue);
  assert.ok(!browser.text.includes(STAKES), 'the file has the answer');
  await follow(browser, ABOUT);
  assert.match(
    browser.text,
    /stricter settings\? Yes\. One change has at most 100 changed lines, not 200\. It takes/,
  );
  await browser.press('Continue', { stricter: 'yes' });
  await follow(browser, ABOUT);
  assert.match(browser.text, /size of a change are strict already/);
  await browser.press('Continue', { risk: 'normal' });
  await browser.press('Replace the file in my project');
  const { about, quality, changes } = await policyIn(queue.file);
  assert.equal(about, undefined, '"normal" is what leaving it out means');
  assert.deepEqual([quality.independent_reviews, changes.max_files, changes.max_diff_lines], [4, 2, 100]);
});

test('a checks-only maintainer can edit checks.max_per_week in More settings', async (t) => {
  const { fetch } = registry();
  const queue = queueProject(t, { fetch });
  put(
    queue.file,
    'version: 1\nenabled: true\nchecks: {eligible_labels: [ai-check-welcome], pull_requests: outside, max_per_week: 10}\n',
    0o644,
  );
  const browser = await begin(t, queue);
  await browser.press(CHANGE);
  assert.match(browser.html, /name="s:checks\.max_per_week"/);
  await browser.press('Continue', { 's:checks.max_per_week': '4' });
  await browser.press('Replace the file in my project');
  const policy = await policyIn(queue.file);
  assert.equal(policy.checks?.max_per_week, 4);
});

test('an older tab of another project changes nothing', async (t) => {
  const [first, second] = [queueProject(t), queueProject(t)];
  const page = await openPage(new Context({ ...first.person.deps(), cwd: first.repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}my-project-text`);
  const old = browser.form('Check it and continue', { text: 'version: 1\nenabled: true\n# FIRST\n' });
  page.showProject(await ProjectSetup.begin(await projectFolder(second.repo, second.repo)));
  await browser.post(old.path, old.body);
  await browser.get(`${browser.base}my-project-text`);
  assert.match(browser.text, /That button was for another project\. Nothing was changed\./);
  assert.doesNotMatch(browser.html, /# FIRST/);
});
