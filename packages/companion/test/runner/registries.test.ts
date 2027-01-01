import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import tls from 'node:tls';
import { createProxy, isPublic, serverName } from '../../src/sandbox/guest/registry-proxy.mjs';
import { isPinnedImage } from '../../src/sandbox/images.ts';
import { directTargets } from '../../src/sandbox/isolation.ts';
import { judgeNetwork, type NetworkReport } from '../../src/sandbox/proof.ts';
import { NO_HOST_ADDRESS, networkOptions, openRegistries } from '../../src/sandbox/registries.ts';
import { tempDir } from './helpers.ts';

/** The way out for containers that fetch packages, without a container and without the internet. */

const HOST = 'registry.example';

async function listen(t: TestContext, server: Server | http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

interface Setup {
  addresses?: string[];
}

/** A proxy whose only host leads to a server here, and what it was asked to connect to. */
async function proxy(t: TestContext, { addresses = ['93.184.216.34'] }: Setup = {}) {
  const received: Buffer[] = [];
  const site = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      received.push(chunk);
      socket.write('hello back');
    });
  });
  const port = await listen(t, site);
  const refused: string[] = [];
  const connected: string[] = [];
  const sites: Socket[] = [];
  const server = createProxy({
    hosts: [HOST],
    resolve: async () => addresses.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 })),
    connect: ({ host, port: wanted }: { host: string; port: number }) => {
      connected.push(`${host}:${wanted}`);
      const site = net.connect({ host: '127.0.0.1', port });
      sites.push(site);
      return site;
    },
    refused: (what: string) => refused.push(what),
  });
  const own = await listen(t, server);
  const ask = async (target: string): Promise<{ status: number; socket: Socket }> => {
    const request = http.request({ host: '127.0.0.1', port: own, method: 'CONNECT', path: target }).end();
    const [response, socket] = (await once(request, 'connect')) as [http.IncomingMessage, Socket];
    t.after(() => socket.destroy());
    socket.on('error', () => undefined);
    return { status: response.statusCode ?? 0, socket };
  };
  return { ask, refused, connected, received, sites, port: own };
}

/** The first bytes of a TLS connection to a site, as every client sends them. */
async function hello(servername: string): Promise<Buffer> {
  const [client, server] = [new net.Socket(), net.createServer()];
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const secure = tls.connect({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', servername });
  secure.on('error', () => undefined);
  const [socket] = (await once(server, 'connection')) as [Socket];
  const [bytes] = (await once(socket, 'data')) as [Buffer];
  for (const item of [client, secure, socket, server]) 'destroy' in item ? item.destroy() : item.close();
  return bytes;
}

test('only a host on the list, on the port for HTTPS, is ever asked for', async (t) => {
  const { ask, refused, connected } = await proxy(t);
  const targets = [
    'example.com:443',
    `${HOST}:80`,
    `${HOST}:22`,
    `${HOST}.evil.example:443`,
    `evil.${HOST}:443`,
    `${HOST}.:443`,
    '127.0.0.1:443',
    '169.254.169.254:443',
    '[::1]:443',
    '2130706433:443',
    'localhost:443',
  ];
  for (const target of targets) assert.equal((await ask(target)).status, 403, target);
  assert.deepEqual(refused, targets, 'what was refused can be told to the person');
  assert.deepEqual(connected, []);
});

test('a request without a tunnel is refused, because nobody could check where it goes', async (t) => {
  const { port, connected } = await proxy(t);
  const response = await fetch(`http://127.0.0.1:${port}/`, { headers: { host: HOST } });
  assert.equal(response.status, 403);
  assert.deepEqual(connected, []);
});

test('a listed name that leads to a private address is refused', async (t) => {
  for (const addresses of [
    ['192.168.1.1'],
    ['93.184.216.34', '10.0.0.1'],
    ['::1'],
    ['fd00::1'],
    ['::ffff:192.168.1.1'],
  ]) {
    const { ask, connected } = await proxy(t, { addresses });
    assert.equal((await ask(`${HOST}:443`)).status, 403, addresses.join());
    assert.deepEqual(connected, []);
  }
  const { ask } = await proxy(t, { addresses: [] });
  assert.equal((await ask(`${HOST}:443`)).status, 502);
});

test('a listed site is reached at the address that was checked', async (t) => {
  const { ask, connected, received } = await proxy(t);
  const { status, socket } = await ask(`${HOST}:443`);
  assert.equal(status, 200);
  const first = await hello(HOST);
  // In pieces, as a slow network would deliver it.
  socket.write(first.subarray(0, 3));
  await new Promise((resolve) => setTimeout(resolve, 20));
  socket.write(first.subarray(3));
  const [answer] = (await once(socket, 'data')) as [Buffer];
  assert.equal(answer.toString(), 'hello back');
  assert.deepEqual(connected, ['93.184.216.34:443']);
  assert.deepEqual(Buffer.concat(received), first);
});

test('all downloads of a job together have a limit', async (t) => {
  const { ask, sites } = await proxy(t);
  const open = async (): Promise<Socket> => {
    const { socket } = await ask(`${HOST}:443`);
    socket.write(await hello(HOST));
    await once(socket, 'data');
    return socket;
  };
  /** Says that it has so many bytes, because nobody wants to send gigabytes in a test. */
  const large = (gigabytes: number): Buffer =>
    Object.defineProperty(Buffer.from('x'), 'length', { value: gigabytes * 1024 ** 3 });
  const [one, other] = [await open(), await open()];
  sites[0]!.emit('data', large(3));
  assert.equal(String((await once(one, 'data'))[0]), 'x');
  assert.equal(sites[0]!.destroyed, false);
  sites[1]!.emit('data', large(1.5));
  await once(other, 'close', { signal: AbortSignal.timeout(5000) });
  assert.equal(sites[1]!.destroyed, true);
});

test('another site on the same servers, or something other than TLS, gets nothing through', async (t) => {
  for (const [name, bytes] of [
    ['another site', await hello('other.example')],
    ['plain text', Buffer.from('GET / HTTP/1.1\r\nhost: registry.example\r\n\r\n')],
    ['no name', await hello('')],
  ] as const) {
    const { ask, received, refused } = await proxy(t);
    const { socket } = await ask(`${HOST}:443`);
    socket.write(bytes);
    await once(socket, 'close');
    assert.equal(received.length, 0, name);
    assert.match(refused[0]!, /through registry\.example$/, name);
  }
});

test('the name of a site is read from its first bytes and from nothing else', async () => {
  const bytes = await hello('Some.Example');
  assert.equal(serverName(bytes), 'some.example');
  assert.equal(serverName(bytes.subarray(0, 100)), undefined, 'more is needed');
  assert.equal(serverName(Buffer.alloc(0)), undefined);
  assert.equal(serverName(Buffer.from('SSH-2.0-x')), null);
  assert.equal(serverName(Buffer.from([22, 3, 1, 0xff, 0xff])), null, 'too long to wait for');
  // Damaged in every place: never an exception, and never a wait for more than is announced.
  for (let at = 5; at < Math.min(bytes.length, 400); at++) {
    const damaged = Buffer.from(bytes);
    damaged[at] = 0xff;
    assert.notEqual(serverName(damaged), undefined);
  }
});

const number16 = (value: number): Buffer => Buffer.from([value >> 8, value & 255]);
const extension = (type: number, data: Buffer): Buffer =>
  Buffer.concat([number16(type), number16(data.length), data]);
const nameEntry = (name: string): Buffer =>
  Buffer.concat([Buffer.from([0]), number16(name.length), Buffer.from(name)]);
const nameList = (...entries: Buffer[]): Buffer => {
  const all = Buffer.concat(entries);
  return extension(0, Buffer.concat([number16(all.length), all]));
};
/** The first message of a connection with exactly these extensions. */
function helloWith(...extensions: Buffer[]): Buffer {
  const all = Buffer.concat(extensions);
  const fixed = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32), Buffer.from([0, 0, 2, 0x13, 1, 1, 0])]);
  const body = Buffer.concat([fixed, number16(all.length), all]);
  const message = Buffer.concat([Buffer.from([1, 0]), number16(body.length), body]);
  return Buffer.concat([Buffer.from([22, 3, 1]), number16(message.length), message]);
}

test('a connection that could mean a second site is refused, wherever the second name stands', () => {
  const [good, other] = [nameEntry(HOST), nameEntry('other.example')];
  const more = extension(43, Buffer.from([2, 3, 4]));
  const hidden = extension(0xfe0d, Buffer.alloc(40, 1));
  assert.equal(serverName(helloWith(more, nameList(good), more)), HOST);
  const short = Buffer.concat([number16(good.length - 1), good]);
  for (const [what, extensions] of Object.entries({
    'two names': [nameList(good, other)],
    'the same name twice': [nameList(good), nameList(good)],
    'two lists': [nameList(good), more, nameList(other)],
    'an encrypted name afterwards': [nameList(good), hidden],
    'an encrypted name before': [hidden, nameList(good)],
    'a list that is longer than it says': [extension(0, short)],
    'something behind the name': [extension(0, Buffer.concat([number16(good.length), good, other]))],
    'a name of another kind': [nameList(Buffer.concat([Buffer.from([1]), good.subarray(1)]))],
    'a name and then a cut off extension': [nameList(good), Buffer.from([0, 43, 0])],
  }))
    assert.equal(serverName(helloWith(...extensions)), null, what);
});

test('public and private addresses are told apart', () => {
  for (const address of ['1.1.1.1', '104.16.0.1', '172.32.0.1', '2606:4700::1'])
    assert.equal(isPublic(address), true, address);
  for (const address of [
    ...['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255'],
    ...['192.168.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fd00:ec2::254'],
    ...['::ffff:1.1.1.1', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', 'example.com', '1.1.1', ''],
  ])
    assert.equal(isPublic(address), false, address);
});

test('one answer from the wrong place is enough to call the network open', () => {
  const good: NetworkReport = {
    direct: [
      { target: '192.168.0.1:22', code: 'ENETUNREACH' },
      { target: '1.1.1.1:443', code: 'ETIMEDOUT' },
    ],
    through_proxy: [{ target: 'example.com:443', status: 403 }],
    other_site: false,
    registry: true,
  };
  assert.deepEqual(judgeNetwork(good), []);
  const changes: Partial<NetworkReport>[] = [
    { direct: [{ target: '192.168.0.1:22', code: 'connected' }] },
    // Refused by whom? Somebody is there.
    { direct: [{ target: '192.168.0.1:80', code: 'ECONNREFUSED' }] },
    { through_proxy: [{ target: 'example.com:443', status: 200 }] },
    { through_proxy: [{ target: '127.0.0.1:443', status: 502 }] },
    { other_site: true },
    { registry: false },
  ];
  for (const change of changes)
    assert.equal(judgeNetwork({ ...good, ...change }).length, 1, JSON.stringify(change));
});

test('only a Docker that knows the newer network option is asked for it', () => {
  const [newer, older] = NO_HOST_ADDRESS;
  for (const version of ['28.0.0', '29.1.3'])
    assert.deepEqual(networkOptions({ version }), [newer, older], version);
  for (const version of ['27.5.1', '20.10.24+dfsg1', ''])
    assert.deepEqual(networkOptions({ version }), [older], version);
});

test('common local services are tried at every private address and at the gateway', () => {
  const targets = directTargets(['192.168.0.5', '172.17.0.1'], 'http://172.20.0.2:3128');
  for (const host of ['192.168.0.5', '172.17.0.1', '172.20.0.1'])
    for (const port of [22, 80, 443, 2375, 5432, 8080])
      assert.ok(targets.includes(`${host}:${port}`), `${host}:${port}`);
  assert.ok(targets.includes('1.1.1.1:443'));
});

test('an image needs a known registry and its digest', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  for (const image of [`docker.io/library/golang:1.25@${digest}`, `ghcr.io/a/b@${digest}`])
    assert.equal(isPinnedImage(image), true, image);
  for (const image of [
    'docker.io/library/golang:1.25',
    `golang@${digest}`,
    `registry.local/a@${digest}`,
    `docker.io.evil.example/a@${digest}`,
    `docker.io/a@sha256:abc`,
    `docker.io/a@${digest}@${digest.slice(0, 20)}`,
    `--privileged docker.io/a@${digest}`,
  ])
    assert.equal(isPinnedImage(image), false, image);
});

test('an unreadable line from the proxy is an error to handle, not the end of the program', {
  skip: process.platform === 'win32' && 'the stand-in engine is a script with a first line that names Node',
}, async (t) => {
  for (const line of ['WARNING: something is deprecated', '{"ready":', 'null', '[]', '{"ready":"yes"}']) {
    const file = join(tempDir(t), 'engine');
    const script = `if (process.argv[2] === 'run') process.stdout.write(${JSON.stringify(`${line}\n`)});`;
    writeFileSync(file, `#!${process.execPath}\n${script}\n`);
    chmodSync(file, 0o755);
    const engine = { kind: 'docker', file, env: {}, runtime: null, session: 'invitedhands-test' };
    await assert.rejects(
      openRegistries(engine as unknown as Parameters<typeof openRegistries>[0], {
        hosts: [],
        wall_clock_ms: 5_000,
      }),
      { code: 'unavailable', message: /wrote something unreadable/ },
      line,
    );
  }
});
