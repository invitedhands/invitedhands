import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IMAGE_REGISTRIES, sha256 } from '@invitedhands/protocol';
import { imageName, resolveImage } from '../../src/draft/index.ts';

/** Every registry here is a function in this file. Nothing is ever sent. */

interface Asked {
  url: string;
  headers: Headers;
}
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

function registry(replies: { token?: Reply; manifest?: Reply }): { fetch: typeof fetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const answer = ({ status = 200, body = '', headers = {} }: Reply): Response =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  return {
    asked,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      asked.push({ url: String(url), headers: new Headers(init?.headers) });
      return String(url).includes('/manifests/')
        ? answer(replies.manifest ?? {})
        : answer(replies.token ?? { body: { token: 'anonymous' } });
    }) as typeof fetch,
  };
}

const platform = (architecture: string, variant?: string, os = 'linux'): object => ({
  digest: `sha256:${'0'.repeat(64)}`,
  platform: { os, architecture, ...(variant ? { variant } : {}) },
});
const INDEX = {
  mediaType: 'application/vnd.oci.image.index.v1+json',
  manifests: [
    platform('amd64'),
    platform('arm', 'v7'),
    platform('arm64', 'v8'),
    platform('unknown', undefined, 'unknown'),
  ],
};

test('names are read the way Docker reads them', () => {
  const full = (text: string): string => {
    const image = imageName(text);
    return image.ok ? image.name : image.problem;
  };
  assert.equal(full('golang:1.25'), 'docker.io/library/golang:1.25');
  assert.equal(full('library/golang:1.25'), 'docker.io/library/golang:1.25');
  assert.equal(full('index.docker.io/library/golang:1.25'), 'docker.io/library/golang:1.25');
  assert.equal(full('ghcr.io/astral-sh/uv:0.9'), 'ghcr.io/astral-sh/uv:0.9');
  assert.equal(full(`golang:1.25@sha256:${'0'.repeat(64)}`), 'docker.io/library/golang:1.25');
  assert.match(full('golang'), /needs a version, such as golang:1/);
  for (const text of [
    'localhost/x:1',
    '127.0.0.1:5000/x:1',
    'evil.example/x:1',
    'docker.io.evil.example/x:1',
    'https://ghcr.io/x:1',
  ])
    assert.match(full(text), /can only come from/, text);
  for (const text of [
    '',
    '../x:1',
    'a//b:1',
    'A:1',
    'golang:1.25/../x',
    'golang:1 25',
    'golang:-1',
    'x:1@a@b',
    'ghcr.io/x?y:1',
  ])
    assert.equal(imageName(text).ok, false, text);
});

test('the digest is computed from the answer, and the processor types are listed', async () => {
  const digest = await sha256(JSON.stringify(INDEX));
  const { fetch, asked } = registry({
    manifest: { body: INDEX, headers: { 'docker-content-digest': digest } },
  });
  assert.deepEqual(await resolveImage('golang:1.25', fetch), {
    ok: true,
    image: `docker.io/library/golang:1.25@${digest}`,
    platforms: ['linux/amd64', 'linux/arm/v7', 'linux/arm64'],
    notes: [],
  });
  assert.deepEqual(
    asked.map(({ url }) => url),
    [
      'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fgolang%3Apull',
      'https://registry-1.docker.io/v2/library/golang/manifests/1.25',
    ],
  );
  assert.equal(asked[0]!.headers.get('authorization'), null);
  assert.equal(asked[1]!.headers.get('authorization'), 'Bearer anonymous');
});

test('every allowed registry has a fixed address', async () => {
  for (const host of IMAGE_REGISTRIES) {
    const { fetch, asked } = registry({ manifest: { body: INDEX } });
    const result = await resolveImage(`${host}/some/image:1`, fetch);
    assert.ok(result.ok, host);
    assert.ok(asked.every(({ url }) => new URL(url).protocol === 'https:'));
    assert.ok(asked.length <= 2);
  }
});

test('an image that many volunteers could not run is found, and says so', async () => {
  const one = await resolveImage(
    'golang:1',
    registry({ manifest: { body: { manifests: [platform('amd64')] } } }).fetch,
  );
  assert.ok(one.ok);
  assert.match(one.notes[0]!, /does not cover linux\/arm64/);
  const single = await resolveImage('golang:1', registry({ manifest: { body: { config: {} } } }).fetch);
  assert.ok(single.ok);
  assert.match(single.notes[0]!, /one processor type only/);
});

test('a refused, wrong or broken answer gives a reason and no image', async () => {
  const problem = async (replies: Parameters<typeof registry>[0], name = 'golang:1'): Promise<string> => {
    const result = await resolveImage(name, registry(replies).fetch);
    assert.equal(result.ok, false);
    return result.ok ? '' : result.problem;
  };
  assert.match(await problem({ manifest: { status: 404 } }), /has no public image/);
  assert.match(await problem({ manifest: { status: 429 } }), /asks to wait/);
  assert.match(await problem({ manifest: { status: 503 } }), /answered 503/);
  assert.match(await problem({ token: { status: 401 } }), /no anonymous access/);
  assert.match(await problem({ token: { body: { token: 'a\nb' } } }), /no anonymous access/);
  assert.match(
    await problem({
      manifest: { body: INDEX, headers: { 'docker-content-digest': `sha256:${'0'.repeat(64)}` } },
    }),
    /does not fit its digest/,
  );
  assert.match(await problem({ manifest: { body: 'x'.repeat(2 * 1024 * 1024) } }), /could not be asked/);
  assert.match(await problem({ manifest: { body: 'not json' } }), /could not be asked/);
  const nothing = registry({});
  assert.equal((await resolveImage('evil.example/x:1', nothing.fetch)).ok, false);
  assert.deepEqual(nothing.asked, []);
});

test('no connection is an answer, and other errors are not hidden', async () => {
  const offline = (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  const result = await resolveImage('golang:1', offline);
  assert.ok(!result.ok);
  assert.match(result.problem, /could not be asked/);
});
