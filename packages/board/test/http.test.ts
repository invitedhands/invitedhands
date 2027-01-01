import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { ERROR_CODES, ErrorSchema, generateKey, signRequest } from '@invitedhands/protocol';
import { inPlace, PlaceRefused, publicRecord, settingsFrom } from '../src/config.ts';
import { createHandler, ROUTES } from '../src/http.ts';
import { parsePullLimit, parseRecipes, requireOrigin, startBoard } from '../src/index.ts';
import { WindowLimiter } from '../src/limiter.ts';
import { MINUTE, RECIPE, REPO, SPONSOR, World } from './world.ts';

test('a signed request works once, on one address, for two minutes', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const request = await w.sign(alice.key, 'POST', '/v1/repositories', REPO);
  assert.equal((await w.deliver(request.clone())).status, 200);
  const replay = await w.deliver(request.clone());
  assert.equal(replay.status, 401);
  assert.match((replay.body.error as { message: string }).message, /^This request arrived twice/);

  const claim = await w.sign(alice.key, 'POST', '/v1/claims', { roles: ['implementer'] });
  assert.ok((await w.deliver(claim.clone())).body.work);
  assert.equal((await w.deliver(claim)).status, 401);

  const late = await w.sign(alice.key, 'GET', '/v1/devices/me');
  w.now += 121_000;
  assert.equal((await w.deliver(late)).status, 401);
});

test('changing any part of a signed request makes it worthless', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  const url = new URL('/v1/claims', w.config.origin);
  const body = JSON.stringify({ roles: ['implementer'] });
  const headers = {
    ...(await signRequest(alice!.key, 'POST', url, body, w.now)),
    'content-type': 'application/json',
  };
  const foreign = await signRequest(bob!.key, 'POST', url, body, w.now);
  const variants: [string, RequestInit][] = [
    ['/v1/claims', { headers, body: JSON.stringify({ roles: ['security'] }) }],
    ['/v1/repositories', { headers, body }],
    ['/v1/claims?x=1', { headers, body }],
    ['/v1/claims', { headers: { ...headers, signature: foreign.signature! }, body }],
    ['/v1/claims', { headers: { 'content-type': 'application/json' }, body }],
  ];
  for (const [path, init] of variants) {
    const answer = await w.deliver(new Request(new URL(path, url), { method: 'POST', ...init }));
    assert.equal(answer.status, 401, path);
  }
  // Signed for another board with the same routes.
  const elsewhere = new URL('/v1/claims', 'https://other.test');
  const forwarded = {
    ...(await signRequest(alice!.key, 'POST', elsewhere, body, w.now)),
    'content-type': 'application/json',
  };
  assert.equal(
    (await w.deliver(new Request(elsewhere, { method: 'POST', headers: forwarded, body }))).status,
    401,
  );
});

test('malformed and oversized bodies are refused early with a plain reason', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const send = (body: string, type = 'application/json') =>
    w.send(alice.key, 'POST', '/v1/claims', body, { 'content-type': type });
  for (const body of [
    '',
    '{',
    'null',
    '[]',
    '"x"',
    '{"roles":[]}',
    '{"roles":["admin"]}',
    '{"roles":["security"],"x":1}',
  ])
    assert.equal((await send(body)).status, 400, body);
  assert.equal((await send('{"roles":["security"],"__proto__":{"a":1}}')).status, 400);
  assert.equal((await send('{"roles":["security"]}', 'text/plain')).status, 400);
  assert.equal((await send('['.repeat(16_000))).status, 400);
  assert.equal((await send(`{"roles":["security"],"x":"${'x'.repeat(17_000)}"}`)).status, 413);
  const bad = new Uint8Array([0x7b, 0xff, 0x7d]);
  const invalid = await w.handle(
    new Request(`${w.config.origin}/v1/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: bad,
    }),
  );
  assert.equal(invalid.status, 400);

  // The limit holds while reading, whatever the client announced.
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent++;
      controller.enqueue(new Uint8Array(64 * 1024));
    },
  });
  const flood = await w.handle(
    new Request(`${w.config.origin}/v1/leases/x/candidate`, {
      method: 'POST',
      body: endless,
      duplex: 'half',
    } as RequestInit),
  );
  assert.equal(flood.status, 413);
  assert.ok(sent < 12, `stopped after ${sent} chunks`);
});

test('a body that arrives in pieces is read as one, wherever it was cut', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  const confirmed = ['I have read it, says Zoë.', 'x'.repeat(400)];
  const whole = await w.sign(author.key, 'POST', `/v1/tasks/${task}/release`, { ...SPONSOR, confirmed });
  const bytes = new Uint8Array(await whole.arrayBuffer());
  // The third byte after the name began is the middle of a letter.
  const at = new TextDecoder('latin1').decode(bytes).indexOf('Zo') + 3;
  const pieces = [bytes.slice(0, 1), bytes.slice(1, at), new Uint8Array(), bytes.slice(at)];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = pieces.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });
  const { method, headers, url } = whole;
  const answer = await w.handle(new Request(url, { method, headers, body, duplex: 'half' } as RequestInit));
  assert.equal(answer.status, 200, JSON.stringify(await answer.json()));
});

test('only the documented routes exist, and every answer carries the security headers', async () => {
  const w = await World.create();
  const paths = [
    '/',
    '/v1',
    '/v1/',
    '/v1/info/',
    '/V1/info',
    '/v1/admin/x',
    '/v1/tasks/',
    '/v1/tasks/a/b',
    '/v1/tasks/..%2finfo',
  ];
  for (const path of paths) assert.equal((await w.send(null, 'GET', path)).status, 404, path);
  const wrong = await w.send(null, 'DELETE', '/v1/repositories');
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get('allow'), 'GET, POST');
  for (const path of ['/v1/info', '/nothing', '/v1/repositories', '/v1/devices/me']) {
    const { headers } = await w.send(null, 'GET', path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    assert.match(headers.get('content-security-policy')!, /default-src 'none'/);
    assert.equal(headers.get('access-control-allow-origin'), null, path);
  }
  assert.deepEqual(
    ROUTES.filter((route) => route.open).map((route) => `${route.method} ${route.path}`),
    [
      'GET /v1/evidence/:id',
      'GET /v1/checks/:owner/:name/:number/:commit',
      'GET /v1/repos/:owner/:name/results',
      'GET /v1/repos/:owner/:name/previews/:number',
      'GET /v1/repos/:owner/:name/plans/:number',
    ],
  );
  assert.equal(ROUTES.length, 32);
});

test('every device route refuses an unsigned request', async () => {
  const w = await World.create();
  for (const route of ROUTES.filter((item) => item.auth === 'device')) {
    const answer = await w.send(
      null,
      route.method,
      route.path.replace(':number', '1').replace(/:\w+/g, 'x'),
      route.method === 'POST' ? {} : undefined,
    );
    assert.equal(answer.status, ERROR_CODES.unauthenticated, route.path);
    ErrorSchema.parse(answer.body);
  }
});

test('unexpected failures reveal nothing, and logs hold no bodies, names, ids or addresses', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  w.github.read = async () => {
    throw new Error(`secret detail about alice and ${alice.key.deviceId}`);
  };
  const answer = await w.send(alice.key, 'POST', '/v1/claims', {
    roles: ['implementer'],
    repositories: [REPO],
    issue: 1,
  });
  assert.equal(answer.status, 500);
  assert.deepEqual(answer.body, {
    error: {
      code: 'internal',
      says: 'service_failed',
      message: 'Something went wrong in the service. Nothing was changed.',
    },
  });
  await w.send(alice.key, 'GET', '/v1/tasks/task_123');
  const text = JSON.stringify(w.logs);
  for (const secret of ['secret detail', 'alice', alice.key.deviceId, 'acme', 'task_123'])
    assert.ok(!text.includes(secret), secret);
  assert.match(text, /POST \/v1\/claims/);
});

test('one account cannot flood the board, and neither can one address', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  const read = (person: typeof alice) => w.send(person!.key, 'GET', '/v1/tasks/none');
  const codes = new Set<number>();
  for (let i = 0; i < 125; i++) codes.add((await read(alice)).status);
  assert.deepEqual([...codes], [404, 429]);
  assert.equal((await read(bob)).status, 404);
  w.now += MINUTE;
  assert.equal((await read(alice)).status, 404);

  const handle = createHandler(w.service, {
    now: () => w.now,
    anonymousPerMinute: 5,
    clientAddress: (request) => request.headers.get('x-test-address'),
  });
  const from = (address: string) =>
    handle(new Request(`${w.config.origin}/v1/info`, { headers: { 'x-test-address': address } }));
  const status = async (address: string) => (await from(address)).status;
  for (let i = 0; i < 5; i++) assert.equal(await status(`2001:db8:1:2::${i}`), 200);
  assert.equal(await status('2001:db8:1:2:ffff::1'), 429, 'the same /64 network');
  assert.equal(await status('2001:db8:1:3::1'), 200);
  // Addresses are only counted in memory.
  const tables = w.driver.exec("SELECT name FROM sqlite_master WHERE type = 'table'");
  for (const { name } of tables)
    assert.ok(!JSON.stringify(w.driver.exec(`SELECT * FROM ${name}`)).includes('2001:db8'), String(name));
});

test('one /64 network is one address, however it is written', async () => {
  const w = await World.create();
  let address = '';
  const handle = createHandler(w.service, {
    now: () => w.now,
    anonymousPerMinute: 2,
    clientAddress: () => address,
  });
  const status = async (from: string) => {
    address = from;
    return (await handle(new Request(`${w.config.origin}/v1/info`))).status;
  };
  const one = ['2001:db8::1', '2001:db8::2', '2001:0DB8:0000:0000:0000:0000:0000:0003', '2001:db8::ffff:1'];
  const got: number[] = [];
  for (const from of one) got.push(await status(from));
  assert.deepEqual(got, [200, 200, 429, 429]);
  assert.equal(await status('2001:db8:0:1::1'), 200, 'the next network');
  // IPv4 written as IPv6 is the same address as without, and not one network with all the others.
  assert.equal(await status('::ffff:192.0.2.1'), 200);
  assert.equal(await status('192.0.2.1'), 200);
  assert.equal(await status('::ffff:c000:201'), 429);
  assert.equal(await status('::ffff:192.0.2.2'), 200);
});

test('an unknown address or a wrong method counts like any visit', async () => {
  const w = await World.create();
  for (const [method, path, refused] of [
    ['GET', '/v1/nothing', 404],
    ['POST', '/v1/info', 405],
  ] as const) {
    const handle = createHandler(w.service, { now: () => w.now, anonymousPerMinute: 2 });
    const status = async (verb: string, at: string) =>
      (await handle(new Request(`${w.config.origin}${at}`, { method: verb }))).status;
    assert.equal(await status(method, path), refused);
    assert.equal(await status(method, path), refused);
    assert.equal(await status(method, path), 429);
    assert.equal(await status('GET', '/v1/info'), 429);
  }
});

test('a connected computer pays for a request before its body is read', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  const send = (person: typeof alice, body: string) =>
    w.send(person!.key, 'POST', '/v1/leases/x/candidate', body, { 'content-type': 'application/json' });
  const got: number[] = [];
  for (let i = 0; i < 120; i++) got.push((await send(alice, '{')).status);
  assert.deepEqual([...new Set(got)], [400]);
  assert.equal((await send(alice, '{')).status, 429);
  assert.equal((await send(alice, 'x'.repeat(400_000))).status, 429);
  assert.equal((await send(bob, '{')).status, 400);
  // Too long a body counts against the address, like a wrong signature.
  for (let i = 0; i < 30; i++) assert.equal((await send(bob, 'x'.repeat(400_000))).status, 413);
  assert.equal((await send(bob, '{')).status, 429);
  w.now += MINUTE;
  assert.equal((await send(alice, '{')).status, 400);
});

test('wrong signatures that arrive at the same time are limited like ones that arrive in turn', async () => {
  const w = await World.create();
  const handle = createHandler(w.service, { now: () => w.now, clientAddress: () => '192.0.2.9' });
  const burst = () =>
    Promise.all(
      Array.from({ length: 60 }, async () => {
        const answer = await handle(new Request(`${w.config.origin}/v1/devices/me`));
        return answer.status;
      }),
    );
  const got = await burst();
  assert.equal(got.filter((status) => status === 401).length, 30);
  assert.equal(got.filter((status) => status === 429).length, 30);

  // A good signature gives its place back.
  w.now += MINUTE;
  const alice = await w.person('alice');
  const good = createHandler(w.service, { now: () => w.now, clientAddress: () => '192.0.2.10' });
  for (let i = 0; i < 60; i++) {
    const request = await w.sign(alice.key, 'GET', '/v1/tasks/none');
    assert.equal((await good(request)).status, 404);
  }
});

test('an address is forgotten by the first maintenance after it no longer counts, whatever counted it', async (t) => {
  const seen = new Set<WindowLimiter>();
  const { add } = WindowLimiter.prototype;
  t.mock.method(
    WindowLimiter.prototype,
    'add',
    function (this: WindowLimiter, ...call: Parameters<typeof add>) {
      if (call[0].includes('192.0.2.7')) seen.add(this);
      add.apply(this, call);
    },
  );
  const w = await World.create();
  const clientAddress = () => '192.0.2.7';
  const handle = createHandler(w.service, { now: () => w.now, clientAddress });
  const { key } = await generateKey();
  // Everything that can be asked, with and without a signature, and the two that count an address by themselves.
  for (const { method, path } of ROUTES) {
    const at = path.replaceAll(/:(number|issue)/g, '1').replaceAll(/:(\w+)/g, 'x');
    for (const signer of [null, key])
      await handle(await w.sign(signer, method, at, method === 'GET' ? undefined : {}));
  }
  await handle(await w.sign(null, 'POST', '/v1/repositories', REPO));
  await handle(await w.sign(key, 'POST', '/v1/devices', await w.enrolment('mallory', key)));
  assert.equal(seen.size, 5, 'visitors, signed and wrong signatures, new projects and proofs of an account');
  w.now += 10 * MINUTE;
  for (const limiter of seen) assert.ok(limiter.size > 0, 'control: nobody else came');
  await w.service.maintain();
  for (const limiter of seen) assert.equal(limiter.size, 0);
});

test('a setting with a wrong name or value stops the start, and never makes a real board of a simulated one', async () => {
  const own = ['BOARD_DATABASE'];
  const good: object = { BOARD_SIMULATED: 'true', BOARD_DATABASE: 'x', HOME: '/' };
  const config = await settingsFrom(good, own);
  assert.deepEqual([config.simulated, config.find_projects, config.operator_key], [true, false, null]);
  for (const env of [{ BOARD_SIMULATE: 'true' }, { BOARD_HOST: 'x' }] as object[])
    await assert.rejects(settingsFrom(env, own), /BOARD_\w+ is no setting of the board/);
  for (const value of ['yes', 'TRUE', '1', ' true'])
    await assert.rejects(settingsFrom({ BOARD_SIMULATED: value }, own), /has to be true or false/);
  await assert.rejects(settingsFrom({ BOARD_OPERATOR_KEY: 'x' }, own));
  assert.equal(publicRecord(''), null);
  assert.ok(publicRecord('acme/record'));
  for (const text of ['acme', 'acme/', '/record', 'acme/record/x', 'https://github.com/acme/record', 'a b/c'])
    assert.throws(() => publicRecord(text), /must be written as owner\/name/, text);
});

test('the database is in the European Union, unless a setting says otherwise', () => {
  const asked: string[] = [];
  interface Place {
    jurisdiction(name: string): Place;
  }
  const theirs: Place = { jurisdiction: () => theirs };
  const all: Place = {
    jurisdiction(name) {
      asked.push(name);
      return theirs;
    },
  };
  const there = 'https://board.example';
  for (const setting of [undefined, '', 'eu', 'us']) assert.equal(inPlace(all, there, setting), theirs);
  assert.deepEqual(asked, ['eu', 'eu', 'eu', 'us']);
  assert.equal(inPlace(all, there, 'anywhere'), all);
  assert.equal(inPlace(all, 'http://127.0.0.1:8787', 'eu'), all, 'the data is on this computer');
  assert.equal(asked.length, 4);
  for (const wrong of ['EU', 'europe', ' eu'])
    assert.throws(() => inPlace(all, there, wrong), /BOARD_DATA_IN has to be one of eu, us, anywhere/);
  const refused = {
    jurisdiction(): never {
      throw new Error('not in your plan');
    },
  };
  assert.throws(() => inPlace(refused, there, 'eu'), PlaceRefused);
});

test('the Node server listens on this computer only and ignores a foreign Host header', async (t) => {
  const { key } = await generateKey();
  const running = await startBoard({
    config: { key, operator_key: null, simulated: true, webhook_secret: null, approved_recipes: [RECIPE] },
    reader: new FakeGitHub(),
    database: ':memory:',
  });
  t.after(() => running.close());
  const { hostname, port } = new URL(running.origin);
  assert.equal(hostname, '127.0.0.1');
  const info = await fetch(`${running.origin}/v1/info`);
  assert.equal(((await info.json()) as { simulated: boolean }).simulated, true);
  assert.equal((await fetch(`${running.origin}/v1/admin`, { method: 'POST', body: '{}' })).status, 404);

  const raw = (text: string) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), hostname, () => socket.end(text));
      let out = '';
      socket
        .on('data', (chunk) => (out += chunk))
        .on('end', () => resolve(out))
        .on('error', reject);
    });
  assert.match(
    await raw('GET /v1/info HTTP/1.1\r\nHost: evil.test\r\nConnection: close\r\n\r\n'),
    /^HTTP\/1.1 200/,
  );
  // The standard Request class refuses this method. That must end the connection, not the program.
  assert.equal(await raw('TRACE /v1/info HTTP/1.1\r\nHost: x\r\n\r\n').catch(() => ''), '');
  assert.equal((await fetch(`${running.origin}/v1/info`)).status, 200);
  for (const target of ['//evil.test/v1/info', 'http://evil.test/v1/info'])
    assert.match(
      await raw(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`),
      /^HTTP\/1.1 400/,
    );

  const tooLong = await fetch(`${running.origin}/v1/devices`, { method: 'POST', body: 'x'.repeat(20_000) });
  assert.equal(tooLong.status, 413);
});

test('a wrong configuration stops the start', () => {
  for (const origin of [
    'http://board.example',
    'https://c.example/path',
    'https://u:p@c.example',
    'c.example',
  ])
    assert.throws(() => requireOrigin(origin));
  assert.equal(requireOrigin('https://c.example/'), 'https://c.example');
  assert.equal(requireOrigin('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.deepEqual(parseRecipes(`${RECIPE}, ${RECIPE}`), [RECIPE, RECIPE]);
  assert.throws(() => parseRecipes('latest'));
  assert.deepEqual([parsePullLimit(''), parsePullLimit('160')], [1024, 160]);
  for (const limit of ['0', '1025', '1.5', '160 KiB', 'none']) assert.throws(() => parsePullLimit(limit));
});
