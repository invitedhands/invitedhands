import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import {
  canonicalJson,
  type DeviceKey,
  type Envelope,
  generateKey,
  openAttestation,
  openNewAttestation,
  signEnvelope,
} from '../src/index.ts';
import { laterFields, readable, withLater } from '../src/later.ts';

/** The board changes at once for everybody, and people with two versions of the program work on one change. */

const { statements }: { statements: { envelope: Envelope }[] } = JSON.parse(
  readFileSync(new URL('frozen/statements.json', import.meta.url), 'utf8'),
);
const { payload, payloadType } = statements[0]!.envelope;

interface Loose {
  [key: string]: unknown;
  subject: [{ digest: Record<string, string> }];
  predicateType: string;
  predicate: Record<string, unknown> & { agent: Record<string, unknown> };
}

/** A real statement with a change in it, signed again. */
async function signed(key: DeviceKey, change: (statement: Loose) => void): Promise<Envelope> {
  const statement = JSON.parse(Buffer.from(payload, 'base64').toString());
  change(statement);
  return signEnvelope(key, payloadType, canonicalJson(statement));
}

test('a statement with a field that came later counts, and the field stays in it', async () => {
  const { key } = await generateKey();
  const finding = {
    ...{ severity: 'low', category: 'tests', path: null, line: null, summary: 'One more case.' },
    how_sure: 'very',
  };
  const envelope = await signed(key, ({ predicate }) => {
    predicate.hours = 2;
    predicate.agent.effort = 'high';
    predicate.findings = [finding];
  });
  const opened = await openAttestation(envelope, key.publicKey);
  assert.equal(opened?.predicate.verdict, 'pass');
  assert.deepEqual(opened?.predicate.findings, [finding]);
  assert.equal((opened?.predicate as unknown as Loose['predicate'])?.hours, 2);
  assert.equal(await openNewAttestation(envelope, key.publicKey), null, 'the board takes only what it knows');
  assert.equal(await openAttestation(envelope, (await generateKey()).key.publicKey), null);
});

test('nothing else about a statement is looser', async () => {
  const { key } = await generateKey();
  const changes: Record<string, (statement: Loose) => void> = {
    'a field beside the statement': (statement) => {
      statement.newer = 1;
    },
    'one more in what it is about': ({ subject }) => {
      subject[0].digest.sha1 = 'a'.repeat(40);
    },
    'another type': (statement) => {
      statement.predicateType = statement.predicateType.replace(/v1$/, 'v2');
    },
    'a new field and a wrong one': ({ predicate }) => {
      predicate.newer = 1;
      predicate.verdict = 'maybe';
    },
    'a new field and one that is missing': ({ predicate }) => {
      predicate.newer = 1;
      delete predicate.lease_id;
    },
    'a new field and a login in a known one': ({ predicate }) => {
      predicate.newer = 1;
      predicate.summary = `It has ghp_${'a1B2'.repeat(9)} in it.`;
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const envelope = await signed(key, change);
    assert.equal(await openAttestation(envelope, key.publicKey), null, name);
  }
});

const Inner = z.strictObject({ kind: z.enum(['a', 'b']) });
const Document = withLater(
  z
    .strictObject({ list: z.array(Inner), task: Inner, size: z.int() })
    .refine(({ list, size }) => list.length === size, 'the size is wrong'),
  ['', 'list'],
);
const task = { kind: 'a' };

test('fields that came later stay where they are, at every depth and only where they may stand', () => {
  const later = { list: [{ kind: 'a' }, { kind: 'b', more: { x: [1] } }], task, size: 2, more: 'text' };
  assert.deepEqual(Document.parse(later), later);
  assert.deepEqual(Document.parse({ list: [], task, size: 0 }), { list: [], task, size: 0 });
  const refused = Document.safeParse({ ...later, task: { kind: 'a', more: 1 } });
  assert.deepEqual(
    refused.error?.issues.map(({ path }) => path),
    [['task']],
  );
  assert.equal(Document.safeParse({ ...later, list: [{ kind: 'c', more: 1 }] }).success, false);
  assert.equal(
    Document.safeParse({ ...later, size: 3 }).success,
    false,
    'rules about several fields count too',
  );
  assert.equal(Document.safeParse(null).success, false);
});

test('what nobody here looked at can be named', () => {
  const Plain = z.strictObject({ list: z.array(Inner) });
  assert.deepEqual(laterFields(Plain, { list: [{ kind: 'a', more: 1 }], other: 2 }), [
    'list.0.more',
    'other',
  ]);
  assert.deepEqual(laterFields(Plain, { list: [{ kind: 'a' }] }), []);
});

test('a name that means something to JavaScript is no field', () => {
  const text = '{"list":[],"task":{"kind":"a"},"size":0,"__proto__":{"size":9}}';
  const { success, data } = Document.safeParse(JSON.parse(text));
  assert.ok(!success || Object.getPrototypeOf(data) === Object.prototype);
  assert.equal(({} as { size?: number }).size, undefined);
  for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
    const read = Document.parse({ list: [], task, size: 0, [name]: 'text' }) as Record<string, unknown>;
    assert.ok(Object.hasOwn(read, name), name);
  }
});

test('an entry that nobody can read does not hide the others', () => {
  const list = readable(Inner);
  assert.deepEqual(list.parse([{ kind: 'a' }, { kind: 'newer' }, null, { kind: 'b' }]), [
    { kind: 'a' },
    { kind: 'b' },
  ]);
  assert.equal(list.safeParse({ kind: 'a' }).success, false, 'it is still a list');
});
