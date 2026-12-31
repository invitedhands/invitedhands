import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  canonicalJson,
  commitMessage,
  type DeviceKey,
  digestOf,
  type Envelope,
  generateKey,
  namedRecord,
  signEnvelope,
} from '../src/index.ts';
import {
  type EntryProof,
  everythingOf,
  follow,
  groupDigest,
  groupOf,
  hasStopped,
  type KeptLine,
  leafOf,
  linesIn,
  MOST_BYTES_A_YEAR,
  nextLine,
  openReceipt,
  proveEntry,
  RECORD_GROUPS,
  type RecordEntry,
  type RecordLine,
  recordDay,
  recordFile,
  signLine,
  signReceipt,
  standsIn,
} from '../src/record.ts';

const NOW = Date.parse('2027-02-04T12:00:00Z');
const random = (): string => randomBytes(32).toString('hex');
const some = async (): Promise<RecordEntry> => ({ nonce: random(), of: await digestOf(random()) });
const digestOfNothing = await digestOf(null);
const newKey = async (): Promise<DeviceKey> => (await generateKey()).key;

/** One day as the board works it out. */
async function dayOf(entries: readonly RecordEntry[]): Promise<{
  everything: string;
  prove: (entry: RecordEntry) => Promise<EntryProof>;
}> {
  const secret = random();
  const sorted: string[][] = Array.from({ length: RECORD_GROUPS }, () => []);
  for (const entry of entries) {
    const leaf = await leafOf(entry);
    sorted[groupOf(leaf)]!.push(leaf);
  }
  const groups = await Promise.all(sorted.map((leaves, group) => groupDigest(secret, group, leaves)));
  const prove = async (entry: RecordEntry): Promise<EntryProof> => {
    const leaf = await leafOf(entry);
    return proveEntry(secret, leaf, { leaves: sorted[groupOf(leaf)]!, groups });
  };
  return { everything: await everythingOf(groups), prove };
}

async function recordOf(key: DeviceKey, days: number, after: readonly KeptLine[] = []): Promise<KeptLine[]> {
  const lines = [...after];
  for (let made = 0; made < days; made++) {
    const last = lines.at(-1) ?? null;
    const day = last ? recordDay(Date.parse(last.line.day) + 86_400_000) : '2027-01-30';
    lines.push(await signLine(key, nextLine(last, day, (await dayOf([])).everything)));
  }
  return lines;
}
const read = (lines: readonly KeptLine[]): Envelope[] => lines.map(({ envelope }) => envelope);
const numbers = (lines: readonly KeptLine[]): number[] => lines.map(({ number }) => number);

test('whoever keeps the record goes on from what they have, over the end of a month', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const all = await recordOf(board, 5);
  assert.deepEqual(
    all.map(({ line }) => line.day),
    ['2027-01-30', '2027-01-31', '2027-02-01', '2027-02-02', '2027-02-03'],
  );
  const first = await follow([], read(all.slice(0, 2)), keys, NOW);
  assert.ok(first.state === 'fits');
  const then = await follow(first.lines, read(all).reverse(), keys, NOW);
  assert.ok(then.state === 'fits');
  assert.deepEqual(then.lines, all);
  // Nothing new, or a file that is gone, is no reason for anything.
  assert.equal((await follow(all, [], keys, NOW)).state, 'fits');
});

test('two different lines with one number are a proof that everybody can check', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 4);
  const other = await recordOf(board, 2, real.slice(0, 2));
  const found = await follow(real, read(other), keys, NOW);
  assert.ok(found.state === 'two_lines');
  assert.deepEqual(found.proof, [real[2]!.envelope, other[2]!.envelope]);
  // Somebody else sees it with nothing but these two.
  assert.equal((await follow([], found.proof, keys, NOW)).state, 'two_lines');
});

test('a false line of a stranger, a damaged one and one that is missing stop nobody', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 4);
  const strange = await recordOf(await newKey(), 4);
  const bent = { ...real[3]!.envelope, payload: strange[3]!.envelope.payload };
  for (const nonsense of [...read(strange), bent, null, 7, {}, { ...real[3]!.envelope, more: 1 }]) {
    const found = await follow(real.slice(0, 3), [nonsense], keys, NOW);
    assert.ok(found.state === 'fits');
    assert.deepEqual(numbers(found.lines), [1, 2, 3]);
  }
  const gap = await follow(real.slice(0, 2), [real[3]!.envelope], keys, NOW);
  assert.ok(gap.state === 'unclear' && gap.why === 'missing');
  assert.deepEqual(numbers(gap.lines), [1, 2]);
});

test('a day that the board left out, and one that has not come yet, are said as what they are', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 2);
  assert.throws(() => nextLine(real[1]!, '2027-02-02', digestOfNothing), /2027-02-01/);
  const right = nextLine(real[1]!, '2027-02-01', digestOfNothing);
  const { envelope } = await signLine(board, { ...right, day: '2027-02-02' });
  const found = await follow(real, [envelope], keys, NOW);
  assert.ok(found.state === 'unclear' && found.why === 'day_left_out');
  assert.deepEqual(numbers(found.lines), [1, 2]);

  const ahead = await follow([], read(await recordOf(board, 30)), keys, NOW);
  assert.ok(ahead.state === 'unclear' && ahead.why === 'ahead_of_time');
  assert.equal(ahead.lines.at(-1)?.line.day, '2027-02-04');
  const late = await signLine(board, { ...right, number: 1 });
  const alone = await follow([], [late.envelope], keys, NOW);
  assert.ok(alone.state === 'unclear' && alone.why === 'missing');
});

test('a board that jumps ahead in its numbers cannot sign the same day again', async () => {
  const key = await newKey();
  const lines = await recordOf(key, 2);
  const after = async (number: number): Promise<KeptLine> => {
    const last = lines.at(-1)!;
    const line = nextLine(last, '2027-02-01', (await dayOf([await some()])).everything);
    return signLine(key, { ...line, number });
  };
  const [jumped, again] = [await after(1000), await after(2000)];
  const alone = await follow(lines, read([jumped]), [{ key: key.publicKey }], NOW);
  assert.equal(alone.state, 'unclear', 'control: one of them alone can be a mistake');
  const both = await follow([...lines, jumped], read([again]), [{ key: key.publicKey }], NOW);
  assert.equal(both.state, 'two_lines');
});

test('the longest line has room, and a year of them fits into one file', async () => {
  const digest = await digestOf('x');
  const line = {
    form: 1,
    number: 99_999_999,
    day: '2027-12-31',
    before: digest,
    everything: digest,
  } as const;
  const { envelope, ...kept } = await signLine(await newKey(), line);
  assert.ok(envelope.payload.length * 3 < 1100);
  assert.ok(JSON.stringify({ ...envelope, payload: 'x'.repeat(1100) }).length * 366 < MOST_BYTES_A_YEAR);
  assert.equal(kept.number, line.number);
});

test('a line that names another one before it is as good as two lines with one number', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 4);
  const other = await recordOf(board, 2, real.slice(0, 3));
  const found = await follow(real, [other[4]!.envelope], keys, NOW);
  assert.ok(found.state === 'two_lines');
  assert.deepEqual(found.proof, [real[3]!.envelope, other[4]!.envelope]);
  assert.equal((await follow([], found.proof, keys, NOW)).state, 'two_lines');
});

test('the own file is never believed, only what the board signed in it', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 4);
  const false_ = { ...real[1]!, digest: digestOfNothing, number: 7 };
  const again = await follow(real.with(1, false_), read(real), keys, NOW);
  assert.ok(again.state === 'fits');
  assert.deepEqual(again.lines, real);
  // What cannot be read any more is missing, and nobody forgets quietly that there was something.
  const { envelope } = real[3]!;
  const broken = { ...real[3]!, envelope: { ...envelope, payload: `AAAA${envelope.payload.slice(4)}` } };
  const lost = await follow(real.with(3, broken), [], keys, NOW);
  assert.ok(lost.state === 'unclear' && lost.why === 'missing');
  assert.equal((await follow(real.with(3, broken), read(real), keys, NOW)).state, 'fits');
});

test('after a new key the old one counts only for the lines that lead to its last one', async () => {
  const [old, now] = [await newKey(), await newKey()];
  const before = await recordOf(old, 3);
  const all = await recordOf(now, 2, before);
  const { number, digest } = before[2]!;
  const keys = [{ key: old.publicKey, last: { number, digest } }, { key: now.publicKey }];
  const found = await follow([], read(all), keys, NOW);
  assert.ok(found.state === 'fits');
  assert.deepEqual(found.lines, all);

  // Whoever stole the old key goes on with it, or writes an old line anew.
  for (const stolen of [await recordOf(old, 2, before), await recordOf(old, 3)]) {
    const same = await follow(all, read(stolen), keys, NOW);
    assert.ok(same.state === 'fits');
    assert.deepEqual(same.lines, all);
    // A computer that kept such lines goes back to the real ones, and says how many it set aside.
    const back = await follow(stolen, read(all), keys, NOW);
    assert.ok(back.state === 'fits');
    assert.deepEqual(back.lines, all);
    assert.equal(
      back.set_aside,
      stolen.filter((line) => !all.some((one) => one.digest === line.digest)).length,
    );
  }
  // The new key cannot write anew what was before it, and it has to go on from there.
  const anew = await follow([], read(await recordOf(now, 3)), keys, NOW);
  assert.ok(anew.state === 'unclear' && anew.why === 'missing' && anew.lines.length === 0);
  const elsewhere = await signLine(now, { ...all[3]!.line, before: digestOfNothing } as RecordLine);
  assert.equal((await follow(before, [elsewhere.envelope], keys, NOW)).state, 'two_lines');
  // An end that names a number and another line's fingerprint is a mistake of ours, and nothing counts because of it.
  const mistaken = [{ key: old.publicKey, last: { number: 2, digest } }, { key: now.publicKey }];
  assert.equal((await follow(before, [], mistaken, NOW)).state, 'unclear');
  // Without the last line of the old key nobody knows what counts.
  assert.equal((await follow(before.slice(0, 2), [], keys, NOW)).state, 'unclear');
});

test('a line of a newer form is followed like any other, and only its day cannot be read', async () => {
  const board = await newKey();
  const keys = [{ key: board.publicKey }];
  const real = await recordOf(board, 2);
  const newer = async (said: string): Promise<Envelope> => {
    const line = { form: 2, number: 3, day: '2027-02-01', before: real[1]!.digest, said };
    return signEnvelope(board, real[0]!.envelope.payloadType, canonicalJson(line));
  };
  const one = await newer('one');
  const found = await follow(real, [one], keys, NOW);
  assert.ok(found.state === 'fits' && found.lines.length === 3);
  const entry = await some();
  assert.equal(await standsIn(found.lines[2]!.line, entry, await (await dayOf([entry])).prove(entry)), null);
  assert.equal((await follow(real, [one, await newer('two')], keys, NOW)).state, 'two_lines');
});

test('an entry is found in the line of its day, and one that was left out is not', async () => {
  const board = await newKey();
  const entries = await Promise.all(Array.from({ length: 300 }, some));
  const day = await dayOf(entries);
  const { line } = await signLine(board, nextLine(null, '2027-01-30', day.everything));
  for (const entry of entries.slice(0, 20)) {
    const proof = await day.prove(entry);
    assert.equal(await standsIn(line, entry, proof), true);
    assert.equal(await standsIn(line, { ...entry, nonce: random() }, proof), false);
    const other = await some();
    const forged = { ...proof, leaves: [...proof.leaves, await leafOf(other)].sort() };
    assert.equal(await standsIn(line, other, forged), false);
    const groups = proof.groups.with(groupOf(await leafOf(entry)), await digestOf('another'));
    assert.equal(await standsIn(line, entry, { ...proof, groups }), false);
  }
  const missing = await some();
  assert.equal(await standsIn(line, missing, await day.prove(missing)), false);
  // The board can work out another day afterwards in which the entry stands. The line of that day is signed already.
  const madeUp = await dayOf([...entries, missing]);
  assert.equal(await standsIn(line, missing, await madeUp.prove(missing)), false);
});

test('a day with nothing looks like any other, for everybody and for whoever proves an entry', async () => {
  const [empty, again] = [await dayOf([]), await dayOf([])];
  assert.notEqual(empty.everything, again.everything);
  const entry = await some();
  const { groups } = await (await dayOf([entry])).prove(entry);
  // An empty group cannot be told from a full one, so nobody can count what happened.
  assert.equal(new Set(groups).size, RECORD_GROUPS);
});

test('the same entry twice counts once, and the order in which things arrived does not show', async () => {
  const secret = random();
  const leaves = await Promise.all([some(), some(), some()].map(async (entry) => leafOf(await entry)));
  const one = await groupDigest(secret, 5, leaves);
  assert.equal(await groupDigest(secret, 5, [...leaves.toReversed(), leaves[0]!]), one);
  assert.notEqual(await groupDigest(secret, 6, leaves), one);
});

test('a receipt counts only for what was handed in, and only from the board', async () => {
  const [board, volunteer] = [await newKey(), await newKey()];
  const handedIn = await signEnvelope(volunteer, 'text/plain', 'a review');
  const receipt = { form: 1 as const, of: await digestOf(handedIn), nonce: random(), received_at: NOW };
  const open = (given: Envelope, about = handedIn, now = NOW) =>
    openReceipt(given, board.publicKey, about, now);
  const signed = await signReceipt(board, receipt);
  assert.deepEqual(await open(signed), receipt);
  const another = await signEnvelope(volunteer, 'text/plain', 'another review');
  assert.equal(await open(signed, another), null);
  assert.equal(await open(await signReceipt(volunteer, receipt)), null);
  // With a day that never comes nobody would miss the entry.
  for (const days of [-2, 2, 40_000])
    assert.equal(await open(signed, handedIn, NOW + days * 86_400_000), null);
});

test('the files hold a year each, and a line that nobody can read hides no other', async () => {
  const board = await newKey();
  const all = await recordOf(board, 2);
  assert.equal(recordFile('2027-12-31'), '2027.jsonl');
  const text = `${read(all)
    .map((one) => JSON.stringify(one))
    .join('\n{broken\n')}\n\n`;
  assert.deepEqual(linesIn(text), read(all));
  // Ten years are a few megabytes, and one year stays far below the limit.
  assert.ok(JSON.stringify(read(all)[1]).length * 366 < 512 * 1024 * 0.6);
});

test('the record has stopped when three days are missing, and not in the hours after midnight', async () => {
  const [last] = await recordOf(await newKey(), 1);
  assert.equal(hasStopped(last!, Date.parse('2027-02-03T23:59:00Z')), false);
  assert.equal(hasStopped(last!, Date.parse('2027-02-04T00:01:00Z')), true);
});

test('a commit can name the newest line, and one that names none reads as before', async () => {
  const [a, b] = [await digestOf('candidate'), await digestOf('evidence')];
  const words = { title: 'Fix it', assistant: 'Claude Code', candidate_digest: a, evidence_digest: b };
  assert.equal(namedRecord(commitMessage(words, null)), undefined);
  const record = { number: 214, digest: await digestOf('line') };
  const message = commitMessage({ ...words, record }, null);
  assert.match(message, /\nRecord 214 sha256:[0-9a-f]{64}\n\nAssisted-by: /);
  assert.deepEqual(namedRecord(message), record);
  assert.equal(message.replace(/Record .*\n/, ''), commitMessage(words, null));
});
