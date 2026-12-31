import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Envelope } from '../src/index.ts';
import { type EntryProof, follow, openReceipt, standsIn } from '../src/record.ts';

/**
 * Whether somebody else can check the public record with nothing but docs/protocol/README.md. The first test is written
 * from that page and uses none of our code. `frozen/record.json` is a record that a made-up board signed. It is never
 * edited, because lines that are public once have to be readable for ever.
 */
const frozen: {
  keys: { key: string; last?: { number: number; digest: string } }[];
  files: Record<string, Envelope[]>;
  handed_in: Envelope;
  receipt: Envelope;
  answer: { proof: { number: number; entry: EntryProof } };
} = JSON.parse(readFileSync(new URL('frozen/record.json', import.meta.url), 'utf8'));
const published = Object.values(frozen.files).flat();

test('somebody who has only the description comes to the same result', () => {
  type Json = null | number | string | Json[] | { [name: string]: Json };
  /** Canonical JSON, as far as these forms need it. */
  const canonical = (value: Json): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    const names = Object.keys(value).sort();
    return `{${names.map((name) => `${JSON.stringify(name)}:${canonical(value[name]!)}`).join()}}`;
  };
  const digest = (value: Json): string =>
    `sha256:${createHash('sha256').update(canonical(value)).digest('hex')}`;
  const open = ({ payloadType, payload, signatures }: Envelope, key: string) => {
    const bytes = Buffer.from(payload, 'base64');
    const signed = Buffer.concat([
      Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${bytes.length} `),
      bytes,
    ]);
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(key, 'base64').toString('base64url') };
    const isSigned = verify(
      null,
      signed,
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signatures[0]!.sig, 'base64'),
    );
    return isSigned ? JSON.parse(bytes.toString()) : null;
  };

  let before: string | null = null;
  for (const [at, envelope] of published.entries()) {
    const line = open(envelope, frozen.keys[at < 3 ? 0 : 1]!.key);
    assert.equal(envelope.payloadType, 'application/vnd.invitedhands.record-line+json');
    assert.deepEqual([line.form, line.number, line.before], [1, at + 1, before]);
    before = digest(line);
    if (at === 2) assert.equal(before, frozen.keys[0]!.last!.digest);
  }

  const receipt = open(frozen.receipt, frozen.keys[0]!.key);
  assert.equal(receipt.of, digest(frozen.handed_in as unknown as Json));
  const { number, entry } = frozen.answer.proof;
  const leaf = digest({ nonce: receipt.nonce, of: receipt.of });
  const group = Math.floor(Number.parseInt(leaf.slice('sha256:'.length).slice(0, 2), 16) / 4);
  assert.ok(entry.leaves.includes(leaf));
  assert.deepEqual(entry.leaves, [...new Set(entry.leaves)].sort());
  assert.equal(digest({ group, leaves: entry.leaves, salt: entry.salt }), entry.groups[group]);
  assert.equal(
    digest(entry.groups),
    open(published[number - 1]!, frozen.keys[0]!.key).everything,
    'the day adds up',
  );
});

test('our own program still reads a record that was published once', async () => {
  const now = Date.parse('2028-01-03T12:00:00Z');
  const followed = await follow([], published, frozen.keys, now);
  assert.equal(followed.state, 'fits');
  assert.ok(followed.state === 'fits' && followed.lines.length === 4);
  const receipt = await openReceipt(
    frozen.receipt,
    frozen.keys[0]!.key,
    frozen.handed_in,
    Date.parse('2027-12-31T15:00:01Z'),
  );
  const { number, entry } = frozen.answer.proof;
  assert.ok(receipt);
  assert.equal(await standsIn(followed.lines[number - 1]!.line, receipt, entry), true);
});
