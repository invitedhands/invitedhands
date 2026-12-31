import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { type Engine, findEngine } from '../../src/sandbox/engine.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { type Free, freeSpace, IMAGE_LIMITS } from '../../src/sandbox/image-limits.ts';
import { pull } from '../../src/sandbox/images.ts';
import { pulledImages, removePulledImage } from '../../src/sandbox/pulled-images.ts';
import { sourceArchive } from '../../src/sandbox/tar.ts';
import { docker } from './docker-helpers.ts';
import { memory, tempDir } from './helpers.ts';
import { type Layer, serveImage, sha256 } from './registry.ts';

/**
 * Needs Docker. Images are made here and served by a small registry of this test, so nothing is asked from the
 * internet. Run with `node --test <this file>`.
 */

const MB = 1024 * 1024;

async function serve(t: TestContext, layer: Layer): Promise<string> {
  const { image } = await serveImage(t, layer);
  t.after(async () => void (await removePulledImage(await engineFor(t), image)));
  return image;
}

async function engineFor(t: TestContext): Promise<Engine> {
  const { engine } = await findEngine(tempDir(t));
  assert.ok(engine);
  return engine;
}

/** A few bytes that no other image has. */
async function smallLayer(): Promise<Layer> {
  const parts: Uint8Array[] = [];
  const files = memory({ 'a.txt': randomBytes(16).toString('hex') });
  for await (const part of sourceArchive(files, { end: true })) parts.push(part);
  const archive = Buffer.concat(parts);
  return { packed: gzipSync(archive), unpacked: sha256(archive) };
}

/** One file of zeros. Its download is about a thousand times smaller. */
function bomb(size: number): Layer {
  const header = Buffer.alloc(512);
  header.write('zeros', 0);
  header.write(`0000644\0${'0'.repeat(7)}\0${'0'.repeat(7)}\0`, 100);
  header.write(`${size.toString(8).padStart(11, '0')}\0${'0'.repeat(11)}\0        0`, 124);
  header.write('ustar\x0000', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const zeros = gzipSync(Buffer.alloc(64 * MB));
  const members = Array.from({ length: size / (64 * MB) }, () => zeros);
  return { packed: Buffer.concat([gzipSync(header), ...members]), unpacked: `sha256:${'0'.repeat(64)}` };
}

const isThere = (image: string): boolean => {
  try {
    execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

test('a small download that unpacks to very much is stopped, and the disk is as free as before', async (t) => {
  const engine = await engineFor(t);
  const image = await serve(t, bomb(6 * 1024 * MB));
  const { bytes: before = 0, files = 0 } = (await freeSpace(engine))[0] ?? {};
  assert.ok(files > 0, 'the number of free files is known, or there is no limit');
  assert.ok(before > 12 * 1024 * MB, 'this test needs some space');
  let least = before;
  const free_space = async (): Promise<Free[]> => {
    const now = await freeSpace(engine);
    least = Math.min(least, ...now.map(({ bytes }) => bytes));
    return now;
  };
  const limits = { ...IMAGE_LIMITS, disk_bytes: 500 * MB, keep_free_bytes: 1024 * MB };
  await assert.rejects(
    pull(engine, image, { limits, free_space }),
    (error: unknown) => error instanceof SandboxError && /more space on the disk/.test(error.message),
  );
  assert.ok(before - least > 500 * MB, 'control: it was unpacking');
  assert.equal(isThere(image), false);
  assert.ok(!(await pulledImages(engine)).some((pulled) => pulled.image === image));
  let left = Number.POSITIVE_INFINITY;
  for (let tries = 0; left > 300 * MB && tries < 40; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    left = before - ((await freeSpace(engine))[0]?.bytes ?? 0);
  }
  t.diagnostic(
    `taken at most ${Math.round((before - least) / MB)} MB, afterwards ${Math.round(left / MB)} MB`,
  );
  assert.ok(left <= 300 * MB, `${Math.round(left / MB)} MB are still taken`);
});

test('an image that we pulled is listed and can be removed again', async (t) => {
  const engine = await engineFor(t);
  const image = await serve(t, await smallLayer());
  await pull(engine, image);
  const listed = (await pulledImages(engine)).filter((pulled) => pulled.image === image);
  assert.equal(listed.length, 1);
  assert.ok(listed[0]!.bytes > 0);
  assert.equal(await removePulledImage(engine, image), 'removed');
  assert.equal(isThere(image), false);
  assert.ok(!(await pulledImages(engine)).some((pulled) => pulled.image === image));
});

test('an image that the person uses as well stays, and is no longer ours', async (t) => {
  const engine = await engineFor(t);
  const image = await serve(t, await smallLayer());
  const [name] = image.split('@');
  const mine = [`${name}:latest`, `invitedhands-test-${randomBytes(6).toString('hex')}:mine`];
  for (const own of mine) {
    await pull(engine, image);
    docker('image', 'tag', image, own);
    t.after(() => isThere(own) && docker('image', 'rm', own));
    assert.equal(await removePulledImage(engine, image), 'yours_too', own);
    assert.equal(isThere(own), true, own);
    assert.ok(!(await pulledImages(engine)).some((pulled) => pulled.image === image));
    docker('image', 'rm', own);
  }
});

test('an image that a container needs stays, and stays ours', async (t) => {
  const engine = await engineFor(t);
  const image = await serve(t, await smallLayer());
  await pull(engine, image);
  const container = `invitedhands-test-${randomBytes(6).toString('hex')}`;
  docker('create', '--name', container, '--network=none', image);
  try {
    assert.equal(await removePulledImage(engine, image), 'in_use');
    assert.equal(isThere(image), true);
    assert.ok((await pulledImages(engine)).some((pulled) => pulled.image === image));
  } finally {
    docker('rm', container);
  }
  assert.equal(await removePulledImage(engine, image), 'removed');
});
