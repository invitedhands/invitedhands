import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalJson,
  type DeviceKey,
  type Envelope,
  generateKey,
  signEnvelope,
} from '@invitedhands/protocol';
import {
  END_TYPE,
  type EndLine,
  MOST_LINES,
  nextVersion,
  readLines,
  toKeep,
  VERSION_TYPE,
  type VersionLine,
  WAIT_DAYS,
} from '../../src/program/lines.ts';

/** The signed lines about our own versions, with keys that are made here and thrown away. */

const [daily, paper, thief] = (await Promise.all([1, 2, 3].map(() => generateKey()))).map(
  ({ key }) => key,
) as [DeviceKey, DeviceKey, DeviceKey];
const keys = { daily: daily.publicKey, paper: paper.publicKey };
const version = (number: string, more: Partial<VersionLine> = {}): VersionLine => ({
  ...{ form: 1, version: number, commit: 'c'.repeat(40), node: '24.24.0' },
  ...{ source: `sha256:${'1'.repeat(64)}`, package: `sha256:${'2'.repeat(64)}`, ...more },
});
const sign = (content: unknown, key = daily, type = VERSION_TYPE): Promise<Envelope> =>
  signEnvelope(key, type, canonicalJson(content));
const end = (line: Partial<EndLine>, key = daily): Promise<Envelope> =>
  sign({ ended_versions: [], ended_keys: [], ...line }, key, END_TYPE);

test('only our two keys name a version, and everything else is passed over', async () => {
  const good = await sign(version('1.5.0'));
  const list = [
    good,
    await sign(version('1.6.0'), paper),
    await sign(version('1.7.0'), thief),
    { ...(await sign(version('1.8.0'), thief)), signatures: good.signatures },
    // A valid signature under another kind of line.
    { ...(await sign(version('1.9.0'), daily, END_TYPE)), payloadType: VERSION_TYPE },
    // Not in the one spelling that is signed.
    await signEnvelope(daily, VERSION_TYPE, JSON.stringify(version('2.0.0'), null, 1)),
    ...[null, 7, 'x', [], {}, { payloadType: VERSION_TYPE, payload: '!', signatures: [] }],
    { payloadType: VERSION_TYPE, payload: '!', signatures: [{ keyid: 'x', sig: 'x' }] },
  ];
  const known = await readLines(list, keys);
  assert.deepEqual([...known.versions.keys()].sort(), ['1.5.0', '1.6.0']);
  assert.deepEqual([known.valid.length, known.has_newer_form, known.twice.size], [2, false, 0]);
  // A copy of the same line says nothing new.
  assert.equal((await readLines([good, good], keys)).twice.size, 0);
});

test('two different lines for one version count as none, whichever comes first', async () => {
  const both = [
    await sign(version('1.5.0')),
    await sign(version('1.5.0', { commit: 'd'.repeat(40) }), paper),
    await sign(version('1.5.0')),
  ];
  for (const list of [both, both.toReversed()]) {
    const known = await readLines(list, keys);
    assert.deepEqual([[...known.twice], known.versions.size], [['1.5.0'], 0]);
    assert.equal(known.valid.length, 2, 'the proof is kept');
  }
});

test('each key can end a version, and only the one on paper can end the other key', async () => {
  const [old, next] = [await sign(version('1.5.0')), await sign(version('1.6.0'), paper)];
  const ended = await readLines([old, await end({ ended_versions: ['1.4.0', '1.5.0'] })], keys);
  assert.deepEqual([...ended.ended].sort(), ['1.4.0', '1.5.0']);

  const stolen = await readLines([old, next, await end({ ended_keys: [keys.daily] }, paper)], keys);
  assert.deepEqual([...stolen.versions.keys()], ['1.6.0']);
  // The thief with the usual key cannot end the one on paper, and nothing that they end counts afterwards.
  const both = [old, next, await end({ ended_keys: [keys.paper], ended_versions: ['1.6.0'] })];
  assert.deepEqual([...(await readLines(both, keys)).versions.keys()].sort(), ['1.5.0', '1.6.0']);
  const over = await readLines([...both, await end({ ended_keys: [keys.daily] }, paper)], keys);
  assert.deepEqual([[...over.versions.keys()], over.ended.size], [['1.6.0'], 0]);
  assert.equal((await readLines([await end({ ended_versions: ['1.5.0'] }, thief)], keys)).ended.size, 0);
});

test('when not all lines can be kept, nobody pushes out an end, or what was known before', async () => {
  const many = await Promise.all(
    Array.from({ length: MOST_LINES }, (_, at) => sign(version(`2.${at}.0`, { commit: 'e'.repeat(40) }))),
  );
  const before = [await sign(version('1.3.0')), await sign(version('1.6.0'))];
  const ends = [await end({ ended_versions: ['1.5.0'] }), await end({ ended_keys: ['x'] }, paper)];
  const byPaper = await sign(version('1.7.0'), paper);
  const { kept, is_full } = toKeep(await readLines([...before, ...many, ...ends, byPaper], keys), '1.4.0');
  const names = kept.map(({ names }) => (typeof names === 'object' ? names?.version : names));
  assert.deepEqual([kept.length, is_full], [MOST_LINES, true]);
  assert.deepEqual(names.slice(0, 5), [undefined, undefined, '1.7.0', '1.6.0', '2.0.0']);
  assert.deepEqual(kept[0]!.envelope, ends[1], 'the key on paper comes first');

  // Many old versions are no reason to worry. They go when there is no more room.
  const old = await readLines([...many, ...before], keys);
  const later = toKeep(old, '3.0.0');
  assert.deepEqual([later.kept.length, later.is_full], [MOST_LINES, false]);
  assert.equal(toKeep(await readLines(before, keys), '1.4.0').kept.length, 2);
});

test('a line counts once, whoever signed it, and has a name for all that it says', async () => {
  const line = version('1.5.0');
  const both = [await sign(line), await sign(line, paper), await sign(line)];
  const { valid, ids } = await readLines(both, keys);
  assert.deepEqual(
    valid.map(({ envelope }) => envelope),
    [both[1]],
  );
  const other = await readLines([await sign({ ...line, commit: 'd'.repeat(40) })], keys);
  assert.match(ids.get('1.5.0')!, /^sha256:/);
  assert.notEqual(ids.get('1.5.0'), other.ids.get('1.5.0'));
});

test('a newer form of the line is noticed only when it is signed', async () => {
  const newer = { ...version('2.0.0'), form: 2, something: 'new' };
  assert.equal((await readLines([await sign(newer)], keys)).has_newer_form, true);
  assert.equal((await readLines([await sign(newer, thief)], keys)).has_newer_form, false);
  const odd = [{ form: 1 }, { ...version('2.0.0'), more: 1 }, version('2.0'), null, 'x'];
  const known = await readLines(await Promise.all(odd.map((content) => sign(content))), keys);
  assert.deepEqual([known.versions.size, known.has_newer_form], [0, false]);
});

test('a version waits seven days from the moment when this computer saw it', async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 1000 * DAY;
  const known = {
    versions: new Map(['1.4.0', '1.5.0', '1.6.0', '1.10.0'].map((one) => [one, version(one)])),
    ended: new Set<string>(),
  };
  const next = (seen: Record<string, number>, ended: string[] = [], current = '1.4.0') =>
    nextVersion({ ...known, ended: new Set(ended) }, current, (one) => seen[one] ?? null, now);
  const names = (found: ReturnType<typeof next>) =>
    found.kind === 'ready' ? found.lines.map((l) => l.version) : found;
  const long = now - WAIT_DAYS * DAY;
  assert.deepEqual(next({}), { kind: 'waits', version: '1.10.0', until: now + WAIT_DAYS * DAY });
  assert.deepEqual(next({ '1.5.0': long + 1 }), { kind: 'waits', version: '1.5.0', until: now + 1 });
  // A newer one that has just arrived does not hold up the one before it.
  assert.deepEqual(names(next({ '1.5.0': long })), ['1.5.0']);
  assert.deepEqual(names(next({ '1.5.0': 0, '1.6.0': 0, '1.10.0': 0 })), ['1.10.0', '1.6.0', '1.5.0']);
  assert.deepEqual(names(next({ '1.5.0': 0, '1.6.0': 0, '1.10.0': 0 }, ['1.10.0', '1.5.0'])), ['1.6.0']);
  assert.deepEqual(next({ '1.5.0': 0 }, [], '1.10.0'), { kind: 'none' });
});
