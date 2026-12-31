/**
 * The only way out of a container that fetches packages. Runs in a container of its own and lets through TLS
 * connections to a fixed list of public package registries, nothing else: no addresses, no other ports, no names that
 * lead to a private address, and no other site behind the same servers. It cannot read what is sent.
 */
import { lookup } from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';

export const PORT = 3128;
const HELLO_LIMIT = 5 + 16 * 1024;
const TOTAL_LIMIT = 4 * 1024 ** 3;

const notPublic = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  notPublic.addSubnet(address, prefix, 'ipv4');
// Inside the public range, but these carry another address or are only for examples.
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
])
  notPublic.addSubnet(address, prefix, 'ipv6');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address) {
  if (net.isIPv4(address)) return !notPublic.check(address, 'ipv4');
  return net.isIPv6(address) && publicV6.check(address, 'ipv6') && !notPublic.check(address, 'ipv6');
}

/** The extension in which a client hides the name it really wants. */
const ENCRYPTED_HELLO = 0xfe0d;

/**
 * The site named at the start of a TLS connection. `undefined`: more bytes are needed. Null: there is none, or there
 * could be a second one, and nobody knows which of them the other side takes.
 */
export function serverName(bytes) {
  if (bytes.length > 0 && bytes[0] !== 22) return null;
  if (bytes.length < 5) return undefined;
  const end = 5 + bytes.readUInt16BE(3);
  if (end > HELLO_LIMIT) return null;
  if (bytes.length < end) return undefined;
  try {
    const hello = bytes.subarray(5, end);
    if (hello[0] !== 1 || hello.readUIntBE(1, 3) + 4 > hello.length) return null;
    let at = 38;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    const last = at + 2 + hello.readUInt16BE(at);
    let name = null;
    for (at += 2; at < last; ) {
      const type = hello.readUInt16BE(at);
      const size = hello.readUInt16BE(at + 2);
      if (type === ENCRYPTED_HELLO) return null;
      if (type === 0) {
        const length = hello.readUInt16BE(at + 7);
        const single = hello.readUInt16BE(at + 4) === size - 2 && length === size - 5;
        if (name !== null || !single || hello.readUInt8(at + 6) !== 0) return null;
        name = hello
          .subarray(at + 9, at + 9 + length)
          .toString('latin1')
          .toLowerCase();
      }
      at += 4 + size;
    }
    return at === last && last <= hello.length ? name : null;
  } catch {
    // Cut short or not TLS.
  }
  return null;
}

/** Waits until the client has named the site it wants. The bytes are kept, because the registry needs them as well. */
function readHello(client, head) {
  return new Promise((resolve) => {
    let bytes = head;
    const end = (name) => {
      clearTimeout(timer);
      client.off('data', more);
      client.pause();
      resolve({ name, bytes });
    };
    const check = () => {
      const name = serverName(bytes);
      if (name !== undefined) end(name);
    };
    const more = (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      check();
    };
    const timer = setTimeout(() => end(null), 10_000);
    client.on('data', more);
    client.on('close', () => end(null));
    check();
  });
}

export function createProxy({
  hosts,
  resolve = (host) => lookup(host, { all: true }),
  connect = net.connect,
  refused,
}) {
  const allowed = new Set(hosts);
  let total = 0;
  const server = http.createServer((request, response) => {
    refused(`${request.url}`.slice(0, 200));
    response.writeHead(403, { connection: 'close' }).end('Only HTTPS to public package registries.\n');
  });
  server.maxConnections = 128;
  server.on('connect', async (request, client, head) => {
    client.on('error', () => client.destroy());
    const refuse = () => {
      refused(`${request.url}`.slice(0, 200));
      client.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
    };
    const [, host] = /^([a-z0-9.-]+):443$/.exec(`${request.url}`.toLowerCase()) ?? [];
    if (host === undefined || !allowed.has(host)) return refuse();
    const addresses = await resolve(host).catch(() => []);
    // One private address among them is enough: somebody is trying to lead us there.
    if (addresses.some(({ address }) => !isPublic(address))) return refuse();
    const chosen = addresses.find(({ family }) => family === 4) ?? addresses[0];
    const gone = () =>
      client.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
    if (!chosen) return gone();
    // The checked address is used, not the name again, because a second answer could be another one.
    const upstream = connect({ host: chosen.address, port: 443 });
    upstream.on('error', () => (upstream.connecting ? gone() : client.destroy()));
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.once('connect', async () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      const { name, bytes } = await readHello(client, head);
      // Many sites share the servers of a registry. Without this, any of them could be reached.
      if (name !== host) {
        refused(`${name ?? 'something other than TLS'} through ${host}`);
        client.destroy();
        return;
      }
      for (const socket of [client, upstream]) {
        socket.setTimeout(120_000, () => socket.destroy());
        socket.on('data', (chunk) => {
          total += chunk.length;
          if (total > TOTAL_LIMIT) socket.destroy();
        });
      }
      upstream.write(bytes);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  });
  return server;
}

function readHeader() {
  const read = (length) => {
    const buffer = Buffer.alloc(length);
    for (let offset = 0; offset < length; ) {
      const count = fs.readSync(0, buffer, offset, length - offset, null);
      if (count === 0) process.exit(90);
      offset += count;
    }
    return buffer;
  };
  return JSON.parse(read(read(4).readUInt32BE(0)).toString('utf8'));
}

if (import.meta.main) {
  const header = readHeader();
  const told = new Set();
  const refused = (what) => {
    if (told.size >= 50 || told.has(what)) return;
    told.add(what);
    fs.writeSync(1, `${JSON.stringify({ refused: what })}\n`);
  };
  setTimeout(() => process.exit(0), header.wall_clock_ms);
  createProxy({ hosts: header.hosts, refused }).listen(PORT, '0.0.0.0', () =>
    fs.writeSync(1, '{"ready":true}\n'),
  );
  // The program outside holds this open. When it ends for whatever reason, so does the way out.
  process.stdin.resume().on('end', () => process.exit(0));
}
