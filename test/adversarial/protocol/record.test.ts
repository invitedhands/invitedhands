import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  canonicalJson,
  type DeviceKey,
  digestOf,
  type Envelope,
  generateKey,
  signEnvelope,
} from '../../../packages/protocol/src/index.ts';
import {
  type BoardKeys,
  everythingOf,
  follow,
  groupDigest,
  groupOf,
  type KeptLine,
  leafOf,
  MOST_BYTES_A_YEAR,
  nextLine,
  openLine,
  openReceipt,
  proveEntry,
  RECORD_GROUPS,
  type Receipt,
  recordDay,
  signLine,
  signReceipt,
  standsIn,
} from '../../../packages/protocol/src/record.ts';

/**
 * The public record against a board that cheats, a thief with an old key, and a disk that breaks. Every key is made for
 * the test and thrown away.
 */

const DAY = 86_400_000;
const NOW = Date.parse('2027-02-03T12:00:00Z');
const random = (): string => randomBytes(32).toString('hex');
const newKey = async (): Promise<DeviceKey> => (await generateKey()).key;
const read = (lines: readonly KeptLine[]): Envelope[] => lines.map(({ envelope }) => envelope);
/** Where an old key ends, in the form that `BoardKeys` wants. */
const until = ({ number, digest }: KeptLine): Pick<BoardKeys[number], 'last'> => ({
  last: { number, digest },
});

/** Lines with days that nobody can tell from others. The first day is 30 January 2027. */
async function more(key: DeviceKey, days: number, after: readonly KeptLine[] = []): Promise<KeptLine[]> {
  const lines = [...after];
  for (let made = 0; made < days; made++) {
    const last = lines.at(-1) ?? null;
    const day = last ? recordDay(Date.parse(last.line.day) + DAY) : '2027-01-30';
    lines.push(await signLine(key, nextLine(last, day, await digestOf(random()))));
  }
  return lines;
}

test('a board that changed a day cannot say that only a line is missing', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await more(board, 4);
  const changed = await more(board, 2, real.slice(0, 3));
  // Its new line 4 stands nowhere, and line 5 names it.
  const found = await follow(real, [...read(real.slice(0, 3)), changed[4]!.envelope], keys, NOW);
  assert.ok(
    'proof' in found,
    `both lines are signed and contradict each other, but it says "${found.state}"`,
  );
});

test('a board cannot tell two stories by writing them in a newer form', async () => {
  const board = await newKey();
  const real = await more(board, 4);
  const newer = async (): Promise<Envelope> => {
    const line = { form: 2, number: 5, day: '2027-02-03', before: real[3]!.digest, everything: random() };
    return signEnvelope(board, real[0]!.envelope.payloadType, canonicalJson(line));
  };
  const found = await follow(real, [await newer(), await newer()], [{ key: board.publicKey }], NOW);
  assert.ok('proof' in found, `it says "${found.state}"`);
});

test('a new key ends the stop of a computer that has read a line of the thief', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const real = await more(old, 3);
  const thief = await more(old, 1, real);
  const after = await more(now, 2, real);
  const keys = [{ key: old.publicKey, ...until(real[2]!) }, { key: now.publicKey }];
  const found = await follow(thief, read(after), keys, NOW);
  assert.notEqual(found.state, 'two_lines');
});

test('whoever stole the old key cannot stop anybody after the new one has come', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const all = await more(now, 2, await more(old, 3));
  const keys = [{ key: old.publicKey, ...until(all[2]!) }, { key: now.publicKey }];
  assert.equal((await follow(all, read(all), keys, NOW)).state, 'fits', 'control');
  const thief = await more(old, 2);
  assert.notEqual((await follow(all, [thief[1]!.envelope], keys, NOW)).state, 'two_lines');
});

test('one wrong letter in the own file accuses nobody', async () => {
  const board = await newKey();
  const real = await more(board, 3);
  const damaged = real.with(1, { ...real[1]!, digest: await digestOf('a broken disk') });
  const found = await follow(damaged, read(real), [{ key: board.publicKey }], NOW);
  assert.notEqual(found.state, 'two_lines');
});

test('a receipt for a day that never comes is no receipt', async () => {
  const [board, reviewer] = [await newKey(), await newKey()];
  const objection = await signEnvelope(reviewer, 'text/plain', 'an objection');
  const received = async (received_at: number): Promise<Receipt | null> => {
    const receipt = { form: 1 as const, of: await digestOf(objection), nonce: random(), received_at };
    return openReceipt(await signReceipt(board, receipt), board.publicKey, objection, NOW);
  };
  assert.ok(await received(NOW - 1000), 'control');
  assert.equal(await received(NOW + 400 * DAY), null);
});

test('a line for a day that has not come yet is not followed', async () => {
  const board = await newKey();
  const ahead = await more(board, 30);
  const found = await follow([], read(ahead), [{ key: board.publicKey }], NOW);
  assert.ok('lines' in found);
  assert.ok(found.lines.length <= 6, `${found.lines.length} lines, and only 4 of the days are over`);
});

test('nobody reads that lines were set aside when only GitHub cannot be read', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const all = await more(now, 1, await more(old, 3));
  const keys = [{ key: old.publicKey, ...until(all[2]!) }, { key: now.publicKey }];
  // This computer was off since line 2, and has the new version of the program now.
  const found = await follow(all.slice(0, 2), [], keys, NOW);
  assert.ok(found.state === 'unclear', 'control');
  assert.equal(found.set_aside, 0);
});

test('nobody reads that lines were set aside when one line in between cannot be read', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const all = await more(now, 1, await more(old, 4));
  const keys = [{ key: old.publicKey, ...until(all[3]!) }, { key: now.publicKey }];
  // Line 3 is missing in what was read, and this computer was off since line 2.
  const found = await follow(all.slice(0, 2), read([all[0]!, all[3]!, all[4]!]), keys, NOW);
  assert.ok(found.state === 'unclear', 'control');
  assert.equal(found.set_aside, 0);
});

test('a kept last line that is not the named one is set aside, also when nothing can be read', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const real = await more(old, 3);
  const other = await more(old, 3);
  const keys = [{ key: old.publicKey, ...until(other[2]!) }, { key: now.publicKey }];
  const found = await follow(real, [], keys, NOW);
  assert.ok('set_aside' in found);
  assert.equal(found.set_aside, 1);
});

test('a version of our program that names another past does not get by quietly', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const real = await more(old, 3);
  const other = await more(now, 1, await more(old, 3));
  const keys = [{ key: old.publicKey, ...until(other[2]!) }, { key: now.publicKey }];
  const found = await follow(real, read(other), keys, NOW);
  assert.ok('set_aside' in found);
  assert.equal(found.set_aside, 3);
});

test('nobody is told that an entry stands in a day when it does not, whatever the board sends', async () => {
  const board = await newKey();
  const secret = random();
  const some = async () => ({ nonce: random(), of: await digestOf(random()) });
  const entries = await Promise.all(Array.from({ length: 200 }, some));
  const leaves = await Promise.all(entries.map(leafOf));
  const inGroup = (group: number): string[] => leaves.filter((leaf) => groupOf(leaf) === group);
  const all = await Promise.all(
    Array.from({ length: RECORD_GROUPS }, (_, group) => groupDigest(secret, group, inGroup(group))),
  );
  const { line } = await signLine(board, nextLine(null, '2027-01-30', await everythingOf(all)));
  const there = await proveEntry(secret, leaves[0]!, { leaves: inGroup(groupOf(leaves[0]!)), groups: all });
  assert.equal(await standsIn(line, entries[0]!, there), true, 'control');

  // The one who was left out asks. The board tries everything that it can work out.
  const missing = await some();
  const leaf = await leafOf(missing);
  const group = groupOf(leaf);
  const mine = await proveEntry(secret, leaf, { leaves: [...inGroup(group), leaf], groups: all });
  const put = all.with(group, await groupDigest(secret, group, [...inGroup(group), leaf]));
  for (const answer of [
    mine,
    { ...mine, groups: put },
    { ...mine, groups: [...all, put[group]!] },
    { ...mine, groups: [...put, ...all] },
    { ...mine, leaves: [leaf] },
    { ...there, leaves: [...there.leaves, leaf] },
    { ...mine, groups: [] },
  ])
    assert.equal(await standsIn(line, missing, answer), false);
  // Another number or another statement of the same person is not in it either.
  assert.equal(await standsIn(line, { ...entries[0]!, nonce: null }, there), false);
  assert.equal(await standsIn(line, { ...entries[0]!, of: missing.of }, there), false);
});

test('without its number an entry says about nobody that it is theirs', async () => {
  const of = await digestOf('a review that everybody can read');
  const kept = await leafOf({ nonce: random(), of });
  const guesses = [null, '', '0'.repeat(64), of.slice(7)];
  for (const nonce of guesses) assert.notEqual(await leafOf({ nonce, of }), kept);
});

test('a year of the longest lines still fits into its file', async () => {
  const board = await newKey();
  const { everything, ...stays } = nextLine(null, '2027-01-01', await digestOf('x'));
  const { payloadType } = (await signLine(board, { ...stays, everything })).envelope;
  let longest = 0;
  for (let size = 0; size < 3000; size += 50) {
    const text = canonicalJson({ ...stays, form: 2, more: 'x'.repeat(size) });
    const envelope = await signEnvelope(board, payloadType, text);
    if (await openLine(envelope, board.publicKey)) longest = JSON.stringify(envelope).length + 1;
  }
  assert.ok(longest > 400, 'control');
  assert.ok(longest * 366 <= MOST_BYTES_A_YEAR, `${longest} bytes, and there is room for 1432`);
});
