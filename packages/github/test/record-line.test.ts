import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DeviceKey, generateKey } from '@invitedhands/protocol';
import { type BoardKeys, type KeptLine, nextLine, signLine } from '@invitedhands/protocol/record';
import { findInRecord, type RecordPlace } from '../src/record-line.ts';

test('a line that an ended key signed after its last one counts for nothing', async () => {
  const [old, now] = [await generateKey(), await generateKey()];
  const digest = `sha256:${'0'.repeat(64)}`;
  const lines: KeptLine[] = [];
  for (const [at, day] of ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'].entries())
    lines.push(await signLine((at < 3 ? old : now).key, nextLine(lines.at(-1) ?? null, day, digest)));
  const [, , third, fourth] = lines as [KeptLine, KeptLine, KeptLine, KeptLine];
  const forged = await signLine(old.key, { ...fourth.line, form: 1, number: 999, everything: digest });
  const file = [...lines.slice(0, 3), forged].map(({ envelope }) => JSON.stringify(envelope)).join('\n');
  const place = {
    board: 'https://board.example',
    repository: 'org/record',
    keys: [
      { key: old.exported.publicKey, last: { number: third.number, digest: third.digest } },
      { key: now.exported.publicKey },
    ],
  };
  const fetch = (async (url: string | URL | Request) =>
    String(url).endsWith('/2026.jsonl')
      ? new Response(file)
      : new Response('', { status: 404 })) as typeof globalThis.fetch;
  assert.equal(await findInRecord(place, fourth, { fetch }), 'next');
  assert.equal(await findInRecord(place, forged, { fetch }), 'missing');
  assert.equal(await findInRecord(place, third, { fetch }), 'there');
});

const DIGEST = `sha256:${'0'.repeat(64)}`;

async function chain(key: DeviceKey, days: string[]): Promise<KeptLine[]> {
  const lines: KeptLine[] = [];
  for (const day of days) lines.push(await signLine(key, nextLine(lines.at(-1) ?? null, day, DIGEST)));
  return lines;
}
function at2026(lines: KeptLine[]): typeof globalThis.fetch {
  const file = lines.map(({ envelope }) => JSON.stringify(envelope)).join('\n');
  return (async (url: string | URL | Request) =>
    String(url).endsWith('/2026.jsonl')
      ? new Response(file)
      : new Response('', { status: 404 })) as typeof globalThis.fetch;
}
const place = (...keys: BoardKeys): RecordPlace => ({
  board: 'https://board.example',
  repository: 'org/record',
  keys,
});

test('a line in the file of another year is not there', async () => {
  const { key, exported } = await generateKey();
  const lines = await chain(key, ['2025-12-30', '2025-12-31']);
  const fetch = at2026(lines);
  assert.equal(await findInRecord(place({ key: exported.publicKey }), lines[1]!, { fetch }), 'missing');
});

test('a line that does not follow from the first one is not there, and nothing comes next after it', async () => {
  const { key, exported } = await generateKey();
  const lines = await chain(key, ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
  const [first, , third, fourth] = lines as [KeptLine, KeptLine, KeptLine, KeptLine];
  const fetch = at2026([first, third]);
  const record = place({ key: exported.publicKey });
  assert.equal(await findInRecord(record, first, { fetch }), 'there');
  assert.equal(await findInRecord(record, third, { fetch }), 'missing');
  assert.equal(await findInRecord(record, fourth, { fetch }), 'missing');
});

test('a line of an ended key that does not lead to its last one is not there', async () => {
  const { key, exported } = await generateKey();
  const days = ['2026-01-01', '2026-01-02', '2026-01-03'];
  const [first, second, third] = (await chain(key, days)) as [KeptLine, KeptLine, KeptLine];
  const orphan = await signLine(key, { ...second.line, form: 1, before: DIGEST, everything: DIGEST });
  const record = place({ key: exported.publicKey, last: { number: 3, digest: third.digest } });
  const fetch = at2026([first, orphan, third]);
  assert.equal(await findInRecord(record, orphan, { fetch }), 'missing');
});
