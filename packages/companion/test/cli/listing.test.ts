import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { POLICY_PATH, PRODUCT, type SentenceCode } from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import { Browser, visit } from './browser.ts';
import { type Answer, HEAD, INIT, Person, type PersonOptions, put } from './helpers.ts';
import { reader } from './queue-project.ts';
import { at, atGitHub, board, checkout, entry, ORIGIN } from './result-list.ts';

/** How a maintainer gets on the list without being a volunteer. The board is a fake. */

const POLICY = `version: 1
enabled: true
quality: {test_profile: node-test}
tasks: {types: [improvement, bugfix]}
submission: {mode: verified_only}
`;
const YES: Answer = [
  /acme\/queue is not on the list yet[\s\S]*sends its name to https:\/\/board\.example[\s\S]*no account[\s\S]*Add it to the list now\?/,
  'y',
];
/** A board that does not know the project. It has our labels, or some with names of their own. */
const nobody = (policy?: string) =>
  board([[entry(9, 'verified')]], undefined, {
    known: [],
    ...(policy ? { github: atGitHub({ [POLICY_PATH]: policy }) } : {}),
  });
const OWN_NAMES = POLICY.replace('tasks: {', 'tasks: {eligible_labels: [help-us], ');

/** Everybody knows this board, as it will be when there is a public one. */
function withPublicBoard(t: TestContext): void {
  const product = PRODUCT as { board: string | null };
  const before = product.board;
  product.board = ORIGIN;
  t.after(() => {
    product.board = before;
  });
}

const unsigned = (headers: Headers): boolean =>
  ![...headers.keys()].some((name) => /auth|cookie|sign|device/.test(name));

test('one command puts a project on the list, without a setup and without an account', async (t) => {
  const { fetch, posts } = nobody();
  const { person, repo } = checkout(t, { fetch });
  const { code, text } = await person.run(['projects', 'register', ...at], [], false, { cwd: repo });
  assert.equal(code, 0, text);
  assert.match(text, /acme\/queue is on the list now/);
  assert.equal(posts().length, 1);
  assert.deepEqual(
    JSON.parse(posts()[0]!.body),
    { owner: 'acme', name: 'queue' },
    'the name and nothing else',
  );
  assert.ok(unsigned(posts()[0]!.headers));
});

test('the public board finds our labels by itself, so inbox only says how long it takes', async (t) => {
  withPublicBoard(t);
  const { fetch, posts } = nobody();
  const person = new Person(t, 'mona', { fetch });
  const { code, text } = await person.run(['inbox', 'acme/queue']);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /Nothing waits for you in acme\/queue\.\nThe board does not know your project yet\. It looks at GitHub for the labels "ai-contribution-welcome" and "ai-check-welcome" by itself every few minutes, .*within half an hour[\s\S]*projects register acme\/queue$/m,
  );
  const { browser } = await visit(t, person);
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { repository: 'acme/queue' });
  assert.match(browser.text, /The board does not know your project yet[\s\S]*within half an hour/);
  assert.doesNotMatch(browser.html, /Add it to the list/);
  assert.equal(posts().length, 0);
});

test('before the policy is on GitHub, only that is said', async (t) => {
  withPublicBoard(t);
  const github = new FakeGitHub();
  github.addRepo({ owner: 'acme', name: 'queue', head: HEAD, files: {} });
  const person = new Person(t, 'mona', { fetch: board([], undefined, { known: [], github }).fetch });
  const { text } = await person.run(['inbox', 'acme/queue']);
  assert.match(text, /no `\.github\/ai-contributions\.yml` on its main branch.*policy init\n/);
  assert.doesNotMatch(text, /half an hour|register|does not know/);
});

test('labels with names of their own are not found, so inbox offers it, also at the public board', async (t) => {
  withPublicBoard(t);
  const { fetch, posts } = nobody(OWN_NAMES);
  const { code, text } = await new Person(t, 'mona', { fetch }).run(['inbox', 'acme/queue'], [YES]);
  assert.equal(code, 0, text);
  assert.equal(posts().length, 1);
});

test('the board of somebody else may not look, so inbox offers it, and shows the list right after a yes', async (t) => {
  const { fetch, posts } = nobody();
  const person = new Person(t, 'mona', { fetch });
  const no = await person.run(['inbox', 'acme/queue', ...at], [[YES[0], 'n']]);
  assert.equal(no.code, 0);
  assert.match(no.text, /Nothing waits for you[\s\S]*To add it: invitedhands projects register/);
  assert.equal(posts().length, 0, 'nothing is sent without a yes');
  const yes = await person.run(['inbox', 'acme/queue', ...at], [YES]);
  assert.equal(yes.code, 0, yes.text);
  assert.match(yes.text, /is on the list now[\s\S]*1 is ready for you/);
  const later = await person.run(['inbox', 'acme/queue', ...at]);
  assert.doesNotMatch(later.text, /list yet|Add it/, 'nobody is asked twice');
});

test('a script, an agent program or --json gets the command instead of a question', async (t) => {
  const { fetch, posts } = nobody();
  const person = new Person(t, 'mona', { fetch });
  const script = await person.run(['inbox', 'acme/queue', ...at], [], false);
  const json = await person.run(['inbox', 'acme/queue', ...at, '--json']);
  person.env = { ...person.env, CLAUDECODE: '1' };
  const agent = await person.run(['inbox', 'acme/queue', ...at]);
  for (const { code, text } of [script, json, agent]) {
    assert.equal(code, 0);
    assert.match(text, /To add it: invitedhands projects register acme\/queue --board https/);
  }
  assert.equal(posts().length, 0);
});

test('a refusal says what is wrong and what to do', async (t) => {
  const cases: [number, SentenceCode, RegExp][] = [
    [
      422,
      'policy_missing',
      /commit and push .*\nThis project has no `\.github\/ai-contributions\.yml` on its main branch\..*\n.*policy check/,
    ],
    [401, 'not_connected', /only from people who take part themselves[\s\S]*invitedhands setup/],
    [429, 'too_many_new_projects', /Too many projects are being added right now/],
  ];
  for (const [status, says, expected] of cases) {
    const { fetch } = board([], undefined, { known: [], refusal: { status, code: 'no', says } });
    const person = new Person(t, 'mona', { fetch });
    const { code, text } = await person.run(['projects', 'register', 'acme/queue', ...at], [], false);
    assert.notEqual(code, 0);
    assert.match(text, expected);
    assert.doesNotMatch(text, /unexpected/);
  }
});

test('the public board is the last choice, and nobody is connected who refused that', async (t) => {
  const { fetch, asked } = nobody();
  const person = new Person(t, 'mona', { fetch });
  assert.match((await person.run(['inbox', 'acme/queue'], [], false)).text, /no public one yet/);
  withPublicBoard(t);
  const found = await person.run(['inbox', 'acme/queue'], [], false);
  assert.match(found.text, /does not know your project yet/);
  assert.match(found.text, /projects register acme\/queue$/m, 'the address is not needed in the command');
  assert.equal(new URL(asked[0]!.url).origin, ORIGIN);

  await person.run(INIT, [], false);
  const config = person.config();
  const own = { ...config, board: 'https://own.example' };
  writeFileSync(person.paths.config, JSON.stringify(own));
  asked.length = 0;
  await person.run(['inbox', 'acme/queue'], [], false);
  assert.equal(new URL(asked[0]!.url).origin, 'https://own.example', 'the own settings come first');

  const refused = { ...config, consent: { ...config.consent, network: null } };
  writeFileSync(person.paths.config, JSON.stringify(refused));
  asked.length = 0;
  const { code, text } = await person.run(['inbox', 'acme/queue'], [], false);
  assert.equal(code, 2);
  assert.match(text, /You have not agreed to contact a noticeboard/);
  assert.equal(asked.length, 0);
});

const DRAFT = {
  ...{ title: 'Sort the queue', what: 'Newest first.', why: '', kind: 'improvement' },
  ...{ criteria: ['The newest entry is first.'], files: 1, lines: 10, parts: [] },
};
function desk(t: TestContext, fetch: typeof globalThis.fetch, policy: string | null = POLICY) {
  const options: PersonOptions = {
    fetch,
    runner: { adapters: async () => [reader(DRAFT).adapter] },
    deps: { openBrowser: async () => true },
  };
  const queue = checkout(t, options);
  if (policy) put(queue.file, policy, 0o644);
  return queue;
}
const REQUEST: Answer[] = [
  [/What do you want\?/, 'Sort the queue.'],
  [/Start .* once\?/, { pick: /Yes, start/ }],
  [/What now\?/, { pick: /Open GitHub's form/ }],
];
/** The last question, whether to look at the issue. */
const DONE: Answer = [/Look now\?/, ''];

test('ask asks no board and nobody anything when the labels are ours', async (t) => {
  withPublicBoard(t);
  const { fetch, asked } = nobody();
  const { person, repo } = desk(t, fetch);
  const { code, text } = await person.run(['ask'], [...REQUEST, DONE], true, { cwd: repo });
  assert.equal(code, 0, text);
  assert.equal(asked.length, 0);
});

test('with labels of own names, ask offers it once the request is written, and only when the project is missing', async (t) => {
  withPublicBoard(t);
  const missing = nobody();
  const { person, repo } = desk(t, missing.fetch, OWN_NAMES);
  const first = await person.run(['ask'], [...REQUEST, YES, DONE], true, { cwd: repo });
  assert.equal(first.code, 0, first.text);
  assert.match(
    first.text,
    /is on the list now[\s\S]*What you do there/,
    'the steps at GitHub are the last thing to read',
  );
  const [look] = missing.asked;
  assert.equal(
    new URL(look!.url).pathname,
    '/v1/repositories',
    'the whole list, not a question about one project',
  );
  assert.equal(
    (await person.run(['ask'], [...REQUEST, DONE], true, { cwd: repo })).code,
    0,
    'no second offer',
  );
});

test('ask is done also when the list cannot be read, refuses, or makes no sense yet', async (t) => {
  withPublicBoard(t);
  const down: typeof fetch = async () => Response.json({ error: { code: 'x', says: 'x' } }, { status: 500 });
  const offline = desk(t, down, OWN_NAMES);
  assert.equal((await offline.person.run(['ask'], [...REQUEST, DONE], true, { cwd: offline.repo })).code, 0);

  const refusal = { status: 422, code: 'no', says: 'policy_missing' };
  const early = desk(t, board([], undefined, { known: [], refusal }).fetch, OWN_NAMES);
  const { code, text } = await early.person.run(['ask'], [...REQUEST, YES, DONE], true, { cwd: early.repo });
  assert.equal(code, 0);
  assert.match(
    text,
    /commit and push .*\nThis project has no `\.github\/ai-contributions\.yml` on its main branch\./,
  );

  const without = nobody();
  const none = desk(t, without.fetch, null);
  await none.person.run(['ask'], [...REQUEST, DONE], true, { cwd: none.repo });
  assert.equal(without.asked.length, 0, 'a project without a policy has nothing to list');
});

test('on the page it is one button, in both places, and it says where the name goes', async (t) => {
  withPublicBoard(t);
  for (const place of ['inbox', 'ask'] as const) {
    const { fetch, posts } = nobody(OWN_NAMES);
    const { person, repo } = desk(t, fetch, OWN_NAMES);
    const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
    t.after(() => page.close());
    const browser = await Browser.open(page.freshLink());
    await browser.get(`${browser.base}${place}`);
    if (place === 'ask') {
      await browser.press('Continue. I write it myself', { sentence: 'Sort the queue.' });
      await browser.press('Continue', { criteria: 'The newest entry is first.' });
    }
    assert.match(browser.text, /acme\/queue is not on the list yet[\s\S]*sends its name to https:\/\/board/);
    assert.equal(posts().length, 0);
    await browser.press('Add it to the list');
    assert.equal(posts().length, 1);
    assert.ok(unsigned(posts()[0]!.headers));
    assert.match(browser.text, /acme\/queue is on the list now/);
    assert.match(browser.text, place === 'inbox' ? /1 is ready for you/ : /Your request is ready/);
    assert.doesNotMatch(browser.html, /Add it to the list/);
  }
});

test('the button of an older tab does not put another project on the list', async (t) => {
  withPublicBoard(t);
  const { fetch, posts } = nobody(OWN_NAMES);
  const { person, repo } = desk(t, fetch, OWN_NAMES);
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  const older = browser.html;
  await browser.press('Look again', { repository: 'acme/other' });
  browser.html = older;
  await browser.press('Add it to the list');
  assert.equal(posts().length, 0);
  assert.match(browser.text, /That button was for another project\. Nothing was changed\./);
});

test('a refusal on the page keeps the request', async (t) => {
  withPublicBoard(t);
  const refusal = { status: 422, code: 'no', says: 'policy_missing' };
  const { person, repo } = desk(t, board([], undefined, { known: [], refusal }).fetch, OWN_NAMES);
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}ask`);
  await browser.press('Continue. I write it myself', { sentence: 'Sort the queue.' });
  await browser.press('Continue', { criteria: 'The newest entry is first.' });
  await browser.press('Add it to the list');
  assert.match(
    browser.text,
    /commit and push .*This project has no `\.github\/ai-contributions\.yml` on its main branch\. .*Open GitHub's form/,
  );
});
