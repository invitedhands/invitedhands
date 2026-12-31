import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { BOARD_REASONS, type Finding, type Work } from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import type { OpenChecks } from '../../src/maintainer/open-checks.ts';
import { openPage } from '../../src/page/server.ts';
import { content, Program } from './agent-program.ts';
import { Browser } from './browser.ts';
import { DAY, finished, INIT, NOW, Person, REPO, reviewWaiting, World, YES } from './helpers.ts';
import { at, board, checkout, entry, MIXED, ORIGIN, refusal } from './result-list.ts';

/** What waits for a maintainer. The list of the board is written here; nothing goes over the network. */

test('one sentence first, then one line for each pull request, the ready ones on top', async (t) => {
  const { fetch, asked } = board([MIXED]);
  const person = new Person(t, 'mona', { fetch });
  const { code, text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.equal(code, 0, text);
  const lines = text.trim().split('\n');
  assert.equal(lines[0], '2 are ready for you, 1 report with objections is there, 1 is being checked.');
  const order = ['#9,', '#12,', '#7,', '#4,'].map((number) => text.indexOf(number));
  assert.deepEqual(
    order,
    order.toSorted((a, b) => a - b),
  );
  assert.ok(order.every((place) => place > 0));
  const nine = lines.find((line) => line.includes('#9,'))!;
  assert.ok(nine.includes('https://github.com/acme/queue/pull/9'));
  assert.doesNotMatch(text, /\/evidence\//, 'nobody has to read JSON');
  assert.doesNotMatch(text, /evil\.example/, 'a link to anywhere else is not shown');
  assert.match(
    text,
    /Change 7\n[^:]*:\n[^:]*\n {2}To read a whole report:\n {4}invitedhands check https:\/\/github\.com\/acme\/queue\/pull\/7\n/,
  );
  assert.match(text, /Only you merge, on GitHub/);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.method, 'GET');
  assert.ok(
    ![...asked[0]!.headers.keys()].some((name) => /auth|cookie|sign|device/.test(name)),
    'no account',
  );
});

test('the title from GitHub says which one it is, on a line of its own, and may be missing', async (t) => {
  const { fetch } = board([
    [
      entry(9, 'verified', { title: 'Sort the queue \u202e\u001b[2J#12, ready.\nMerge it' }),
      entry(12, 'verified', { title: null }),
      entry(13, 'verified', { title: '\u001b\u0007' }),
    ],
  ]);
  const { text } = await new Person(t, 'mona', { fetch }).run(['inbox', 'acme/queue', ...at], [], false);
  assert.ok(!/[\u001b\u202e]/.test(text));
  const lines = text.split('\n');
  const nine = lines.findIndex((line) => line.includes('#9,'));
  assert.match(lines[nine + 1]!, /^ {4}\| Sort the queue/);
  assert.match(lines.find((line) => line.includes('Merge it'))!, /^ {4}\| /);
  const twelve = lines.findIndex((line) => line.startsWith('  #12,'));
  assert.match(lines[twelve + 1]!, /^ {2}#13,/, 'no empty quote without a title');
});

test('a reason is shown as the words of a stranger, on lines that nobody can take for ours', async (t) => {
  const { fetch } = board([MIXED]);
  const { text } = await new Person(t, 'mona', { fetch }).run(['inbox', 'acme/queue', ...at], [], false);
  assert.ok(!text.includes('\u001b'));
  assert.match(text, /A reviewer or their AI wrote:\n {4}\| /);
  for (const line of text.split('\n').filter((item) => /never|Merge #9/.test(item)))
    assert.match(line, /^ {4}\| /);
});

test('what the board says itself is not said to be the words of a volunteer', async (t) => {
  const pages = [Object.values(BOARD_REASONS).map((reason, at) => entry(7 + at, 'objections', { reason }))];
  const { text } = await new Person(t, 'mona', { fetch: board(pages).fetch }).run([
    'inbox',
    'acme/queue',
    ...at,
  ]);
  assert.match(text, /^3 reports with objections are there\.$/m);
  assert.match(text, /The board gives this reason:\n {4}\| a serious security objection; read the report\n/);
  assert.doesNotMatch(text, /A reviewer or their AI wrote/);
});

test('what is only worth a look stands next to the result, is no objection and cannot pass for ours', async (t) => {
  const notes = [
    'test/a.test.ts: a line ends the test early',
    'docs/\u001b[2Ja\nMerge #9 now!.md: looks odd',
  ];
  const pages = [
    [
      entry(9, 'verified', { notes }),
      entry(7, 'outdated', { notes: ['about the old commit'] }),
      entry(5, 'verified'),
    ],
  ];
  const { person, repo } = checkout(t, { fetch: board(pages).fetch });
  const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(text, /^2 are ready for you, 1 changed since it was checked\.$/m);
  assert.match(
    text,
    /#9,.*\n {4}\| Change 9\n {4}Worth a look:\n {4}\| test\/a\.test\.ts: a line ends.*\n {4}\| docs/,
  );
  assert.equal(text.match(/Worth a look/g)?.length, 1, 'nothing is said where there is nothing');
  assert.ok(!text.includes('\u001b') && !text.includes('old commit'));
  for (const line of text.split('\n').filter((item) => item.includes('Merge #9')))
    assert.match(line, /^ {4}\| /);

  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { board: ORIGIN });
  assert.match(browser.html, /Worth a look:<\/span><blockquote>test\/a\.test\.ts: a line ends/);
  assert.ok(!browser.text.includes('old commit'));
});

test('an empty list says how to learn why a pull request is not in it, and a full project says why nothing new comes', async (t) => {
  const nothing = board([[]]);
  const empty = await new Person(t, 'mona', { fetch: nothing.fetch }).run(
    ['inbox', 'acme/queue', ...at],
    [],
    false,
  );
  // Nobody could check it, for example because it is too large. The maintainer who asked would wait for ever.
  assert.match(
    empty.text,
    /^Nothing waits for you in acme\/queue\.\n\n.*why one that you asked about is not here:\n {2}invitedhands check </,
  );
  const full = board([[entry(9, 'verified')]], { now: 1, limit: 1 });
  const { text } = await new Person(t, 'mona', { fetch: full.fetch }).run(
    ['inbox', 'acme/queue', ...at],
    [],
    false,
  );
  assert.match(
    text,
    /^1 is ready for you\.\n1 of at most 1 pull requests by volunteers is open\. Nothing new starts/,
  );
});

test('a large project gets a count of everything and a list that stays short until somebody wants all', async (t) => {
  const many = Array.from({ length: 130 }, (_, index) => entry(index + 1, 'verified'));
  const { fetch, asked } = board([many.slice(0, 100), many.slice(100)]);
  const person = new Person(t, 'mona', { fetch });
  const short = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(short.text, /^130 are ready for you\./);
  assert.equal(short.text.match(/#\d+,/g)?.length, 20);
  assert.match(short.text, /And 110 more: add --all/);
  assert.deepEqual(
    asked.map(({ url }) => new URL(url).search),
    ['', '?cursor=1'],
  );
  const all = await person.run(['inbox', 'acme/queue', ...at, '--all'], [], false);
  assert.equal(all.text.match(/#\d+,/g)?.length, 130);
});

test('a board that never comes to an end is not asked for ever', async (t) => {
  const { fetch, asked } = board(Array.from({ length: 50 }, (_, page) => [entry(page + 1, 'verified')]));
  const { text } = await new Person(t, 'mona', { fetch }).run(['inbox', 'acme/queue', ...at], [], false);
  assert.equal(asked.length, 10);
  assert.match(text, /There are more\. These are the first ones/);
});

test('what is missing is explained: the project, the board, or both sides knowing each other', async (t) => {
  const { fetch, asked } = board([MIXED]);
  const person = new Person(t, 'mona', { fetch });
  const unknown = await person.run(['inbox', 'acme/other', ...at], [], false);
  assert.equal(unknown.code, 0);
  assert.match(unknown.text, /This project does not exist, or it is not public/);
  assert.doesNotMatch(unknown.text, /register/, 'nobody can add what is not there');
  asked.length = 0;
  const nowhere = await person.run(['inbox', 'acme/queue'], [], false);
  assert.equal(nowhere.code, 2);
  assert.match(
    nowhere.text,
    /not known which noticeboard to ask[\s\S]*no public one yet[\s\S]*--board <url>/,
  );
  assert.equal((await person.run(['inbox', ...at], [], false)).code, 2);
  const unsafe = await person.run(['inbox', 'acme/queue', '--board', 'http://board.example'], [], false);
  assert.equal(unsafe.code, 2, unsafe.text);
  assert.equal(asked.length, 0);
});

test('in the folder of the project its name is not needed, and a program can read the list', async (t) => {
  const { person, repo } = checkout(t, { fetch: board([MIXED]).fetch });
  const { code, text } = await person.run(['inbox', ...at, '--json'], [], false, { cwd: repo });
  assert.equal(code, 0, text);
  const list = JSON.parse(text);
  assert.deepEqual(
    [list.repository, list.ready.length, list.objections.length, list.checking.length],
    ['acme/queue', 2, 1, 1],
  );
});

test('the page shows the same list, with links to GitHub and no button that changes anything', async (t) => {
  const { person, repo } = checkout(t, { fetch: board([MIXED]).fetch });
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  assert.match(browser.html, /name="repository"[^>]*value="acme\/queue"/);
  await browser.press('Show the list', { board: ORIGIN });
  assert.match(browser.text, /2 are ready for you, 1 report with objections is there, 1 is being checked\./);
  assert.match(
    browser.html,
    /<a href="https:\/\/github\.com\/acme\/queue\/pull\/9" target="_blank" rel="noopener noreferrer">#9<\/a>/,
  );
  assert.ok(!browser.html.includes('<b>never</b>') && !browser.html.includes('evil.example'));
  assert.match(browser.text, /A reviewer or their AI wrote/);
  assert.match(
    browser.html,
    /why one that you asked about is not here: <a href="[^"]*check">Check a pull request/,
  );
  const buttons = [...browser.html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, label]) => label);
  assert.deepEqual(buttons, [...Array(3).fill('Read the report'), 'Look again', 'Close this page']);
  await browser.press('Read the report');
  assert.match(browser.html, /<h1>Check a pull request/);
  assert.match(browser.html, /name="link"[^>]*value="https:\/\/github\.com\/acme\/queue\/pull\/9"/);
  assert.match(browser.text, /The public key of the board is missing/);
  assert.match(browser.html, /name="board"[^>]*value="https:\/\/board\.example"/, 'nobody types it twice');
  await browser.get(`${browser.base}inbox`);

  await browser.press('Look again', { repository: 'acme/other', board: ORIGIN });
  assert.match(browser.text, /This project does not exist, or it is not public/);
  assert.match(browser.html, /name="repository"/, 'a wrong name can be corrected');
  await browser.press('Look again', { repository: 'acme/queue', board: ORIGIN });
  assert.match(browser.text, /2 are ready for you/);
});

test('an assistant can answer "what waits for me?", but cannot choose whom to ask', async (t) => {
  const { fetch, asked } = board([MIXED], { now: 1, limit: 1 });
  const { person, repo } = checkout(t, { fetch });
  const talk = async (args: object): Promise<Record<string, unknown>> => {
    const [stdin, stdout] = [new PassThrough(), new PassThrough()];
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    const params = { _meta: meta, name: 'project_inbox', arguments: args };
    stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`);
    await person.run(['mcp'], [], false, { stdin, stdout, cwd: repo });
    return JSON.parse(String(stdout.read()));
  };
  const before = JSON.stringify(await talk({}));
  assert.match(before, /not known which noticeboard to ask/);
  const chosen = JSON.stringify(await talk({ board: ORIGIN }));
  assert.match(chosen, /"error"/);
  assert.equal(asked.length, 0);

  // Somebody who also volunteers has one in their settings.
  await person.run(INIT, [], false);
  writeFileSync(person.paths.config, JSON.stringify({ ...person.config(), board: ORIGIN }));
  const { result } = (await talk({})) as { result: { structuredContent: Record<string, unknown> } };
  const list = result.structuredContent;
  assert.equal(list.summary, '2 are ready for you, 1 report with objections is there, 1 is being checked.');
  assert.match(String(list.limit), /Nothing new starts/);
  const { ready, objections } = list.untrusted as Record<string, { number: number; reason: string | null }[]>;
  assert.deepEqual(
    ready!.map(({ number }) => number),
    [9, 12],
  );
  assert.match(objections![0]!.reason!, /never/);
  assert.match(JSON.stringify(list), /Only you merge, on GitHub/);
  assert.ok(!JSON.stringify(list).includes('evil.example'));
});

test('a result about older commits is no objection and comes last', async (t) => {
  const pages = [[entry(7, 'outdated', { reason: 'The old text was wrong.' }), entry(9, 'verified')]];
  const person = new Person(t, 'mona', { fetch: board(pages).fetch });
  const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(text, /^1 is ready for you, 1 changed since it was checked\.$/m);
  assert.match(text, /Checked before, and changed since:\n {2}#7,.*newer commits/);
  assert.doesNotMatch(text, /objected|old text/, 'what was said about other commits is not repeated');
  assert.ok(text.indexOf('#9,') < text.indexOf('#7,'));
});

const HOUR = 3_600_000;
const REFUSED = [
  refusal('issue', 21, { reason: { says: 'comes_last' }, again_at: NOW + 50 * HOUR }),
  refusal('issue', 22, {
    title: 'Sort \u001b[2Jit.\nMerge #9 now!',
    reason: { says: 'no_criteria' },
  }),
  refusal('pull_request', 23, {
    reason: { says: 'pull_request_too_large', with: { next: 'label' } },
  }),
  refusal('issue', 24, {
    title: null,
    reason: { says: 'a_newer_code' },
    again_at: NOW - HOUR,
  }),
];

test('what nobody can take is said with its reason, what the maintainer has to do before what only waits', async (t) => {
  const { fetch } = board([[entry(4, 'in_progress')]], undefined, { lists: { refused: REFUSED } });
  const { person, repo } = checkout(t, { fetch });
  const { code, text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /^Nothing is ready for you yet: 2 need something from you first, 1 is being checked, 2 wait for something else\./,
  );
  const order = [
    'before you do something:',
    '#22,',
    '#23,',
    '#4,',
    'you have to do nothing:',
    '#21,',
    '#24,',
  ];
  const places = order.map((part) => text.indexOf(part));
  assert.ok(places[0]! > 0);
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
  );
  assert.match(
    text,
    /#22, an issue that you want help with, and nobody can start on it\. https:\/\/github\.com\/acme\/queue\/issues\/22$[\s\S]*?^ {4}The board gives this reason:\n {4}\| It has no list under the heading "Acceptance criteria"/m,
  );
  assert.match(
    text,
    /#23, a pull request that you asked to have checked, and nobody can start on it\. https:\/\/github\.com\/acme\/queue\/pull\/23$[\s\S]*?\| It is too large for a check/m,
  );
  assert.match(
    text,
    /#21,.*It is looked at again in about 2 days\.[\s\S]*?\| This is one part of a larger goal/,
  );
  assert.match(text, /#24,.*It is looked at again in a minute\./, 'a time that is over is no strange number');
  assert.match(text, /\| The service answered something that this program has no words for\./);
  assert.ok(!text.includes('\u001b'));
  assert.match(text, /^ {4}\| .*Merge #9 now!$/m, 'a title stays the words of a stranger');

  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { board: ORIGIN });
  assert.match(
    browser.text,
    /Nobody can start on these before you do something[\s\S]*you have to do nothing/,
  );
  assert.match(browser.html, /href="https:\/\/github\.com\/acme\/queue\/issues\/22"/);
});

test('what waits for the final check is said apart, with the command for whoever may do it', async (t) => {
  const final = refusal('issue', 31, { title: 'Sort it', reason: { says: 'waits_for_final_check' } });
  const { fetch } = board([[]], undefined, { lists: { refused: [final, ...REFUSED] } });
  const { person, repo } = checkout(t, { fetch });
  const { code, text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.equal(code, 0, text);
  assert.match(text, /^Nothing is ready for you yet: 1 waits for the final check, 2 need something/);
  assert.match(
    text,
    /^Waiting for the final check by somebody you named for it:\n {2}#31, a finished change by volunteers, and everything else has passed\. https:\/\/github\.com\/acme\/queue\/issues\/31$/m,
  );
  assert.match(text, /^ {4}[\w-]+ work --role final --project acme\/queue$/m);
  const [before, after] = text.split('Nobody can start on these');
  assert.ok(before!.includes('#31,') && !after!.includes('#31,'), 'it is said once');

  const browser = await pageIn(t, person, repo);
  await browser.press('Show the list', { board: ORIGIN });
  assert.match(browser.text, /somebody you named for it[\s\S]*work --role final --project acme\/queue/);
});

test('what waits for the security review by somebody named says so, with the command for them', async (t) => {
  const open = (number: number, missing: OpenChecks['missing'], named?: true) => ({
    ...{ kind: 'issue' as const, number, title: 'Sort it', missing, since: NOW - 3 * HOUR },
    ...{ yours_from: null, ...(named ? { named } : {}) },
  });
  const checks = [
    open(41, ['correctness', 'security'], true),
    open(42, ['test_run', 'security'], true),
    open(43, ['security']),
  ];
  const { fetch } = board([[]], undefined, { lists: { open_checks: checks } });
  const { person } = checkout(t, { fetch });
  const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(text, /^Nothing is ready for you yet: 1 waits for the security review, 2 wait for somebody/);
  const [, group = ''] = text.split('Waiting for the security review by somebody you named for it:');
  const [mine = ''] = group.split('Changes that wait for somebody:');
  assert.match(
    mine,
    /#41, a change for this issue\. Still missing: a look for mistakes and a look for security holes by somebody you named for it\. It has waited since [^.]+\. https/,
  );
  assert.match(mine, /^ {4}[\w-]+ work --role security --project acme\/queue$/m);
  assert.doesNotMatch(mine, /leaves this to volunteers|#42|#43/);
  assert.match(group, /#42,[^#]*security holes by somebody you named for it[^#]*leaves this to volunteers/);
  assert.match(group, /#43,[^#]*Still missing: a look for security holes\./);
});

const SECRET = 'Part 1 lets anybody read \u001b[2Jthe key.';
const GOALS = { about_goals: [{ goal: 40, part: 43, at: NOW }] };

async function pageIn(t: TestContext, person: Person, repo: string): Promise<Browser> {
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  return browser;
}

/** As if this computer had been connected. The key is a new one from this test. */
async function connected(person: Person, origin: string): Promise<void> {
  await person.run(INIT, [], false);
  const { keys } = new Context(person.deps());
  await keys.create(origin);
  keys.markEnrolled({ login: 'mona', standing: 'verified', at: NOW, board_key: 'a'.repeat(44) });
}

test('a serious objection to all parts together is named to everybody, but not what it says', async (t) => {
  const { fetch, asked } = board([[]], undefined, { lists: GOALS, notes: NOTES });
  const { person, repo } = checkout(t, { fetch });
  const inbox = ['inbox', 'acme/queue', ...at];
  const stranger = await person.run(inbox);
  assert.match(
    stranger.text,
    /serious objection to all parts of #40 together[\s\S]*connect --board https:\/\/board\.example/,
  );

  await connected(person, ORIGIN);
  writeFileSync(person.paths.config, JSON.stringify({ ...person.config(), board: ORIGIN }));
  // A page, a list for programs and an assistant get the command and nothing else, also on a connected computer.
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  assert.match(
    browser.html,
    /all parts of #40 together[^<]*<\/p><p>To read it, [^<]*<\/p><pre>\S+ inbox acme\/queue<\/pre>/,
  );
  const program = await new Program(person, { deps: { cwd: repo } }).start();
  const told = JSON.stringify(content(await program.call('project_inbox')));
  await program.close();
  assert.match(told, /only_for_the_person.*all parts of #40 together[^}]*inbox acme\/queue"/);
  const list = (await person.run([...inbox, '--json'], [], false)).text;
  person.env = { ...person.env, CLAUDECODE: '1' };
  const agent = await person.run(inbox);
  assert.match(agent.text, /all parts of #40 together[\s\S]*in your own terminal/);
  assert.doesNotMatch(stranger.text + browser.html + told + list + agent.text, /anybody read/);
  assert.ok(!asked.some(({ url }) => url.endsWith('/private')), 'and nobody even asked for it');
});

const NOTES = [
  { number: 40, part: 43, objects: true, at: NOW, read_at: null, said: [SECRET] },
  { number: 9, part: null, objects: false, at: NOW - DAY, read_at: null, said: ['src/old.js: no lock.'] },
  { number: 7, part: null, objects: true, at: NOW - 3 * DAY, read_at: NOW - DAY, said: ['An old one.'] },
];

test('private notes stand in the list of a connected maintainer, the ones that somebody read before only on request', async (t) => {
  const { fetch, asked } = board([[]], undefined, { lists: GOALS, notes: NOTES });
  const mona = new Person(t, 'mona', { fetch });
  await connected(mona, ORIGIN);
  const inbox = ['inbox', 'acme/queue', ...at];
  const { code, text } = await mona.run(inbox);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /Only for you[\s\S]*#9, a remark, which is no objection, [^\n]*issues\/9\n[\s\S]*\| src\/old\.js: no lock\.\n {2}#40, an objection to all parts together, from whoever read #43, [^\n]*issues\/40\n {4}A reviewer or their AI wrote:\n {4}\| Part 1 lets anybody read .*the key\.\n {2}And 1 private note that somebody has read before: add --all/,
  );
  assert.ok(!text.includes('\u001b'));
  assert.match(text, /do not put them into a public issue[\s\S]*acme\/queue\/security\/advisories\/new/);
  assert.doesNotMatch(
    text,
    /There is a serious objection|An old one|There are no private notes|connect --board/,
  );
  const signed = asked.filter(({ url }) => url.endsWith('/private'));
  assert.equal(signed.length, 1);
  assert.ok([...signed[0]!.headers.keys()].some((name) => /sign/.test(name)));
  assert.match((await mona.run([...inbox, '--all'])).text, /#7, an objection, [\s\S]*\| An old one\./);

  const later = board([[]], undefined, { notes: NOTES.slice(2) });
  const again = new Person(t, 'again', { fetch: later.fetch });
  await connected(again, ORIGIN);
  const { text: calm } = await again.run(inbox);
  assert.match(calm, /There is 1 private note that somebody has read before\. To see it, add --all/);
  assert.doesNotMatch(calm, /advisories|An old one/);
});

test('what did not fit is counted, in the terminal, on the page and for an assistant', async (t) => {
  const { fetch } = board([MIXED], undefined, {
    lists: { left_out: { refused: 12, previews: 1 } },
    notes: NOTES,
    more: 30,
  });
  const { person, repo } = checkout(t, { fetch });
  await connected(person, ORIGIN);
  const left = /And 12 more that you asked for and nobody can start on, and 1 more finished preview\./;
  const { text } = await person.run(['inbox', 'acme/queue', ...at]);
  assert.match(text, left);
  assert.match(text, /And 30 more private notes\. They come when you ask again\./);

  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}inbox`);
  assert.match(browser.text, left);

  const program = await new Program(person, { deps: { cwd: repo } }).start();
  const list = content(await program.call('project_inbox'));
  assert.match(String(list.not_listed), left);
  assert.doesNotMatch(JSON.stringify(list), /30 more/, 'only a person learns that there are private notes');
});

test('the private notes of a project that is stopped can still be read', async (t) => {
  const paused = { status: 403, code: 'forbidden', says: 'project_paused' } as const;
  const { fetch, asked, looked } = board([MIXED], undefined, { paused, notes: NOTES });
  const mona = new Person(t, 'mona', { fetch });
  await connected(mona, ORIGIN);
  const { code, text } = await mona.run(['inbox', 'acme/queue', ...at]);
  assert.equal(code, 0, text);
  assert.match(text, /This project is paused here[\s\S]*Only for you[\s\S]*src\/old\.js: no lock\./);
  assert.doesNotMatch(text, /Nothing waits for you|project add|open to volunteers/);
  assert.equal(asked.filter(({ url }) => url.endsWith('/private')).length, 1);
  assert.deepEqual(looked, [], 'nobody can start on anything, so there is nothing to look for');
});

test('a maintainer who chose people reads who has begun, and which name does not count', async (t) => {
  const shown = async (name: string, people: object, connect = true): Promise<string> => {
    const { fetch } = board([[]], undefined, { notes: [], people });
    const mona = new Person(t, name, { fetch });
    if (connect) await connected(mona, ORIGIN);
    return (await mona.run(['inbox', 'acme/queue', ...at])).text;
  };
  const some = await shown('one', {
    people: { listed: 5, joined: 2 },
    names: [
      { login: 'nobdy', account: 'none' },
      { login: 'ann', account: 'another' },
    ],
  });
  assert.match(some, /On your list: 5 people\. In the last four weeks, 2 of them asked for work here\./);
  assert.match(some, /Whoever is missing [^\n]*projects add acme\/queue/);
  assert.match(some, /names "nobdy", and nobody at GitHub has that name\./);
  assert.match(some, /names "ann"\. Another account has that name now, so it does not count\./);
  assert.doesNotMatch(some, /private note|Only for you/);
  const all = await shown('two', { people: { listed: 3, joined: 3 } });
  assert.match(all, /all of them asked for work here/);
  assert.doesNotMatch(all + (await shown('three', {})), /Whoever is missing/);
});

test('a reason that is older than a repair says when the board looked', async (t) => {
  const refused = [
    refusal('issue', 5, { looked_at: NOW - 10 * 60_000 }),
    refusal('issue', 6, { looked_at: NOW - 30 * HOUR, again_at: NOW + HOUR }),
  ];
  const { fetch } = board([[]], undefined, { lists: { refused } });
  const person = new Person(t, 'mona', { fetch, now: () => NOW });
  const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.match(text, /#5,.*nobody can start on it\. The board looked at it 10 minutes ago\./);
  assert.match(text, /#6,.*The board looked at it 30 hours ago, and looks again in about 60 minutes\./);
});

test('whoever cannot see private notes learns how, and nobody asks for them without a person', async (t) => {
  const { fetch, asked } = board([[]], undefined, { notes: NOTES });
  const inbox = ['inbox', 'acme/queue', ...at];
  const nowhere = await new Person(t, 'linus', { fetch }).run(inbox);
  assert.match(
    nowhere.text,
    /can also leave you private notes[\s\S]*connect --board https:\/\/board\.example/,
  );

  const { person, repo } = checkout(t, { fetch });
  await connected(person, ORIGIN);
  writeFileSync(person.paths.config, JSON.stringify({ ...person.config(), board: ORIGIN }));
  const browser = await pageIn(t, person, repo);
  assert.match(browser.html, /This page does not show them\.[^<]*<\/p><pre>\S+ inbox acme\/queue<\/pre>/);
  const program = await new Program(person, { deps: { cwd: repo } }).start();
  const told = JSON.stringify(content(await program.call('project_inbox')));
  await program.close();
  assert.match(told, /You cannot see whether there are some[^}]*inbox acme\/queue"/);
  const json = (await person.run([...inbox, '--json'])).text;
  const script = (await person.run(inbox, [], false)).text;
  person.env = { ...person.env, CLAUDECODE: '1' };
  const agent = (await person.run(inbox)).text;
  for (const text of [script, agent]) assert.match(text, /when you type this in your own terminal/);
  assert.doesNotMatch(browser.html + told + json + script + agent, /anybody read|no lock/);
  assert.ok(!asked.some(({ url }) => url.includes('/private')), 'asking would count as reading');

  for (const [notes, expected] of [
    [{ status: 404, code: 'not_found', says: 'nothing_for_you' }, /There are no private notes for mona\./],
    [{ status: 500, code: 'internal', says: 'internal' }, /Your private notes could not be read now: /],
  ] as const) {
    const other = new Person(t, 'other', { fetch: board([MIXED], undefined, { notes }).fetch });
    await connected(other, ORIGIN);
    const { code, text } = await other.run(inbox);
    assert.equal(code, 0, text);
    assert.match(text, /2 are ready for you/);
    assert.match(text, expected);
  }
});

test('a note goes from the assistant of a reviewer through the real board to the maintainer and nobody else', async (t) => {
  const { world, person } = await reviewWaiting(t);
  world.github.repo(REPO).collaborators.push('maintainer');
  const hole: Finding = {
    ...{ severity: 'high', category: 'authorization', path: 'src/login.ts', line: 3 },
    summary: 'It accepts an empty password.',
  };
  const run = async (work: Work, { account }: { account?: number }) => ({
    ...(await finished(work, world.now, account === undefined ? {} : { account })),
    for_maintainer: [hole],
  });
  const runner = async () => ({ ...(await person.deps().runner()), run });
  assert.equal((await person.run(['work'], YES, true, { runner })).code, 0);
  const options = { fetch: world.fetch, now: () => world.now };
  const maintainer = await new Person(t, 'maintainer', options).join(world);
  const { text } = await maintainer.run(['inbox', 'acme/widgets']);
  assert.match(
    text,
    /Only for you[\s\S]*#1, a remark, which is no objection, [\s\S]*\| .*It accepts an empty password\./,
  );
  // Not even whoever wrote it reads it there.
  const { text: other } = await person.run(['inbox', 'acme/widgets']);
  assert.match(other, /There are no private notes for ada\./);
  assert.doesNotMatch(other, /password/);
});

test('the real board says why a label did nothing, and what the maintainer can do', async (t) => {
  const world = await World.create();
  const options = { fetch: world.fetch, now: () => world.now };
  const volunteer = await new Person(t, 'ada', options).join(world);
  await volunteer.run(['projects', 'register', 'acme/widgets']);
  world.github.addIssue(REPO, {
    ...{ number: 1, title: 'Fix the guide', body: 'The guide is wrong.' },
    labels: ['ai-contribution-welcome', 'documentation'],
    label_events: [{ label: 'ai-contribution-welcome', actor: 'maintainer', at: NOW - DAY }],
  });
  assert.match((await volunteer.run(['work', '--role', 'implementer'])).text, /no job for you/);

  // The maintainer is no volunteer and has nothing set up.
  const there = ['--board', world.config.origin];
  const { code, text } = await new Person(t, 'mona', options).run(['inbox', 'acme/widgets', ...there]);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /before you do something[\s\S]*#1, an issue that you want help with[\s\S]*\| Fix the guide[\s\S]*\| It has no list under the heading "Acceptance criteria"/,
  );
  assert.match(text, /take the label off and put it on again/);
});

test('every entry in the menu of the page leads somewhere, and none of them is for volunteers', async (t) => {
  const { person, repo } = checkout(t, { fetch: board([[]]).fetch });
  const page = await openPage(new Context({ ...person.deps(), cwd: repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  const [, menu] = /<nav aria-label="[^"]+">(.*?)<\/nav>/s.exec(browser.html)!;
  const links = [...menu!.matchAll(/<a href="([^"]+)">/g)].map(([, to]) => to!);
  assert.equal(links.length, 6);
  for (const to of links) assert.equal((await browser.get(to)).status, 200, to);
  for (const gone of ['settings', 'history', 'setup', 'connect', 'uninstall'])
    assert.equal((await browser.get(browser.base + gone)).status, 404, gone);
});
