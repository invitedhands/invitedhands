import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { text } from 'node:stream/consumers';
import { type TestContext, test } from 'node:test';
import { Context } from '../../src/context.ts';
import type { AgentAdapter } from '../../src/contracts.ts';
import { isOurUser, ownerOf, type System } from '../../src/page/caller.ts';
import { openPage, type Page } from '../../src/page/server.ts';
import { Browser, plain, send, visit } from './browser.ts';
import { INIT, Person, reviewWaiting, World } from './helpers.ts';
import { ANSWER, HELP, queueProject, reader, registry } from './queue-project.ts';

const soon = (page: Page): Promise<unknown> =>
  Promise.race([
    page.closed,
    new Promise((_, reject) => setTimeout(reject, 3000, new Error('the page is still open')).unref()),
  ]);

/** Every page has this button, and it changes something that a test can see. */
const CLOSE = 'Close this page';

test('a new link that cannot be opened leaves the open page as it was', async (t) => {
  const { page, browser } = await visit(t, new Person(t, 'mona'));
  assert.equal(await page.openWith(async () => false), false);
  assert.equal((await browser.get(browser.base)).status, 200);
  assert.equal(await page.openWith(async () => true), true);
  assert.equal((await browser.get(browser.base)).status, 403);
});

test('only the newest old links are remembered', async (t) => {
  const { page, link, browser } = await visit(t, new Person(t, 'mona'));
  assert.match((await browser.get(new URL(link).pathname)).text, /Continue/);
  let older = link;
  for (let count = 0; count < 32; count++) {
    older = page.freshLink();
    await Browser.open(older);
  }
  assert.doesNotMatch((await browser.get(new URL(link).pathname)).text, /replaced/);
  assert.equal(page.over, false);
});

test('another website cannot press a button', async (t) => {
  const { page, browser } = await visit(t, new Person(t, 'mona'));
  const { path, body } = browser.form(CLOSE);
  const attempts: [string, Record<string, string>, string][] = [
    ['another website', { origin: 'https://evil.example' }, body],
    ['another page on this computer', { origin: 'http://127.0.0.1:1' }, body],
    ['a hidden origin', { origin: 'null' }, body],
    ['a browser that says where it came from', { 'sec-fetch-site': 'cross-site' }, body],
    ['another port of the same computer', { 'sec-fetch-site': 'same-site' }, body],
    ['a type that other sites may send', { 'content-type': 'text/plain' }, body],
    ['no cookie', { cookie: '' }, body],
    ['a wrong cookie', { cookie: `page=${'A'.repeat(43)}` }, body],
    ['no hidden value', {}, ''],
    ['a wrong hidden value', {}, `form=${'A'.repeat(43)}`],
    ['a body that is too long', {}, `${body}&more=${'x'.repeat(20_000)}`],
  ];
  for (const [name, headers, content] of attempts) {
    const answer = await browser.post(path, content, headers).catch(() => null);
    assert.ok(answer === null || answer.status === 403, name);
    assert.equal(page.over, false, name);
  }
  const without = await send(browser.origin + path, {
    method: 'POST',
    headers: { cookie: browser.cookie(path), 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  assert.equal(without.status, 403, 'no origin at all');
  const preflight = await send(browser.origin + path, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
  });
  assert.equal(preflight.status, 405);
  const shown = await browser.get(browser.base);
  for (const { headers } of [preflight, shown, without])
    assert.ok(!Object.keys(headers).some((name) => name.startsWith('access-control-')));
  // Reading a page never changes anything, whatever the address says.
  await browser.get(`${path}?${body}`);
  assert.equal(page.over, false);
  assert.equal((await browser.post(path, body)).status, 200);
  assert.equal(page.over, true, 'the same button works on the page itself');
});

test('a website whose name was pointed at this computer gets nothing', async (t) => {
  const page = await openPage(new Context(new Person(t, 'mona').deps()));
  t.after(() => page.close());
  const link = page.freshLink();
  const { port } = new URL(link);
  const hosts = [`evil.example:${port}`, `localhost:${port}`, '127.0.0.1', '127.0.0.1:1', `[::1]:${port}`];
  for (const host of hosts) {
    const answer = await send(link, { headers: { host } });
    assert.equal(answer.status, 421, host);
    assert.equal(answer.headers['set-cookie'], undefined);
  }
  const browser = await Browser.open(link);
  const { path, body } = browser.form(CLOSE);
  const host = `evil.example:${port}`;
  assert.equal((await browser.post(path, body, { host, origin: `http://${host}` })).status, 421);
  assert.equal(page.over, false);
});

test('the link works once, and somebody else with the same link closes the page', async (t) => {
  const { page, link, browser } = await visit(t, new Person(t, 'mona'));
  const first = await browser.get(new URL(link).pathname);
  assert.equal(first.status, 200, 'a reload in the same browser leads on');
  assert.equal(first.headers['set-cookie'], undefined);
  for (const guess of ['', 'x', 'A'.repeat(43), browser.base.slice(1)])
    assert.equal((await send(`${browser.origin}/${guess}`)).status, 403);
  assert.equal(page.over, false, 'a wrong guess is no reason to close');
  const second = await send(link);
  assert.equal(second.status, 403);
  assert.match(plain(second.text), /already used.*nothing is running/);
  await soon(page);
});

test('a new link ends the session of the browser before it', async (t) => {
  const { page, link, browser } = await visit(t, new Person(t, 'mona'));
  const next = await Browser.open(page.freshLink());
  assert.notEqual(next.base, browser.base);
  assert.equal((await browser.get(browser.base)).status, 403);
  assert.equal((await next.get(next.base)).status, 200);
  const old = await send(link);
  assert.equal(old.status, 403);
  assert.match(plain(old.text), /newer link/);
  assert.equal(page.over, false, 'an old link does not close the new page');
  assert.equal((await next.get(next.base)).status, 200);
});

test('a new link ends the old session at once, before anybody opens it', async (t) => {
  const { page, browser } = await visit(t, new Person(t, 'mona'));
  const { path, body } = browser.form(CLOSE);
  page.freshLink();
  assert.equal((await browser.get(browser.base)).status, 403);
  assert.equal((await browser.post(path, body)).status, 403);
  assert.equal(page.over, false);
});

test('the cookie is out of reach for scripts and other sites, and no script runs at all', async (t) => {
  const page = await openPage(new Context(new Person(t, 'mona').deps()));
  t.after(() => page.close());
  const answer = await send(page.freshLink());
  const cookies = answer.headers['set-cookie']!;
  assert.equal(cookies.length, 2);
  for (const cookie of cookies)
    assert.match(cookie, /^page=[\w-]{43}; Path=\/[\w-]{32,43}\/?; HttpOnly; SameSite=Strict$/);
  const policy = String(answer.headers['content-security-policy']);
  assert.match(policy, /default-src 'none'.*form-action 'self'.*frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /script|unsafe/);
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.equal(answer.headers['x-frame-options'], 'DENY');
  assert.ok(!answer.text.includes(cookies[0]!.slice(5, 48)), 'the cookie is not in the page');
});

test('another user of this computer is refused, even with the link', async (t) => {
  let ours = false;
  const page = await openPage(new Context(new Person(t, 'mona').deps()), undefined, () => ours);
  t.after(() => page.close());
  const link = page.freshLink();
  const other = await send(link);
  assert.equal(other.status, 403);
  assert.equal(other.headers['set-cookie'], undefined);
  assert.match(plain(other.text), /another user of this computer[\s\S]*WSL[\s\S]*Type "invitedhands help"/);
  ours = true;
  const browser = await Browser.open(link);
  ours = false;
  const { path, body } = browser.form(CLOSE);
  assert.equal((await browser.post(path, body)).status, 403);
  assert.equal(page.over, false);
});

test('the system table names the user of a connection, and doubt means somebody else', () => {
  const row = (local: string, remote: string, state: string, uid: number) =>
    `   1: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 123 1`;
  const [from, to] = [0xe0da, 0xed83];
  const mapped = '0000000000000000FFFF00000100007F';
  assert.equal(ownerOf(row('0100007F:E0DA', '0100007F:ED83', '01', 1001), from, to), 1001);
  assert.equal(ownerOf(row(`${mapped}:E0DA`, `${mapped}:ED83`, '01', 7), from, to), 7);
  for (const other of [
    row('0100007F:ED83', '0100007F:E0DA', '01', 1001),
    row('0100007F:E0DA', '0100007F:ED83', '04', 1001),
    row('0A00000A:E0DA', '0100007F:ED83', '01', 1001),
    row('0100007F:E0DA', '0A00000A:ED83', '01', 1001),
    row('0200007F:E0DA', '0100007F:ED83', '01', 1001),
    row('0100007F:E0DA', '0200007F:ED83', '01', 1001),
    row('0100007F:E0DA', '0100007F:ED83', '01', Number.NaN),
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid',
    '',
  ])
    assert.equal(ownerOf(other, from, to), null, other);
});

test('a table that is missing, empty or about somebody else refuses, and only Linux has one', () => {
  const socket = { remoteAddress: '127.0.0.1', remotePort: 0xe0da, localPort: 0xed83 } as Socket;
  const row = (uid: number) =>
    `   1: 0100007F:E0DA 0100007F:ED83 01 00000000:00000000 00:00000000 00000000  ${uid}        0 123 1`;
  const decide = (tcp: string | null, tcp6: string | null, over: Partial<System> = {}) =>
    isOurUser(socket, {
      ...{ platform: 'linux', uid: 1001 },
      read: (table) => {
        const text = table.endsWith('6') ? tcp6 : tcp;
        if (text === null) throw new Error('ENOENT');
        return text;
      },
      ...over,
    });
  assert.equal(decide(row(1001), null), true, 'a computer without IPv6');
  assert.equal(decide('', row(1001)), true, 'a browser that uses an IPv6 socket');
  assert.equal(decide(row(1002), row(1001)), false);
  assert.equal(decide(row(0), ''), false, 'also the administrator');
  assert.equal(decide('', ''), false);
  assert.equal(decide(null, null), false);
  assert.equal(decide(row(1001), null, { uid: undefined }), false);
  for (const platform of ['darwin', 'win32'] as const)
    assert.equal(decide(null, null, { platform, uid: undefined }), true, platform);
});

test('with the real table of this computer, our own connection counts and one of another user does not', {
  skip: process.platform !== 'linux' && 'only Linux has this table',
}, async (t) => {
  const person = new Person(t, 'ada');
  const real: System = {
    platform: 'linux',
    uid: process.getuid!(),
    read: (table) => readFileSync(table, 'utf8'),
  };
  // The page as somebody else would have started it: the same real connection, but the program has another user.
  const theirs = await openPage(new Context(person.deps()), undefined, (socket) =>
    isOurUser(socket, { ...real, uid: real.uid! + 1 }),
  );
  t.after(() => theirs.close());
  const link = theirs.freshLink();
  assert.equal((await send(link)).status, 403);
  const again = await send(link);
  assert.equal(again.status, 403);
  assert.match(plain(again.text), /another user of this computer/, 'refused before the link was looked at');
  assert.equal(theirs.over, false, 'and a stranger cannot close the page with it');

  const { browser } = await visit(t, person);
  assert.equal((await browser.get(browser.base)).status, 200);
});

test('a call from another address of this computer cannot borrow the port of our own open connection', {
  skip: process.platform !== 'linux' && 'other systems do not have 127.0.0.2 by themselves',
}, async (t) => {
  const page = await openPage(new Context(new Person(t, 'ada').deps()));
  t.after(() => page.close());
  const link = new URL(page.freshLink());
  const port = Number(link.port);
  const call = async (localAddress: string, localPort = 0): Promise<Socket> => {
    const socket = connect({ host: '127.0.0.1', port, localAddress, localPort });
    t.after(() => socket.destroy());
    await once(socket, 'connect');
    return socket;
  };
  const ours = await call('127.0.0.1');
  const stranger = await call('127.0.0.2', ours.localPort!);
  const ask = async (socket: Socket): Promise<string> => {
    socket.write(`GET ${link.pathname} HTTP/1.1\r\nHost: ${link.host}\r\n\r\n`);
    return (await text(socket)).split('\r\n')[0]!;
  };
  assert.match(await ask(stranger), / 403 /);
  assert.equal(page.over, false);
  assert.match(await ask(ours), / 200 /, 'and the link still works for the person');
  const elsewhere = { remoteAddress: '127.0.0.2', remotePort: 1, localPort: port } as Socket;
  for (const platform of ['darwin', 'win32'] as const)
    assert.equal(isOurUser(elsewhere, { platform, uid: undefined, read: () => '' }), false, platform);
});

test('the page closes when nobody uses it', async (t) => {
  const { page, browser } = await visit(t, new Person(t, 'mona'), 400);
  await soon(page);
  await assert.rejects(browser.get(browser.base));
});

/** A maintainer whose AI reads the project for a long time, up to the question before it starts. */
async function reading(t: TestContext, idleMs?: number) {
  const started = Promise.withResolvers<void>();
  let cancelled = 0;
  const { adapter, jobs } = reader(ANSWER);
  const start: AgentAdapter['start'] = (job) => {
    const { result } = adapter.start(job);
    const ended = Promise.withResolvers<Awaited<typeof result>>();
    started.resolve();
    const cancel = async (): Promise<void> => {
      cancelled++;
      ended.resolve({ ...(await result), outcome: 'cancelled', structured: null });
    };
    return { result: ended.promise, cancel };
  };
  const { fetch } = registry();
  const queue = queueProject(t, { fetch, runner: { adapters: async () => [{ ...adapter, start }] } });
  const all = await visit(t, queue.person, idleMs);
  await all.browser.press('Continue', { folder: queue.repo });
  await all.browser.press(/^Continue\. My AI/, HELP);
  assert.match(all.browser.text, /Your answer is needed/);
  return { ...all, queue, jobs, started: started.promise, cancelled: () => cancelled };
}

test('an answer counts only for the question that is open, and only when a button has it', async (t) => {
  const { browser, jobs } = await reading(t);
  const yes = browser.form(/^Yes, start/);
  const invented = new URLSearchParams(yes.body);
  invented.set('answer', 'definitely');
  await browser.post(yes.path, invented.toString());
  do await browser.get(browser.base);
  while (/Working/.test(browser.text));
  assert.doesNotMatch(browser.text, /Your answer is needed/, 'it counts as no');
  await browser.post(yes.path, yes.body);
  await browser.get(browser.base);
  assert.match(browser.text, /not open any more\. Nothing was done/);
  assert.equal(jobs.length, 0, 'no AI was started');
});

for (const [name, end] of [
  ['the button "Stop"', async ({ browser }) => void (await browser.press('Stop'))],
  ['somebody else with the same link', async ({ link }) => void (await send(link))],
  ['closing the page', async ({ page }) => page.close()],
] as [string, (all: Awaited<ReturnType<typeof reading>>) => Promise<void>][])
  test(`${name} ends running work`, async (t) => {
    const all = await reading(t);
    const { path, body } = all.browser.form(/^Yes, start/);
    await all.browser.post(path, body);
    await all.started;
    const working = await all.browser.get(all.browser.base);
    assert.match(working.text, /http-equiv="refresh"/);
    await end(all);
    assert.equal(all.cancelled(), 1);
    assert.ok(!existsSync(all.queue.file));
  });

test('a pull request can be checked, but never against a checker that it names itself', async (t) => {
  const world = await World.create();
  const asked: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    asked.push(String(input));
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const person = new Person(t, 'maintainer', { fetch: fetcher, now: () => world.now });
  const { browser } = await visit(t, person);
  const show = () => browser.get(`${browser.base}check`);
  await show();
  assert.match(browser.text, /never from the pull request/);
  const link = 'https://github.com/acme/widgets/pull/7';
  const form = browser.form('Check', { link, board: world.config.origin });
  await browser.post(form.path, form.body);
  await show();
  assert.match(browser.text, /public key of the board is missing/);
  assert.equal(asked.length, 0);
  const wrong = browser.form('Check', { link: 'https://evil.example/pull/7' });
  await browser.post(wrong.path, wrong.body);
  await show();
  assert.match(browser.text, /not a link to a pull request/);
  const key = world.config.key.publicKey;
  const right = browser.form('Check', { link, board: world.config.origin, key });
  await browser.post(right.path, right.body);
  await show();
  assert.ok(asked.length > 0 && asked.every((url) => url.startsWith('https://api.github.com/')));
  assert.match(browser.html, /class="notice"/);
});

test('`open` shows the address only to a person at a terminal of their own', async (t) => {
  const person = new Person(t, 'ada');
  const LINK = /http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}/;
  const opened: string[] = [];
  const openAndInterrupt = async (link: string, works: boolean) => {
    opened.push(link);
    setTimeout(() => {
      for (const stop of person.interrupts) stop();
    }, 20);
    return works;
  };
  const works = { openBrowser: (link: string) => openAndInterrupt(link, true) };
  const fails = { openBrowser: (link: string) => openAndInterrupt(link, false) };
  const seen = await person.run(['open'], [], true, works);
  assert.equal(seen.code, 0);
  assert.match(seen.text, LINK);
  assert.match(seen.text, /The page is closed/);
  assert.match((await person.run(['open'], [], true, fails)).text, LINK);

  assert.doesNotMatch((await person.run(['open'], [], false, works)).text, LINK, 'no terminal');
  for (const mark of ['CLAUDECODE', 'AI_AGENT', 'CODEX_CI', 'GEMINI_CLI', 'CURSOR_AGENT']) {
    const env = { ...person.env, [mark]: '1' };
    const inside = await person.run(['open'], [], true, { ...works, env });
    assert.equal(inside.code, 0);
    assert.doesNotMatch(inside.text, LINK, mark);
    const failed = await person.run(['open'], [], true, { ...fails, env });
    assert.equal(failed.code, 1);
    assert.doesNotMatch(failed.text, LINK, mark);
  }
  const wsl = { ...person.env, WSL_DISTRO_NAME: 'Ubuntu' };
  const windows = await person.run(['open'], [], true, { ...works, env: wsl });
  assert.match(
    windows.text,
    /WSL[^\n]*probably refused[^\n]*Type "invitedhands help"[\s\S]*http:/,
    'before the browser',
  );
  assert.doesNotMatch(seen.text, /WSL/);
  const count = opened.length;
  const ci = await person.run(['open'], [], true, { ...works, env: { ...person.env, CI: 'true' } });
  assert.notEqual(ci.code, 0);
  assert.equal(opened.length, count);
});

test('an agent program can stop things in its own terminal, but gives no permission', async (t) => {
  const person = new Person(t, 'ada');
  const env = { ...person.env, CLAUDECODE: '1' };
  const inside = (args: string[]) => person.run(args, [], false, { env });
  const blocked = await inside(INIT);
  assert.equal(blocked.code, 4);
  assert.match(
    blocked.text,
    /belongs to your assistant[\s\S]*ask your assistant for it\. If it can show you a question/,
  );
  assert.ok(!existsSync(person.paths.config));
  assert.equal((await person.run(INIT, [], false)).code, 0, 'a script of the person may');
  for (const args of [['stop'], ['reminders', 'off']]) assert.equal((await inside(args)).code, 0);
  for (const args of [['resume'], ['reminders', 'on'], ['connect', '--login', 'ada']])
    assert.equal((await inside(args)).code, 4, args.join(' '));
  assert.equal(person.config().paused, true);
});

test('a terminal that belongs to an assistant is not a person', async (t) => {
  const { world, person } = await reviewWaiting(t);
  for (const mark of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'AI_AGENT', 'CODEX_CI', 'CURSOR_AGENT']) {
    const env = { ...person.env, [mark]: '1' };
    const { code, text } = await person.run(['work'], [], true, { env });
    assert.notEqual(code, 0, mark);
    assert.match(text, /no option that answers for you[\s\S]*ask your assistant for it/);
  }
  assert.equal(person.runs.length, 0);
  assert.equal(world.sent('POST', '/v1/claims'), 0);
  assert.equal(INIT.includes('--yes'), true, 'only setup has a switch for scripts');
});
