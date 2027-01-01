import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { request as send } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { Context, type Deps } from '../../../packages/companion/src/context.ts';
import { McpServer } from '../../../packages/companion/src/mcp/server.ts';
import { isOurUser, type System } from '../../../packages/companion/src/page/caller.ts';
import { openPage } from '../../../packages/companion/src/page/server.ts';
import { createSimulatedSandbox } from '../../../packages/companion/src/sandbox/index.ts';
import { Terminal } from '../../../packages/companion/src/terminal.ts';
import {
  environment,
  fakeAdapter,
  Person,
  tempDir,
  World,
} from '../../../packages/companion/test/cli/helpers.ts';

/**
 * Whoever controls the local page, or the answers that an assistant passes on, speaks for the person. These attacks
 * come from another website, another program on this computer and the model. The server and the commands are real.
 */

interface Answer {
  status: number;
  text: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Plain HTTP, because `fetch` does not let a caller lie about Host, Origin and Cookie. */
function call(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  from: { localAddress?: string; localPort?: number } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      { method: options.method ?? 'GET', headers: options.headers ?? {}, ...from },
      (reply) => {
        let text = '';
        reply.setEncoding('utf8').on('data', (part) => {
          text += part;
        });
        reply.on('end', () => resolve({ status: reply.statusCode ?? 0, text, headers: reply.headers }));
      },
    );
    outgoing.on('error', reject);
    outgoing.end(options.body);
  });
}

function contextFor(home: string, over: Partial<Deps> = {}): Context {
  const prompter = {
    interactive: false,
    line: async () => assert.fail('nobody is here'),
    close: () => undefined,
  };
  const cwd = join(home, 'work');
  mkdirSync(cwd, { recursive: true });
  const deps: Deps = {
    env: environment(home),
    platform: process.platform,
    cwd,
    home,
    terminal: new Terminal(new PassThrough(), new PassThrough(), prompter),
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    now: Date.now,
    fetch: async () => assert.fail('the network must not be used here'),
    runner: async () => ({
      adapters: async () => [fakeAdapter()],
      sandbox: async () => createSimulatedSandbox(),
      profiles: async () => ['docs-only'],
      close: async () => undefined,
      run: async () => assert.fail('nothing may start'),
    }),
    prepareBranch: async () => assert.fail('no branch is prepared here'),
    gitIdentity: async () => null,
    openBrowser: async () => true,
    onInterrupt: () => () => undefined,
    ...over,
  };
  return new Context(deps);
}

interface Browser {
  origin: string;
  base: string;
  cookie: string;
  form: string;
  headers: Record<string, string>;
}

/** The person's own browser, after it opened the link. */
async function enter(link: string): Promise<Browser> {
  const origin = new URL(link).origin;
  const first = await call(link);
  assert.equal(first.status, 200);
  const cookie = String(first.headers['set-cookie']).split(';')[0]!;
  const base = /url=([^"]+)"/.exec(first.text)![1]!;
  const page = await call(`${origin}${base}`, { headers: { cookie } });
  assert.equal(page.status, 200, page.text);
  const form = /name="form" value="([^"]+)"/.exec(page.text)![1]!;
  const headers = { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' };
  return { origin, base, cookie, form, headers };
}

async function register(person: Person, repository: string): Promise<void> {
  const { code, text } = await person.run(['projects', 'register', repository], [], false);
  assert.equal(code, 0, text);
}

const body = (form: string, fields: Record<string, string> = {}): string =>
  new URLSearchParams({ form, ...fields }).toString();

test('another website or program cannot press a button on the local page', async (t) => {
  const page = await openPage(contextFor(tempDir(t)));
  t.after(() => page.close());
  const me = await enter(page.freshLink());
  // Every page has this button. What it does can be seen from outside.
  const target = `${me.origin}${me.base}close`;
  const { cookie: _, ...withoutCookie } = me.headers;
  const { origin: __, ...withoutOrigin } = me.headers;
  const good = body(me.form);
  const attacks: Record<string, [Record<string, string>, string]> = {
    'another website': [{ ...me.headers, origin: 'https://evil.example' }, good],
    'another program on this computer': [{ ...me.headers, origin: 'http://127.0.0.1:3000' }, good],
    'a page without an origin': [{ ...me.headers, origin: 'null' }, good],
    'no origin at all': [withoutOrigin, good],
    'marked as coming from the same site only': [{ ...me.headers, 'sec-fetch-site': 'same-site' }, good],
    'no cookie': [withoutCookie, good],
    'a wrong cookie': [{ ...me.headers, cookie: `page=${'A'.repeat(43)}` }, good],
    'a wrong hidden value': [me.headers, body('A'.repeat(43))],
    'no hidden value': [me.headers, 'question=help'],
    'a form type that needs no permission': [{ ...me.headers, 'content-type': 'text/plain' }, good],
    'a rebound host name': [{ ...me.headers, host: 'evil.example' }, good],
    'localhost instead of the address': [
      { ...me.headers, host: new URL(me.origin).host.replace('127.0.0.1', 'localhost') },
      good,
    ],
  };
  for (const [name, [headers, text]] of Object.entries(attacks)) {
    const answer = await call(target, { method: 'POST', headers, body: text });
    assert.ok([403, 421].includes(answer.status), `${name}: ${answer.status}`);
    assert.ok(!answer.text.includes(me.form) && !answer.text.includes(me.base), name);
    assert.equal(page.over, false, name);
  }
  // The same request with GET changes nothing either.
  await call(`${target}?${good}`, { headers: { cookie: me.cookie } });
  assert.equal(page.over, false);
  // Control: the person's own button works.
  assert.equal((await call(target, { method: 'POST', headers: me.headers, body: good })).status, 200);
  assert.equal(page.over, true);
});

test('the link works once, and using it a second time closes the page', async (t) => {
  const page = await openPage(contextFor(tempDir(t)));
  t.after(() => page.close());
  const link = page.freshLink();
  const me = await enter(link);
  assert.equal((await call(link)).status, 403);
  await page.closed;
  await assert.rejects(call(`${me.origin}${me.base}`, { headers: { cookie: me.cookie } }));
});

test('a page without the cookie shows nothing about the person', async (t) => {
  const page = await openPage(contextFor(tempDir(t)));
  t.after(() => page.close());
  const me = await enter(page.freshLink());
  for (const path of ['/', me.base, `${me.base}my-project`, `${me.base}inbox`, `${me.base}cra`]) {
    const answer = await call(`${me.origin}${path}`);
    assert.equal(answer.status, 403, path);
    assert.doesNotMatch(answer.text, /name="form"/, path);
  }
  for (const method of ['PUT', 'DELETE', 'OPTIONS', 'TRACE'])
    assert.equal((await call(`${me.origin}${me.base}`, { method, headers: me.headers })).status, 405, method);
});

test('what is typed or pasted cannot become markup on the page', async (t) => {
  // What strangers wrote is in `packages/companion/test/cli/links.test.ts`, and `leadsOnlyToOurs` looks at every page.
  const nasty = `"><script>alert(1)</script><form action=x><button>`;
  const page = await openPage(contextFor(tempDir(t)));
  t.after(() => page.close());
  const me = await enter(page.freshLink());
  const fields = body(me.form, { link: nasty, board: nasty, key: nasty });
  const target = `${me.origin}${me.base}check`;
  assert.equal((await call(target, { method: 'POST', headers: me.headers, body: fields })).status, 303);
  const shown = await call(target, { headers: { cookie: me.cookie } });
  assert.match(shown.text, /&lt;script&gt;/, 'control: the text is shown');
  assert.doesNotMatch(shown.text, /<script|<form action=x/i);
  assert.match(String(shown.headers['content-security-policy']), /default-src 'none'/);
  assert.doesNotMatch(String(shown.headers['content-security-policy']), /script-src|unsafe/);
});

/** The kernel's own table, and the user that this program would have. */
const systemOf = (uid: number): System => ({
  platform: 'linux',
  uid,
  read: (table) => readFileSync(table, 'utf8'),
});
const onLinux = { skip: process.platform !== 'linux' && 'only Linux says who opened a connection' };

test(
  'another user who knows the address is refused, and the link still works for its owner',
  onLinux,
  async (t) => {
    // Every user can list the arguments of all programs here, so the address is no secret (SEC-57). The connection is
    // real. The program believes to be another user at first, which is the same as a visitor who is one.
    const me = process.getuid!();
    let mine = me + 1;
    const page = await openPage(contextFor(tempDir(t)), undefined, (socket) =>
      isOurUser(socket, systemOf(mine)),
    );
    t.after(() => page.close());
    const link = page.freshLink();
    for (const attempt of ['first', 'second']) {
      const answer = await call(link);
      assert.equal(answer.status, 403, attempt);
      assert.equal(answer.headers['set-cookie'], undefined, attempt);
    }
    assert.equal(page.over, false, 'nobody else can close the page with it');
    mine = me;
    const owner = await enter(link);
    mine = me + 1;
    const { cookie } = owner;
    assert.equal((await call(`${owner.origin}${owner.base}`, { headers: { cookie } })).status, 403);
    const press = { method: 'POST', headers: owner.headers, body: body(owner.form) };
    assert.equal(
      (await call(`${owner.origin}${owner.base}close`, press)).status,
      403,
      'also with the cookie',
    );
  },
);

test(
  'a connection from another address of this computer cannot borrow the port of the owner',
  onLinux,
  async (t) => {
    const page = await openPage(contextFor(tempDir(t)));
    t.after(() => page.close());
    const link = page.freshLink();
    const port = Number(new URL(link).port);
    // An open connection of the owner, as every browser holds some. Its port stands in the table for everybody.
    const own = connect({ port, host: '127.0.0.1' });
    t.after(() => own.destroy());
    await once(own, 'connect');
    const borrowed = { localAddress: '127.0.0.2', localPort: own.localPort! };
    assert.equal((await call(link, {}, { localAddress: '127.0.0.2' })).status, 403, 'control');
    assert.equal((await call(link, {}, borrowed)).status, 403);
  },
);

// ---------------------------------------------------------------- answers through an assistant

const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

test('a model cannot answer for the person through the arguments, and never learns the address of the page', async (t) => {
  const world = await World.create();
  const person = await new Person(t, 'ada', { fetch: world.fetch }).join(world);
  await register(person, 'acme/widgets');
  const opened: string[] = [];
  const ctx = contextFor(person.home, {
    fetch: world.fetch,
    now: () => world.now,
    openBrowser: async (url) => opened.push(url) > 0,
  });
  const lines: string[] = [];
  const server = new McpServer(ctx, (line) => lines.push(line));
  t.after(() => server.close());
  let id = 0;
  const ask = async (name: string, args: object, more: object = {}) => {
    await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: ++id,
        method: 'tools/call',
        params: { name, arguments: args, _meta: META, ...more },
      }),
    );
    return JSON.parse(lines.findLast((line) => JSON.parse(line).id === id)!) as {
      result?: Record<string, unknown> & { isError?: boolean };
      error?: unknown;
    };
  };
  const question = { repository: 'acme/widgets' };
  const yes = { answer: { action: 'accept', content: { answer: 'weekly' } } };
  const before = JSON.stringify(ctx.configs.load());
  for (const smuggled of [{ answer: 'weekly' }, { inputResponses: yes }, { confirm: true }]) {
    const { result } = await ask('offer_contribution', { ...question, ...smuggled });
    assert.equal(result?.isError, true, JSON.stringify(smuggled));
  }
  // A guessed or missing handle answers nothing.
  assert.ok((await ask('offer_contribution', question, { inputResponses: yes })).error);
  assert.ok((await ask('offer_contribution', question, { inputResponses: yes, requestState: 'x' })).error);

  const asked = await ask('offer_contribution', question);
  assert.equal(asked.result?.resultType, 'input_required', JSON.stringify(asked));
  const { requestState } = asked.result!;
  // The handle belongs to one exact call, and works once.
  assert.ok((await ask('next_session', {}, { inputResponses: yes, requestState })).error);
  assert.ok((await ask('offer_contribution', question, { inputResponses: yes, requestState })).error);
  assert.equal(JSON.stringify(ctx.configs.load()), before);

  // The one page that is left, for people with a project of their own.
  const folder = join(ctx.deps.cwd, 'project');
  mkdirSync(join(folder, '.git'), { recursive: true });
  await ask('open_project_setup', { folder });
  assert.equal(opened.length, 1, 'control: the page was opened');
  const { host, pathname } = new URL(opened[0]!);
  assert.ok(!lines.some((line) => line.includes(host) || line.includes(pathname.slice(1))));
});
