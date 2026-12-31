import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type DeviceKey, digestOf, type Envelope, generateKey } from '@invitedhands/protocol';
import {
  type EntryAnswer,
  type Followed,
  follow,
  nextLine,
  openReceipt,
  type Receipt,
  type RecordAnswer,
  recordDay,
  recordFile,
  signLine,
  standsIn,
} from '@invitedhands/protocol/record';
import { keep } from '../../keeper/src/keep.ts';
import { LIMITS } from '../src/limits.ts';
import { DAY, HOUR, MINUTE, type Person, START, World, type WorldOptions } from './world.ts';

/** The public record: receipts, one line a day, and what happens after a backup was played back. */

const HALF = 30 * MINUTE;

/** The files at GitHub. Null means that it does not answer. */
class Published {
  files: Map<string, unknown[]> | null = new Map();
  asked = 0;
  readonly record = {
    read: async (file: string): Promise<string | null> => {
      this.asked++;
      if (!this.files) throw new Error('GitHub does not answer');
      return (
        this.files
          .get(file)
          ?.map((line) => `${JSON.stringify(line)}\n`)
          .join('') ?? null
      );
    },
  };
  add(file: string, ...lines: unknown[]): void {
    this.files!.set(file, [...(this.files!.get(file) ?? []), ...lines]);
  }
  get lines(): unknown[] {
    return [...this.files!.values()].flat();
  }
}

async function keeping(options: WorldOptions = {}): Promise<{ w: World; github: Published }> {
  const github = new Published();
  return { w: await World.create({ ...options, service: { record: github.record } }), github };
}

const given = async (w: World, after?: number): Promise<Envelope[]> => {
  const path = `/v1/record${after === undefined ? '' : `?after=${after}`}`;
  const { status, body } = await w.send<RecordAnswer>(null, 'GET', path);
  assert.equal(status, 200, JSON.stringify(body));
  return body.lines as Envelope[];
};
const contentOf = (envelope: Envelope) =>
  JSON.parse(atob(envelope.payload)) as { number: number; day: string; before: string | null };

/** What the workflow does: fetches what is new and puts it into the file of its year. */
async function publish(w: World, github: Published): Promise<void> {
  const known = await followed(w, github.lines);
  assert.ok(known.state !== 'two_lines');
  for (const line of await given(w, known.lines.length)) github.add(recordFile(contentOf(line).day), line);
}

const followed = (w: World, lines: unknown[]): Promise<Followed> =>
  follow([], lines, [{ key: w.keys.board.publicKey }], w.now);
async function fits(w: World, lines: unknown[]): Promise<Extract<Followed, { state: 'fits' }>> {
  const answer = await followed(w, lines);
  assert.ok(answer.state === 'fits', JSON.stringify(answer).slice(0, 200));
  return answer;
}

/** The first run in which something can happen, `days` later. */
const nextDay = (w: World, days = 1): number => {
  w.now = Date.parse(recordDay(w.now)) + days * DAY + HOUR;
  return w.now;
};
async function runs(w: World, times: number, apart = 5 * MINUTE): Promise<void> {
  for (let n = 0; n < times; n++) {
    await w.service.lookAround();
    w.now += apart;
  }
}

const askProof = (w: World, by: Person, receipt: Envelope) =>
  w.send<EntryAnswer>(by.key, 'POST', '/v1/record/entry', { receipt });
const received = (receipt: Envelope): Receipt => JSON.parse(atob(receipt.payload)) as Receipt;

/** Whether the receipt holds, in the way in which the program of a volunteer asks. */
async function stands(w: World, by: Person, receipt: Envelope, lines: unknown[]): Promise<boolean | null> {
  const { status, body } = await askProof(w, by, receipt);
  assert.equal(status, 200, JSON.stringify(body));
  if (!body.proof) return null;
  const { lines: all } = await fits(w, lines);
  const line = all.find(({ number }) => number === body.proof!.number)!;
  const { of, nonce, received_at } = received(receipt);
  assert.equal(line.line.day, recordDay(received_at));
  return standsIn(line.line, { of, nonce }, body.proof.entry);
}

/** A review of the first issue with its receipt. */
async function review(w: World, login = 'rita', over = {}) {
  const [by] = await w.people(login);
  const work = await w.mustClaim(by!, ['correctness', 'security', 'test_run']);
  const answer = await w.submitReview(by!, work, over);
  return { by: by!, work, answer, receipt: answer.body.receipt as Envelope };
}

test('whoever hands something in gets a receipt for exactly that, and the same one again', async () => {
  const { w } = await keeping();
  const author = await w.person('ann');
  await w.register(author);
  const work = await w.mustClaim(author, ['implementer']);
  const change = await w.changeset();
  const send: { signed?: unknown } = {};
  const { send: original } = w;
  w.send = ((...rest: Parameters<typeof original>) => {
    const [, , path, body] = rest;
    if (/candidate|attestation/.test(path)) send.signed = body;
    return original.apply(w, rest);
  }) as typeof original;
  const first = await w.submitCandidate(author, work, change);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const receipt = (first.body as unknown as { receipt: Envelope }).receipt;
  const { attestation } = send.signed as { attestation: Envelope };
  const key = w.keys.board.publicKey;
  assert.equal((await openReceipt(receipt, key, attestation, w.now))?.received_at, w.now);
  assert.equal(await openReceipt(receipt, key, { ...attestation, payload: 'e30=' }, w.now), null);

  w.now += MINUTE;
  const again = await w.send(author.key, 'POST', `/v1/leases/${work.lease.id}/candidate`, send.signed);
  assert.deepEqual(again.body.receipt, receipt);
  assert.equal(w.count('record_entries'), 1);

  const { by, work: job, receipt: second } = await review(w);
  assert.notEqual(received(second).nonce, received(receipt).nonce);
  w.now += MINUTE;
  const path = `/v1/leases/${job.lease.id}/attestation`;
  assert.deepEqual((await w.send(by.key, 'POST', path, send.signed)).body.receipt, second);
  assert.equal(w.count('record_entries'), 2);
});

test('without the setting there is no record at all', async () => {
  const w = await World.create();
  await w.candidate();
  const { answer } = await review(w);
  assert.deepEqual(answer.body, { accepted: true, counts: true });
  nextDay(w);
  await runs(w, 3);
  assert.deepEqual([w.count('record_entries'), w.count('record_lines')], [0, 0]);
  assert.deepEqual(await given(w), []);
});

test('an hour after midnight the day gets its line, and everybody finds their own entry in it', async () => {
  const { w, github } = await keeping();
  await w.candidate();
  const people = [await review(w), await review(w, 'sam')];
  // The last moment of the day still belongs to it.
  w.now = Date.parse(recordDay(START)) + DAY - 1;
  people.push(await review(w, 'tom'));
  github.add('2026.jsonl');
  for (const { by, receipt } of people) assert.equal(await stands(w, by, receipt, []), null, 'not over yet');

  w.now += HOUR;
  await runs(w, 1, 0);
  assert.equal(w.count('record_lines'), 0);
  w.now += 1;
  await runs(w, 3);
  await publish(w, github);
  const { lines } = await fits(w, github.lines);
  assert.deepEqual([lines.length, lines[0]!.line.day], [1, recordDay(START)]);
  for (const { by, receipt } of people) assert.equal(await stands(w, by, receipt, github.lines), true);
  // Nobody finds an entry that is not there.
  const { proof } = (await askProof(w, people[0]!.by, people[0]!.receipt)).body;
  const { of } = received(people[0]!.receipt);
  assert.equal(await standsIn(lines[0]!.line, { of, nonce: 'a'.repeat(64) }, proof!.entry), false);
});

test('there is a line for every day, also when nothing happened or the board was off', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  nextDay(w);
  await runs(w, 2);
  nextDay(w, 6);
  await runs(w, 4);
  await publish(w, github);
  const { lines } = await fits(w, github.lines);
  assert.deepEqual(
    lines.map(({ line }) => line.day.slice(5)),
    ['12-28', '12-29', '12-30', '12-31', '01-01', '01-02', '01-03'],
  );
  assert.deepEqual([...github.files!.keys()], ['2026.jsonl', '2027.jsonl']);
  assert.equal(new Set(lines.map(({ digest }) => digest)).size, 7);
  assert.deepEqual(await given(w, 5), await given(w).then((all) => all.slice(5)));
  assert.deepEqual(w.errors, []);
});

test('nothing is signed before GitHub was read, and it is asked again after half an hour', async () => {
  const { w, github } = await keeping();
  // A project without a file of this year or the last one is the wrong one, or not ready yet.
  nextDay(w);
  await runs(w, 1);
  assert.equal(w.count('record_lines'), 0);
  github.files = null;
  w.now += HALF;
  const { asked } = github;
  await runs(w, 5);
  assert.equal(github.asked, asked + 1);
  assert.equal(w.count('record_lines'), 0);
  github.files = new Map([['2026.jsonl', []]]);
  w.now += HALF;
  await runs(w, 1);
  assert.equal(w.count('record_lines'), 1);
});

test('a finished change stands in the record as soon as everybody can read about it', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  const { author, task } = await w.qualified();
  const before = w.count('record_entries');
  const { status, body } = await w.release<{ authorization: Envelope }>(author, task);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(w.count('record_entries'), before + 1);
  const { evidence_digest: of } = JSON.parse(atob(body.authorization.payload)) as { evidence_digest: string };
  const leaves = w.driver.exec('SELECT leaf FROM record_entries').map(({ leaf }) => leaf);
  assert.ok(leaves.includes(await digestOf({ nonce: null, of })));
});

test('anybody can ask whether a finished change stands in the record, and asking enters nothing', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  const { author, task, digest } = await w.qualified();
  const decided = recordDay(w.now);
  const ask = (of: string, day = decided) =>
    w.send<EntryAnswer>(null, 'GET', `/v1/record/entry?of=${encodeURIComponent(of)}&day=${day}`);
  const [{ evidence_digest: of }] = w.driver.exec('SELECT evidence_digest FROM tasks WHERE id = ?', task) as [
    { evidence_digest: string },
  ];
  assert.equal((await ask(of)).status, 404, 'before the permission nobody knows of it');
  // The permission can come days after the decision, and the asker only knows when it was decided.
  nextDay(w, 3);
  assert.equal((await w.release(author, task)).status, 200);
  const waiting = await ask(of);
  assert.deepEqual([waiting.status, waiting.body], [200, { proof: null }]);
  const entered = recordDay(w.now);
  nextDay(w);
  await runs(w, 3);
  await publish(w, github);
  const { status, body, headers } = await ask(of);
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'public, max-age=60');
  const { lines } = await fits(w, github.lines);
  const line = lines.find(({ number }) => number === body.proof!.number)!;
  assert.equal(line.line.day, entered);
  assert.equal(await standsIn(line.line, { of, nonce: null }, body.proof!.entry), true);

  const before = w.count('record_entries');
  const statement = JSON.parse(
    String(w.driver.exec('SELECT envelope FROM attestations LIMIT 1')[0]!.envelope),
  ) as Envelope;
  for (const [other, day] of [
    [digest, decided],
    [await digestOf(statement), decided],
    [of, recordDay(Date.parse(decided) - 15 * DAY)],
    [of, recordDay(w.now + DAY)],
  ] as const)
    assert.equal((await ask(other, day)).status, 404, `${other} ${day}`);
  for (const [other, day] of [
    ['x', decided],
    [of, '2026-13-40'],
    [of, ''],
    [of, '9999999-01-01'],
  ] as const)
    assert.equal((await ask(other, day)).status, 400, `${other} ${day}`);
  assert.equal(w.count('record_entries'), before);
  const off = await World.create();
  assert.equal((await off.send(null, 'GET', `/v1/record/entry?of=${of}&day=${decided}`)).status, 404);
});

test('a receipt that an old key signed still leads to its entry, and enters nothing', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  await w.candidate();
  const { by, receipt } = await review(w);
  nextDay(w);
  await runs(w, 1);
  const { proof } = (await askProof(w, by, receipt)).body;
  assert.ok(proof);
  (w.config as { key: DeviceKey }).key = (await generateKey()).key;
  const again = await askProof(w, by, receipt);
  assert.deepEqual([again.status, again.body], [200, { proof }]);
  // Without the entry only the signature says that it is ours, and whoever has the old key can write one.
  w.driver.exec(`DELETE FROM record_entries`);
  assert.equal((await askProof(w, by, receipt)).status, 422);
  assert.equal(w.count('record_entries') + w.count('record_late'), 0);
});

test('whoever leaves takes the number with them, and the line of the day still adds up', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  await w.candidate();
  const [rita, sam] = [await review(w), await review(w, 'sam')];
  const { nonce } = received(rita.receipt);
  assert.equal((await w.send(rita.by.key, 'DELETE', '/v1/devices/me')).status, 200);
  const tables = w.driver.exec(`SELECT name FROM sqlite_schema WHERE type = 'table'`);
  for (const { name } of tables)
    assert.ok(!JSON.stringify(w.driver.exec(`SELECT * FROM ${name}`)).includes(nonce), String(name));
  nextDay(w);
  await runs(w, 1);
  await publish(w, github);
  assert.equal(await stands(w, sam.by, sam.receipt, github.lines), true);
});

test('whoever was blocked can still see that their objection stands in the record', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  await w.candidate();
  const { by, receipt } = await review(w);
  await w.admin({ action: 'revoke_owner', login: by.login });
  nextDay(w);
  await runs(w, 1);
  await publish(w, github);
  assert.equal(await stands(w, by, receipt, github.lines), true);
});

/** The board as it was, with everything that it knew then. */
const backup = (w: World): (() => void) => {
  const tables = w.driver
    .exec(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .map(({ name }) => ({ name, rows: w.driver.exec(`SELECT * FROM ${name}`) }));
  return () => {
    for (const { name, rows } of tables) {
      w.driver.exec(`DELETE FROM ${name}`);
      for (const row of rows) {
        const names = Object.keys(row);
        const marks = names.map(() => '?').join(', ');
        w.driver.exec(
          `INSERT INTO ${name} (${names.join(', ')}) VALUES (${marks})`,
          ...(Object.values(row) as (string | number | null)[]),
        );
      }
    }
  };
};

test('after a backup the lines come back from GitHub, and none is written twice', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  await w.candidate();
  const kept = await review(w);
  nextDay(w);
  await runs(w, 1);
  const restore = backup(w);
  const lost = await review(w, 'sam');
  nextDay(w, 9);
  await runs(w, 6);
  await publish(w, github);
  const before = github.lines.length;
  assert.equal(before, 9 + 1);

  restore();
  nextDay(w);
  await runs(w, 6);
  await publish(w, github);
  const { lines } = await fits(w, github.lines);
  assert.equal(lines.length, before + 1);
  assert.deepEqual(w.errors, []);

  // An entry from before the backup can still be proven. One from after it goes into the record of today.
  assert.equal(await stands(w, kept.by, kept.receipt, github.lines), true);
  w.now += HOUR;
  const { status, body } = await askProof(w, kept.by, lost.receipt);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.proof, null);
  const { nonce, of, received_at } = received(body.receipt as Envelope);
  assert.deepEqual([nonce, of], [received(lost.receipt).nonce, received(lost.receipt).of]);
  assert.equal(received_at, w.now);
  // Asking with the first one again leads to the same entry.
  w.now += MINUTE;
  assert.deepEqual((await askProof(w, kept.by, lost.receipt)).body, body);
  const entries = w.count('record_entries');
  nextDay(w);
  await runs(w, 1);
  await publish(w, github);
  assert.equal(await stands(w, kept.by, body.receipt as Envelope, github.lines), true);
  const later = await askProof(w, kept.by, lost.receipt);
  assert.equal(later.body.proof!.number, github.lines.length);
  assert.deepEqual(later.body.receipt, body.receipt);
  assert.equal(w.count('record_entries'), entries);
});

test('the board and the program of the workflow fit together, over a new year and a backup', async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'record-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const read = async (file: string): Promise<string | null> => {
    const place = path.join(folder, file);
    return existsSync(place) ? readFileSync(place, 'utf8') : null;
  };
  const w = await World.create({ service: { record: { read } } });
  const settings = { board: w.config.origin, keys: [{ key: w.keys.board.publicKey }], first: 'us/record' };
  writeFileSync(path.join(folder, 'settings.json'), JSON.stringify(settings));
  writeFileSync(path.join(folder, '2026.jsonl'), '');
  const workflow = async (): Promise<number> => {
    const { added, says, problems } = await keep({
      folder,
      repository: 'us/record',
      now: w.now,
      pause: async () => undefined,
      fetch: (address, init) => w.handle(new Request(address as string, init)),
    });
    assert.deepEqual(problems, [], says);
    return added.length;
  };
  assert.equal(await workflow(), 0);
  let restore = (): void => undefined;
  for (let day = 0; day < 6; day++) {
    if (day === 2) restore = backup(w);
    nextDay(w);
    await runs(w, 1);
    assert.equal(await workflow(), 1);
  }
  assert.deepEqual(readdirSync(folder).sort(), ['2026.jsonl', '2027.jsonl', 'settings.json']);
  restore();
  assert.equal(await workflow(), 0);
  nextDay(w, 2);
  await runs(w, 5);
  assert.equal(await workflow(), 2);
  assert.deepEqual(w.errors, []);
});

test('a board that lost everything goes on with its record, and never begins a second one', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  nextDay(w, LIMITS.signaturesAtOnce + 3);
  w.driver.exec(`INSERT INTO record_entries (day, leaf) VALUES ('2026-12-28', 'sha256:${'0'.repeat(64)}')`);
  await runs(w, 6);
  await publish(w, github);
  const { length } = github.lines;
  assert.equal(length, LIMITS.signaturesAtOnce + 3);

  for (const table of ['record_lines', 'record_entries', 'settings']) w.driver.exec(`DELETE FROM ${table}`);
  // With the first lines gone at GitHub as well, only a backup helps.
  const whole = github.files!;
  github.files = new Map([
    ['2026.jsonl', []],
    ['2027.jsonl', whole.get('2027.jsonl')!],
  ]);
  await runs(w, 3, HALF);
  assert.equal(w.count('record_lines'), 0);
  assert.equal(w.errors.length, 3);

  github.files = whole;
  nextDay(w);
  await runs(w, 4);
  await publish(w, github);
  assert.equal((await fits(w, github.lines)).lines.length, length + 1);
});

test('with another line of ours at GitHub nothing more is signed', async () => {
  const { w, github } = await keeping();
  nextDay(w);
  const other = await signLine(w.keys.board, nextLine(null, '2026-12-28', await digestOf('another past')));
  github.add('2026.jsonl');
  await runs(w, 1);
  github.add('2026.jsonl', other.envelope);
  nextDay(w);
  await runs(w, 4, HALF);
  assert.equal(w.count('record_lines'), 1);
  assert.equal(w.errors.length, 4);
  assert.match(String(w.errors[0]), /two_lines/);
});

test('a next line that does not follow our last one is no line that we lost', async () => {
  const sign = (w: World, day: string, before: string) =>
    signLine(w.keys.board, { ...nextLine(null, day, before), number: 2, before });
  for (const [day, follows, state] of [
    ['2026-12-29', false, 'two_lines'],
    ['2026-12-31', true, 'unclear'],
  ] as const) {
    const { w, github } = await keeping();
    github.add('2026.jsonl');
    nextDay(w);
    await runs(w, 1);
    await publish(w, github);
    const [first] = (await fits(w, github.lines)).lines;
    const before = follows ? first!.digest : await digestOf('another past');
    github.add('2026.jsonl', (await sign(w, day, before)).envelope);
    nextDay(w);
    await runs(w, 1);
    assert.equal(w.count('record_lines'), 1, state);
    assert.match(String(w.errors[0]), new RegExp(state));
  }
});

test('two runs at the same moment write each line once, and take each back once', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  /** As if the first one had to wait for GitHub until the second one is done. */
  const overtaken = async (): Promise<void> => {
    const { read } = github.record;
    github.record.read = async (file) => {
      const text = await read(file);
      github.record.read = read;
      w.now += HOUR;
      await runs(w, 1);
      return text;
    };
    await runs(w, 1);
    assert.equal(github.record.read, read);
  };
  nextDay(w);
  await runs(w, 1);
  const restore = backup(w);
  nextDay(w, 3);
  await overtaken();
  await publish(w, github);
  assert.deepEqual([w.count('record_lines'), (await fits(w, github.lines)).lines.length], [4, 4]);
  restore();
  await overtaken();
  assert.equal(w.count('record_lines'), 4);
  assert.deepEqual([await given(w), w.errors], [github.lines, []]);
});

test('lines of strangers and damaged ones do not stop the record', async () => {
  const { w, github } = await keeping();
  const { key: stranger } = await generateKey();
  const made = await signLine(stranger, nextLine(null, '2026-12-28', await digestOf('nothing')));
  const next = await signLine(stranger, nextLine(made, '2026-12-29', await digestOf('nothing')));
  github.add('2026.jsonl', 'x', null, { payload: 7 }, { payload: 'e30=' });
  nextDay(w);
  await runs(w, 1);
  await publish(w, github);
  github.add('2026.jsonl', made.envelope, next.envelope);
  nextDay(w);
  await runs(w, 1);
  await publish(w, github);
  assert.equal((await fits(w, github.lines)).lines.length, 2);
});

test('a line that never existed is refused in a review, and an old one is fine', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  nextDay(w);
  await runs(w, 1);
  const restore = backup(w);
  nextDay(w, 3);
  await runs(w, 3);
  await publish(w, github);
  const { lines } = await fits(w, github.lines);
  const [first, , third] = lines.map(({ number, digest }) => ({ number, digest }));
  await w.candidate();

  const refused = await review(w, 'rita', { record: { ...first!, digest: third!.digest } });
  assert.equal(refused.answer.status, 422);
  const { by, work } = refused;
  const { asked } = github;
  const tomorrow = { number: lines.length + 1, digest: third!.digest };
  assert.equal((await w.submitReview(by, work, { record: tomorrow })).status, 422);
  assert.equal(github.asked, asked, 'that day is not over');
  assert.equal((await w.submitReview(by, work, { record: first! })).status, 200);

  restore();
  const after = await w.candidate(1, 'bert');
  assert.ok(after.task);
  const late = await review(w, 'sam', { record: { ...third!, digest: first!.digest } });
  assert.equal(late.answer.status, 422, 'GitHub has another one with this number');
  const { files } = github;
  github.files = null;
  assert.ok((await w.submitReview(late.by, late.work, { record: third! })).status >= 500);
  github.files = files;
  assert.equal((await w.submitReview(late.by, late.work, { record: third! })).status, 200);
});

test('nothing goes into a day that has its line, whatever the clock says', async () => {
  const { w, github } = await keeping();
  github.add('2026.jsonl');
  await w.candidate();
  nextDay(w);
  await runs(w, 1);
  w.now -= 2 * HOUR;
  const { by, receipt } = await review(w);
  assert.equal(recordDay(received(receipt).received_at), '2026-12-29');
  nextDay(w, 2);
  await runs(w, 1);
  await publish(w, github);
  assert.equal(await stands(w, by, receipt, github.lines), true);
});

test('only a receipt of this board is answered, and only for a connected computer', async () => {
  const { w } = await keeping();
  await w.candidate();
  const { by, receipt } = await review(w);
  const other = await World.create();
  assert.equal((await askProof(w, by, { ...receipt, payload: btoa('{}') })).status, 422);
  assert.equal((await askProof(other, await other.person('rita'), receipt)).status, 422);
  assert.equal((await w.send(null, 'POST', '/v1/record/entry', { receipt })).status, 401);
  for (const after of ['x', '-1', '1e3', '9'.repeat(12)])
    assert.equal((await w.send(null, 'GET', `/v1/record?after=${after}`)).status, 400);
});
