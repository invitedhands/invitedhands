import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { FEATURES, type Feature, featuresOf, parsePolicy } from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import { applyBasics, basicsNow, onlyLaw, SHORT, WANTS } from '../../src/maintainer/basics.ts';
import { ProjectSetup } from '../../src/maintainer/project.ts';
import { type Browser, visit } from './browser.ts';
import { type Answer, environment, put } from './helpers.ts';
import {
  HELP,
  kinds,
  queueProject as localProject,
  propose,
  type Queue,
  reader,
  registry,
  wish,
} from './queue-project.ts';

/** "What would you like?" Each wish works without the others, and what nobody chose is off and never spoken of. */

const PROTECTED = 'version: 1\nenabled: true\nwatch: true\n';
const [ONLY_CHECKS, PROTECT] = SHORT.map(({ label }) => label) as [string, string];
const HAND = 'Continue. I decide the rest myself';
const now = (pick: RegExp, seen = /What now\?/): Answer => [seen, { pick }];
const KEPT: Answer = [/really be sent to you\?[\s\S]*\(your answer now\)/, ''];
const NAME = 'acme/queue';

/** A project that is on GitHub already, so its full name is known. */
function queueProject(...args: Parameters<typeof localProject>): Queue {
  const queue = localProject(...args);
  const url = `https://github.com/${NAME}.git`;
  const env = environment(queue.person.home);
  execFileSync('git', ['remote', 'add', 'origin', url], { cwd: queue.repo, env });
  return queue;
}

async function policyIn(file: string) {
  const result = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(result.ok, JSON.stringify(result));
  return result.policy;
}

async function setupPage(t: TestContext, queue: Queue): Promise<Browser> {
  const { browser } = await visit(t, queue.person);
  await browser.get(`${browser.base}my-project`);
  await browser.press('Continue', { folder: queue.repo });
  return browser;
}

/** Words that only matter to somebody whose project gets work or checks from volunteers. */
const ABOUT_HELP = /ai-contribution-welcome|ai-check-welcome|[Pp]ull requests? of ours|AI does every step/;

test('each wish works alone and switches on nothing else', async (t) => {
  for (const feature of FEATURES) {
    const { repo } = queueProject(t);
    const setup = await ProjectSetup.begin(new Folder(repo));
    assert.deepEqual(basicsNow(setup).wants, [], 'nothing is chosen before the person chose it');
    const answers = { ...basicsNow(setup), wants: [feature], types: ['documentation' as const] };
    applyBasics(setup, answers);
    const result = await setup.result();
    assert.ok(!result.problems, JSON.stringify(result.problems));
    // The questions of the law are asked in a review, so without one there is nothing to switch on.
    const on: Feature[] = onlyLaw(answers) ? [] : [feature];
    assert.deepEqual(featuresOf(result.policy), on);
    for (const [name, words] of [
      ['work', /ai-contribution-welcome/],
      ['checks', /ai-check-welcome/],
      ['plans', /ai-plan-welcome/],
      ['watch', /^watch: true/m],
    ] as const)
      assert.equal(words.test(result.text), name === feature, `${feature} and ${name}:\n${result.text}`);
  }
});

test('only protecting the project is one number and one choice, and nobody hears of volunteers', async (t) => {
  const { fetch, asked } = registry();
  const { person, repo, file } = queueProject(t, { fetch });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [[/2\. \[ \] Only protect my project[\s\S]*14 days/, '2'], now(/Save to my project/)],
  );
  assert.equal(code, 0, text);
  assert.deepEqual(featuresOf(await policyIn(file)), ['watch']);
  assert.doesNotMatch(readFileSync(file, 'utf8'), ABOUT_HELP);
  assert.doesNotMatch(text.slice(text.indexOf('What now?')), ABOUT_HELP);
  assert.deepEqual(asked, [], 'no container is looked up');

  const checked = await person.run(['policy', 'check', repo], [], false);
  assert.match(checked.text, /Switched on: a warning when a new version looks unusual\./);
  assert.doesNotMatch(checked.text, ABOUT_HELP);
});

test('on the page: one button for only protecting, and one for the save', async (t) => {
  const queue = queueProject(t);
  const browser = await setupPage(t, queue);
  assert.ok(browser.text.indexOf(PROTECT) < browser.text.indexOf('What would you like?'), 'it stands above');
  assert.match(browser.text, /Switching it off again takes 14 days/, 'said before the click');
  await browser.press(PROTECT);
  assert.ok(!existsSync(queue.file));
  assert.doesNotMatch(browser.text, ABOUT_HELP);
  await browser.press('Save to my project');
  assert.deepEqual(featuresOf(await policyIn(queue.file)), ['watch']);
  assert.doesNotMatch(browser.text, ABOUT_HELP);
});

const CI = '.github/workflows/ci.yml';
const testedAtGitHub = (queue: Queue): Queue => {
  put(
    path.join(queue.repo, CI),
    'on: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: go test ./...\n',
    0o644,
  );
  return queue;
};

test('only checks of pull requests: one number and one choice, and then the label', async (t) => {
  const { person, repo, file } = testedAtGitHub(queueProject(t));
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      [/1\. \[ \] Only have waiting pull requests checked[\s\S]*Nobody writes changes/, '1'],
      now(/Save to my project/),
    ],
  );
  assert.equal(code, 0, text);
  assert.match(
    text,
    /runs its own tests on pull requests, in \.github\/workflows\/ci\.yml\. So no volunteer runs them/,
  );
  const policy = await policyIn(file);
  assert.deepEqual(featuresOf(policy), ['checks']);
  assert.equal(policy.checks?.pull_requests, 'labelled');
  assert.equal(policy.quality.require_independent_test_run, false);
  assert.doesNotMatch(text.slice(text.indexOf('This is your policy')), /a change can reach you/);
  assert.match(
    text,
    /What you do next:\n {2}1\. Put the file on GitHub[\s\S]*\n {2}2\. To have a pull request checked, put the label "ai-check-welcome" on it\.[^\n]*\n {2}3\. See what waits for you, and read the reports[^\n]*inbox acme\/queue\n[^ ]/,
  );
});

test('only checks, and nothing runs the tests at GitHub: a volunteer does, and how is asked only when nobody knows', async (t) => {
  // Its workflow starts at a push, so it says nothing about a pull request from outside.
  const pushed = queueProject(t, { fetch: registry().fetch });
  const found = await pushed.person.run(
    ['policy', 'init', pushed.repo],
    [wish('1'), now(/Save to my project/)],
  );
  assert.equal(found.code, 0, found.text);
  const { quality, test_plan } = await policyIn(pushed.file);
  assert.deepEqual([quality.require_independent_test_run, test_plan?.tests], [true, ['go test ./...']]);

  const strange = queueProject(t);
  for (const name of ['go.mod', 'go.sum', '.github'])
    rmSync(path.join(strange.repo, name), { recursive: true });
  const asked = await strange.person.run(
    ['policy', 'init', strange.repo],
    [wish('1'), [/How do your tests run\?/, { pick: /npm test/ }], now(/Save to my project/)],
  );
  assert.equal(asked.code, 0, asked.text);
  assert.equal((await policyIn(strange.file)).quality.test_profile, 'npm-test');
});

test('on the page: one button for only checks, and one for the save', async (t) => {
  const queue = testedAtGitHub(queueProject(t));
  const browser = await setupPage(t, queue);
  await browser.press(ONLY_CHECKS);
  assert.match(browser.text, /runs its own tests on pull requests, in \.github\/workflows\/ci\.yml/);
  await browser.press('Save to my project');
  const policy = await policyIn(queue.file);
  assert.deepEqual(featuresOf(policy), ['checks']);
  assert.equal(policy.quality.require_independent_test_run, false);
});

test('whoever only wants help with the law answers its questions, and no file is written', async (t) => {
  const { person, repo, file } = queueProject(t);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [wish('7'), [/Does anybody have to pay/, { pick: /./ }]],
  );
  assert.match(text, /This needs no file in your project/, `${code}`);
  assert.ok(!existsSync(file));

  const queue = queueProject(t);
  const browser = await setupPage(t, queue);
  await browser.press(HAND, { 'want-cra': 'yes' });
  assert.match(browser.text, /Does anybody have to pay/);
  assert.ok(!existsSync(queue.file));
});

test('switching the warning off at a terminal needs the typed name, and any other answer leaves it on', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(file, PROTECTED, 0o644);
  const instead: Answer[] = [
    now(/Answer the first questions again/),
    [/\[x\] A warning when a new version/, '1'],
    kinds('1'),
    KEPT,
    now(/Replace the file/),
  ];
  const kept = await person.run(
    ['policy', 'init', repo],
    [
      ...instead,
      [/critical change[\s\S]*goes on for 14 days[\s\S]*type the name of your project, acme\/queue/, 'yes'],
      now(/Replace the file/, /stays on\. Nothing was written yet[\s\S]*What now\?/),
    ],
  );
  assert.equal(kept.code, 0, kept.text);
  assert.deepEqual(featuresOf(await policyIn(file)), ['work', 'watch'], 'everything else was taken over');

  const off = await person.run(
    ['policy', 'init', repo],
    [
      now(/Answer the first questions again/),
      [/\[x\] A warning when a new version/, '1'],
      kinds(''),
      KEPT,
      now(/Replace the file/),
      [/type the name of your project/, NAME],
    ],
  );
  assert.equal(off.code, 0, off.text);
  assert.deepEqual(featuresOf(await policyIn(file)), ['work']);
});

test('on the page the name is typed above the button, and another button leaves the warning on', async (t) => {
  const queue = queueProject(t);
  put(queue.file, PROTECTED, 0o644);
  const DOCS = { 'type-tests': '', 'type-bugfix': '' };
  const REPLACE = 'Replace the file in my project';
  const begin = async (): Promise<Browser> => {
    const browser = await setupPage(t, queue);
    await browser.get(`${browser.base}my-project-questions`);
    await browser.press('Continue', { 'want-watch': '', 'want-work': 'yes', ...DOCS });
    assert.match(browser.text, /This switches off the warning about unusual versions[\s\S]*critical change/);
    return browser;
  };
  const browser = await begin();
  for (const switch_off of ['', 'queue', 'yes']) {
    await browser.press(REPLACE, { switch_off });
    assert.match(browser.text, /Nothing was written/);
    assert.equal(readFileSync(queue.file, 'utf8'), PROTECTED);
  }
  await browser.press('Leave the warning on');
  assert.doesNotMatch(browser.text, /This switches off/);
  await browser.press(REPLACE);
  assert.deepEqual(featuresOf(await policyIn(queue.file)), ['work', 'watch']);

  put(queue.file, PROTECTED, 0o644);
  await (await begin()).press(REPLACE, { switch_off: NAME });
  assert.deepEqual(featuresOf(await policyIn(queue.file)), ['work']);
});

test('no edited text takes the warning out without the name', async (t) => {
  const queue = queueProject(t);
  const { file } = queue;
  put(file, PROTECTED, 0o644);
  const browser = await setupPage(t, queue);
  await browser.get(`${browser.base}my-project-text`);
  await browser.press('Check it and continue', { text: PROTECTED.replace('watch: true\n', '') });
  assert.match(browser.text, /This switches off the warning/);
  await browser.press('Replace the file in my project');
  assert.equal(readFileSync(file, 'utf8'), PROTECTED);
});

test('a file without a wish says so', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(file, 'version: 1\nenabled: true\n', 0o644);
  const checked = await person.run(['policy', 'check', repo], [], false);
  assert.match(checked.text, /This file switches nothing on yet\.[\s\S]*policy init/);
  assert.doesNotMatch(checked.text, ABOUT_HELP);
});

test('an assistant cannot bring in a kind of work that the person did not choose', async (t) => {
  const { adapter } = reader({
    proposals: [
      propose('tasks.types', 'documentation'),
      propose('watch', 'true'),
      propose('checks.pull_requests', 'all'),
    ],
    questions: [],
  });
  const { fetch } = registry();
  const queue = queueProject(t, { fetch, runner: { adapters: async () => [adapter] } });
  const browser = await setupPage(t, queue);
  await browser.press('Continue. My AI reads the project and suggests the rest; I decide', {
    'want-checks': HELP['want-checks'],
  });
  await browser.press(/^Yes, start/);
  await browser.press('Save to my project', { image: '' });
  const policy = await policyIn(queue.file);
  assert.deepEqual(featuresOf(policy), ['checks']);
  assert.equal(policy.checks?.pull_requests, 'labelled');
});

test('the words of a wish are the same everywhere, and only the watch is recommended', () => {
  assert.deepEqual(WANTS.map(({ value }) => value).toSorted(), [...FEATURES].toSorted());
  assert.deepEqual(
    WANTS.filter(({ label }) => label.includes('(recommended)')).map(({ value }) => value),
    ['watch'],
  );
});
