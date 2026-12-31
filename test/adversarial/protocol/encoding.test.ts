import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Certificate,
  canonicalJson,
  type DeviceKey,
  deviceIdOf,
  digestOf,
  fromBase64,
  generateKey,
  openAttestation,
  openCertificate,
  openEnvelope,
  openRelease,
  signAttestation,
  signBytes,
  signCertificate,
  signRequest,
  toBase64,
  URI,
  utf8,
  verifyBytes,
  verifyRequest,
} from '@invitedhands/protocol';
import { BASE, digest, NOW, random, scene } from './fixtures.ts';

const { key } = await generateKey();
const stranger = (await generateKey()).key;
const s = await scene();
const predicate = s.attest('cora', 'correctness').predicate;

/** Signs arbitrary bytes as a DSSE payload, as a dishonest but enrolled client could. */
async function signRaw(bytes: Uint8Array, type: string = URI.payloadType, by: DeviceKey = key) {
  const head = utf8.encode(`DSSEv1 ${type.length} ${type} ${bytes.length} `);
  const signed = new Uint8Array(head.length + bytes.length);
  signed.set(head);
  signed.set(bytes, head.length);
  return {
    payloadType: type,
    payload: toBase64(bytes),
    signatures: [{ keyid: by.deviceId, sig: await signBytes(by, signed) }],
  };
}

test('fuzz: equal data has one digest and any changed value has another', async () => {
  const next = random(11);
  const make = (depth: number): unknown => {
    const kind = next(depth > 3 ? 4 : 6);
    if (kind === 0) return next(1000) - 500;
    if (kind === 1) return ['', 'é', 'e\u0301', '\u2028', '"\\', '\u0000', '😀'][next(7)];
    if (kind === 2) return next(2) === 0;
    if (kind === 3) return null;
    if (kind === 4) return Array.from({ length: next(4) }, () => make(depth + 1));
    return Object.fromEntries(
      Array.from({ length: next(5) }, () => [
        ['__proto__', 'a', 'B', 'é', '10', '9'][next(6)],
        make(depth + 1),
      ]),
    );
  };
  const shuffled = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(shuffled)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([name, item]) => [name, shuffled(item)]),
          )
        : value;
  for (let round = 0; round < 500; round++) {
    const value = make(0);
    const text = canonicalJson(value);
    assert.equal(canonicalJson(JSON.parse(text)), text, 'canonical text is a fixed point');
    assert.equal(canonicalJson(shuffled(value)), text, 'key order does not matter');
    assert.notEqual(await digestOf([value]), await digestOf([value, 0]));
  }
});

test('a key named __proto__ is part of the digest and cannot be hidden', () => {
  const visible = JSON.parse('{"a":1,"__proto__":{"b":2}}') as unknown;
  assert.equal(canonicalJson(visible), '{"__proto__":{"b":2},"a":1}');
  assert.throws(() => canonicalJson({ a: Number.MAX_SAFE_INTEGER + 1 }));
  assert.throws(() => canonicalJson(Array.from({ length: 40 }).reduce((inner) => [inner], [] as unknown)));
});

test('base64 has one accepted spelling per value', () => {
  for (const bad of ['QQ', 'QQ=', 'QR==', 'QQ==\n', ' QQ==', 'Q-_=', 'QQ===', '====']) {
    assert.throws(() => fromBase64(bad), bad);
  }
  assert.deepEqual(fromBase64('QQ=='), Uint8Array.of(65));
});

test('a statement with duplicate, reordered or spaced keys is treated as absent, and a new key changes nothing', async () => {
  const honest = await signAttestation(key, digest, predicate);
  assert.ok(await openAttestation(honest, key.publicKey), 'control');
  const text = new TextDecoder().decode(fromBase64(honest.payload));
  for (const variant of [
    ` ${text}`,
    text.replace('"verdict":"pass"', '"verdict":"fail","verdict":"pass"'),
    text.replace('"mode":"live"', '"note":1,"mode":"live"'),
    text.replace('"mode":"live"', '"mode":"\\u006cive"'),
    text.replace('"findings":[]', '"findings":[ ]'),
    text.replace('"_type"', '"__proto__":{"x":1},"_type"'),
    '[]',
    'null',
    '',
  ])
    assert.equal(await openAttestation(await signRaw(utf8.encode(variant)), key.publicKey), null);
  // A newer program may say more. Whoever does not know that word goes by all the others.
  const newer = text.replace('"mode":"live"', '"mode":"live","note":1');
  const opened = await openAttestation(await signRaw(utf8.encode(newer)), key.publicKey);
  const { note, ...known } = opened!.predicate as typeof predicate & { note?: number };
  assert.deepEqual([note, known], [1, predicate]);
  assert.equal(await openAttestation(honest, stranger.publicKey), null);
  assert.equal(await openAttestation({ ...honest, extra: 1 }, key.publicKey), null);
  const twice = { ...honest, signatures: [...honest.signatures, ...honest.signatures] };
  assert.equal(await openAttestation(twice, key.publicKey), null);
});

test('a signature made for one purpose is worthless for every other purpose', async () => {
  const certificate: Certificate = {
    schema: URI.certificate,
    repository: { owner: 'org', name: 'project' },
    issue: 7,
    submitter_login: 'dana',
    base_branch: 'main',
    baseline_commit: BASE,
    candidate_digest: digest,
    task_digest: digest,
    policy_digest: digest,
    evidence_digest: digest,
    recipe_digest: digest,
    files: [{ path: 'a', op: 'delete', after: null }],
    issued_at: 1,
  };
  const signed = await signCertificate(key, certificate);
  assert.ok(await openCertificate(signed, key.publicKey), 'control');
  assert.equal(await openRelease(signed, key.publicKey, NOW), null);
  assert.equal(await openAttestation(signed, key.publicKey), null);
  for (const payloadType of [URI.payloadType, 'application/vnd.invitedhands.release+json'])
    assert.equal(await openEnvelope({ ...signed, payloadType }, payloadType, key.publicKey), null);
  const url = new URL('https://coord.example/v1/x');
  const request = new Headers(await signRequest(key, 'POST', url, '{}', NOW));
  const sig = /:(.+):/.exec(request.get('signature')!)![1]!;
  const borrowed = { ...signed, signatures: [{ keyid: key.deviceId, sig }] };
  assert.equal(await openCertificate(borrowed, key.publicKey), null);
});

test('no other algorithm, label, component list or duplicated header is accepted on requests', async () => {
  const url = new URL('https://coord.example/v1/x?a=1');
  const good = await signRequest(key, 'POST', url, '{}', NOW);
  const verify = (change: Record<string, string>, at = NOW) =>
    verifyRequest(
      { method: 'POST', url, headers: new Headers({ ...good, ...change }), body: utf8.encode('{}') },
      key.publicKey,
      at,
    );
  assert.ok(await verify({}), 'control');
  const input = good['signature-input']!;
  const signature = good.signature!;
  const attacks: Record<string, string>[] = [
    { 'signature-input': input.replace('ed25519', 'hmac-sha256') },
    { 'signature-input': input.replace(';alg="ed25519"', '') },
    { 'signature-input': input.replace(' "content-digest"', '') },
    { 'signature-input': input.replaceAll('sig1', 'sig2') },
    { 'signature-input': `${input}, ${input}` },
    { 'signature-input': `${input};expires=9999999999` },
    { 'signature-input': input.replace(/created=\d+/, 'created=1800000001') },
    { 'signature-input': input.replace(/nonce="[^"]+"/, 'nonce="AAAAAAAAAAAAAAAAAAAAAA"') },
    { signature: `${signature}, ${signature}` },
    { signature: signature.toUpperCase() },
    { 'content-digest': good['content-digest']!.replace('sha-256', 'sha-512') },
    { 'content-digest': `${good['content-digest']}, ${good['content-digest']}` },
  ];
  for (const attack of attacks) assert.equal(await verify(attack), null, JSON.stringify(attack));
  assert.ok(await verify({}, NOW + 120_000), 'edge of the window');
  assert.equal(await verify({}, NOW + 121_000), null);
});

test('fuzz: flipping any single bit breaks an envelope', async () => {
  const honest = await signAttestation(key, digest, predicate);
  const bytes = fromBase64(honest.payload);
  const next = random(5);
  for (let round = 0; round < 200; round++) {
    const altered = bytes.slice();
    altered[next(altered.length)]! ^= 1 << next(8);
    assert.equal(await openAttestation({ ...honest, payload: toBase64(altered) }, key.publicKey), null);
  }
  assert.equal(await verifyBytes(key.publicKey, bytes, 'not base64'), false);
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('public keys that make one signature valid for every message are refused', async () => {
  // Points of order 1, 2, 4 and 8, plus non-canonical spellings. On workerd 1.20261217 the first one accepted a
  // single fixed signature for 64 of 64 different messages (docs/security/findings.md has the script).
  const weak = [
    `01${'00'.repeat(31)}`,
    `ec${'ff'.repeat(30)}7f`,
    '00'.repeat(32),
    `${'00'.repeat(31)}80`,
    '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
    '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
    'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
    'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
    `ee${'ff'.repeat(30)}7f`,
  ];
  for (const hex of weak) {
    await assert.rejects(deviceIdOf(toBase64(Uint8Array.from(Buffer.from(hex, 'hex')))), hex);
  }
});

test('a request signed with one key cannot name another device', async () => {
  const url = new URL('https://coord.example/v1/enroll');
  const headers = await signRequest({ ...key, deviceId: stranger.deviceId }, 'POST', url, '{}', NOW);
  const request = { method: 'POST', url, headers: new Headers(headers), body: utf8.encode('{}') };
  assert.equal(await verifyRequest(request, key.publicKey, NOW), null);
});

test('a signed but unreadable statement is absent, not a crash, and signed bytes are returned unchanged', async () => {
  const text = new TextDecoder().decode(fromBase64((await signAttestation(key, digest, predicate)).payload));
  const surrogate = text.replace('"model":"m"', '"model":"\\ud800"');
  assert.equal(await openAttestation(await signRaw(Uint8Array.of(0xff, 0xfe)), key.publicKey), null);
  assert.equal(await openAttestation(await signRaw(utf8.encode(surrogate)), key.publicKey), null);
  const marked = await openEnvelope(await signRaw(utf8.encode('\ufeff{}')), URI.payloadType, key.publicKey);
  assert.notEqual(marked, '{}');
});
