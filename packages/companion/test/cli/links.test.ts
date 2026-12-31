import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import { Browser, decoded, leadsOnlyToOurs } from './browser.ts';
import { offline, put } from './helpers.ts';
import { HELP, propose, type Queue, reader } from './queue-project.ts';
import { board, checkout, entry, MIXED, ORIGIN, refusal } from './result-list.ts';

/**
 * A project can be in the hands of somebody who wants a volunteer or a maintainer to open an address. Here every text that
 * it can write is such an address. The stand-in for a browser holds every page against the list in `browser.ts`.
 */

const AT_GITHUB = 'https://github.com/evil/update';
const BAIT = [
  `${AT_GITHUB} https://evil.example/run www.evil.example`,
  '[update](https://evil.example) <https://evil.example>',
  '"><a href="https://evil.example">update</a><script>alert(1)</script>',
].join(' ');

const links = (browser: Browser): string[] =>
  [...browser.html.matchAll(/<a href="([^"]*)"/g)].map(([, address]) => decoded(address!));

test('the check of every page finds what it must find', () => {
  for (const address of [
    AT_GITHUB,
    'https://evil.example/',
    '//evil.example/x',
    'https://github.com/acme/queue/releases/download/v1/setup.exe',
    'https://github.com/acme/queue/issues/new?labels=help-us',
    'javascript:alert(1)',
    'http://127.0.0.1:1/x',
  ])
    assert.throws(() => leadsOnlyToOurs(`<p><a href="${address}">x</a></p>`), /leads to/, address);
  for (const tag of ['<img src="/x/y">', '<script>alert(1)</script>'])
    assert.throws(() => leadsOnlyToOurs(tag), /brings anything along/);
  assert.throws(() => leadsOnlyToOurs('<form action="https://evil.example">'), /leads to/);
  leadsOnlyToOurs('<a href="https://github.com/acme/queue/pull/7">#7</a>');
});

const quote = (text: string): string => JSON.stringify(text);

test('a maintainer reads what volunteers and their assistants wrote, and none of it can be clicked', async (t) => {
  const stranger = entry(8, 'objections', {
    title: BAIT,
    reason: BAIT,
    notes: [BAIT],
    evidence_url: AT_GITHUB,
  });
  const refused = [refusal('issue', 5, { title: BAIT })];
  const { fetch } = board([[stranger, ...MIXED]], undefined, { lists: { refused } });
  const { person, repo } = checkout(t, { fetch });
  const browser = await pageIn(t, { person, repo }, 'inbox');
  await browser.press('Show the list', { board: ORIGIN });
  assert.ok(browser.text.includes(AT_GITHUB));
  assert.ok(links(browser).includes('https://github.com/acme/queue/pull/8'));
});

async function pageIn(t: TestContext, { person, repo }: Pick<Queue, 'person' | 'repo'>, view: string) {
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}${view}`);
  return browser;
}

test('a label of a project can look like an address, and stays text', async (t) => {
  const { adapter } = reader({
    ...{ title: BAIT, what: BAIT, why: BAIT, kind: 'improvement', criteria: [BAIT], files: 1, lines: 9 },
    parts: [],
  });
  const it = checkout(t, { fetch: offline, runner: { adapters: async () => [adapter] } });
  const tasks = `tasks: {types: [improvement], eligible_labels: [${quote(AT_GITHUB)}]}`;
  const checks = `checks: {pull_requests: labelled, eligible_labels: [${quote(AT_GITHUB)}]}`;
  put(
    it.file,
    `version: 1\nenabled: true\n${tasks}\n${checks}\nsubmission: {mode: verified_only}\nquality: {test_profile: node-test}\n`,
    0o644,
  );
  const ask = await pageIn(t, it, 'ask');
  await ask.press('Continue. My AI writes it down, and I check it', { sentence: BAIT });
  await ask.press(/Yes, start/);
  assert.match(
    ask.text,
    /create the label "https:\/\/github\.com\/evil\/update": https:\/\/github\.com\/acme/,
  );
  assert.ok(links(ask).includes('https://github.com/acme/queue/labels'));

  const setup = await pageIn(t, it, 'my-project');
  const again = links(setup).find((address) => address.endsWith('my-project-questions'));
  assert.ok(again, `${links(setup)}`);
  await setup.get(again);
  await setup.press('Continue', { 'want-checks': 'yes' });
  await setup.press('Replace the file in my project');
  assert.match(setup.text, /put the label "https:\/\/github\.com\/evil\/update" on it/);
  assert.ok(links(setup).includes('https://github.com/acme/queue/labels'));
});

test('what an assistant suggests for the policy stays text', async (t) => {
  const { adapter } = reader({
    proposals: [propose('instructions.general', BAIT)],
    questions: [{ question: BAIT, why: BAIT, setting: 'instructions.general' }],
  });
  const it = checkout(t, { fetch: offline, runner: { adapters: async () => [adapter] } });
  put(`${it.repo}/CONTRIBUTING.md`, `# Contributing\n\n${BAIT}\n`, 0o644);
  const browser = await pageIn(t, it, 'my-project');
  await browser.press('Continue. My AI reads the project and suggests the rest; I decide', HELP);
  await browser.press(/^Yes, start/);
  assert.ok(browser.text.includes(AT_GITHUB));
});
