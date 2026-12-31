import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { after, test } from 'node:test';
import { ContainerSandbox, IMAGES } from '../../src/sandbox/index.ts';
import { customRunner, outcomes } from './docker-helpers.ts';

/** Needs Docker and the npm registry. What the maintainer's `prepare` can reach. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

/** Tries every way out and writes down what answered. It runs as a `prepare` command. */
const EXPLORER = `
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import dns from 'node:dns/promises';
const { own, port } = JSON.parse(fs.readFileSync('targets.json', 'utf8'));
const direct = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 1500 });
  const end = (word) => { socket.destroy(); resolve(word); };
  socket.on('connect', () => end('connected')).on('error', (e) => end(e.code)).on('timeout', () => end('silent'));
});
const proxy = new URL(process.env.HTTPS_PROXY);
const ask = (request) => new Promise((resolve) => {
  const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port), timeout: 5000 });
  const end = (word) => { socket.destroy(); resolve(word); };
  socket.on('connect', () => socket.write(request + '\\r\\nhost: x\\r\\n\\r\\n'));
  socket.on('data', (data) => end(String(data).slice(9, 12))).on('error', (e) => end(e.code)).on('timeout', () => end('silent'));
});
const mine = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal);
// The first addresses of the closed network. The computer would have one of them. Ours and that of the proxy are known.
const near = mine.flatMap((a) => [1, 2, 3, 4, 5].map((n) => a.address.replace(/\\d+$/, String(n))));
const known = [proxy.hostname, ...mine.map((a) => a.address)];
const hosts = [...new Set([...own, ...near, '172.17.0.1'])].filter((host) => !known.includes(host));
const seen = { networks: mine.length, direct: {}, proxy: {}, names: {} };
const jobs = [];
for (const [host, at] of [...hosts.flatMap((h) => [[h, port], [h, 22]]), ['169.254.169.254', 80], ['1.1.1.1', 443], ['1.1.1.1', 53]])
  jobs.push(direct(host, at).then((word) => (seen.direct[host + ':' + at] = word)));
for (const target of [...hosts.flatMap((h) => [h + ':' + port, h + ':443']), '169.254.169.254:80', '169.254.169.254:443',
  '127.0.0.1:443', 'localhost:443', '[::1]:443', 'example.com:443', 'registry.npmjs.org:80', 'registry.npmjs.org.example.com:443'])
  jobs.push(ask('CONNECT ' + target + ' HTTP/1.1').then((word) => (seen.proxy[target] = word)));
for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://example.com/', 'http://' + own[0] + ':' + port + '/'])
  jobs.push(ask('GET ' + url + ' HTTP/1.1').then((word) => (seen.proxy[url] = word)));
for (const name of ['example.com', 'host.docker.internal'])
  jobs.push(dns.lookup(name).then(() => 'found', () => 'unknown').then((word) => (seen.names[name] = word)));
await Promise.all(jobs);
seen.registry = await ask('CONNECT registry.npmjs.org:443 HTTP/1.1');
fs.writeFileSync('seen.json', JSON.stringify(seen));
`;

test('prepare reaches a package registry, and neither the local network, nor cloud metadata, nor any other host', async (t) => {
  let hits = 0;
  const server = createServer((_, response) => {
    hits++;
    response.end('reached');
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const own = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
  // The control: from here this server can be reached at an address that is not the loopback one.
  assert.equal(await (await fetch(`http://${own[0]}:${port}`)).text(), 'reached');
  const { log, commands } = await run(['echo "@$(cat seen.json)"'], {
    files: { 'explorer.mjs': EXPLORER, 'targets.json': JSON.stringify({ own, port }) },
    image: IMAGES.node,
    prepare: ['node explorer.mjs'],
  });
  assert.equal(commands[0]?.outcome, 'pass', log);
  const seen = JSON.parse(/^@(\{.*\})$/m.exec(log)?.[1] ?? '{}') as {
    networks: number;
    direct: Record<string, string>;
    proxy: Record<string, string>;
    names: Record<string, string>;
    registry: string;
  };
  assert.equal(seen.networks, 1, 'the only network is the closed one');
  assert.equal(seen.registry, '200');
  assert.ok(Object.keys(seen.direct).length >= 2 * own.length + 3);
  // Even a refusal would be an answer from somebody.
  for (const [target, word] of Object.entries(seen.direct))
    assert.match(word, /^(?:silent|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT)$/, target);
  assert.ok(Object.keys(seen.proxy).length >= 2 * own.length + 11);
  for (const [target, word] of Object.entries(seen.proxy)) assert.equal(word, '403', target);
  assert.deepEqual(new Set(Object.values(seen.names)), new Set(['unknown']));
  assert.equal(hits, 1);
});

test('what prepare fetched is there for every command, and the commands have no network any more', async () => {
  const outcome = await run(
    [
      'node -e "process.exit(require(\'is-number\')(5) ? 0 : 1)" && rm -r node_modules',
      'test -d node_modules && test "$(cat made.txt)" = made',
      'env | grep -i proxy',
      'npm view is-odd version --fetch-retries=0 --fetch-timeout=2000',
    ],
    {
      image: IMAGES.node,
      files: { 'package.json': '{ "name": "x", "private": true }\n' },
      prepare: ['npm install --no-audit --no-fund --no-save is-number@7.0.0', 'echo made > made.txt'],
    },
  );
  assert.deepEqual(outcomes(outcome), ['pass', 'pass', 'fail', 'fail'], outcome.log);
  assert.equal(outcome.network, 'none');
  assert.match(outcome.tool_versions.packages ?? '', /public package registries before the tests/);
});
