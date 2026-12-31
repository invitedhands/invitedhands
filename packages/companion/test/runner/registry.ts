import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

/** A small registry for images that a test makes itself, so that nothing is asked from the internet. */

export const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export interface Layer {
  packed: Buffer;
  /** Digest of what it unpacks to. */
  unpacked: string;
}

export interface Served {
  /** Its name with the digest. */
  image: string;
  /** Where the registry listens, for example `127.0.0.1:4321`. */
  host: string;
}

/** Serves one image with one layer. No other image has the same digest. The layer is sent after `ready`. */
export async function serveImage(
  t: TestContext,
  { packed, unpacked }: Layer,
  ready?: Promise<void>,
): Promise<Served> {
  const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
  const config = json({
    architecture: process.arch === 'x64' ? 'amd64' : process.arch,
    os: 'linux',
    config: { Cmd: ['/none'], Labels: { made: randomBytes(16).toString('hex') } },
    rootfs: { type: 'layers', diff_ids: [unpacked] },
  });
  const part = (mediaType: string, bytes: Buffer) => ({
    mediaType,
    digest: sha256(bytes),
    size: bytes.length,
  });
  const kind = 'application/vnd.oci.image';
  const manifest = json({
    schemaVersion: 2,
    mediaType: `${kind}.manifest.v1+json`,
    config: part(`${kind}.config.v1+json`, config),
    layers: [part(`${kind}.layer.v1.tar+gzip`, packed)],
  });
  const known = new Map([config, packed, manifest].map((bytes) => [sha256(bytes), bytes]));
  const server = createServer(async (request, response) => {
    if (request.url === '/v2/') return void response.end('{}');
    const bytes = known.get(request.url?.split('/').at(-1) ?? '');
    if (!bytes) return void response.writeHead(404).end();
    if (bytes === packed) await ready;
    const type = bytes === manifest ? `${kind}.manifest.v1+json` : 'application/octet-stream';
    response.writeHead(200, {
      'content-type': type,
      'content-length': bytes.length,
      'docker-content-digest': sha256(bytes),
    });
    response.end(request.method === 'HEAD' ? undefined : bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, image: `${host}/invitedhands-test/x${randomBytes(6).toString('hex')}@${sha256(manifest)}` };
}
