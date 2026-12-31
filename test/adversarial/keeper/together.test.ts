import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { DeviceKey, Envelope } from '@invitedhands/protocol';
import { type EntryAnswer, type Receipt, recordDay } from '@invitedhands/protocol/record';
import { type Person, World } from '../../../packages/board/test/world.ts';
import { keep, type Outcome } from '../../../packages/keeper/src/keep.ts';
import {
  BOARD,
  COPY,
  DAY,
  FIRST,
  folderOf,
  newKey,
  readFiles,
} from '../../../packages/keeper/test/helpers.ts';

/** The real board and the real keeper together. GitHub is made up, and so is every key. */

interface Together {
  w: World;
  first: string;
  copy: string;
  /** The day ends, the board writes its line, and both repositories fetch it. */
  night: (who?: ('first' | 'copy')[]) => Promise<Outcome[]>;
}
async function together(): Promise<Together> {
  const place = { folder: '' };
  const record = {
    read: async (file: string): Promise<string | null> => {
      const at = path.join(place.folder, file);
      return existsSync(at) ? readFileSync(at, 'utf8') : null;
    },
  };
  const w = await World.create({ service: { record } });
  const year = `${recordDay(w.now).slice(0, 4)}.jsonl`;
  const keys = [{ key: w.keys.board.publicKey }];
  const [first, copy] = [folderOf(keys, { [year]: '' }), folderOf(keys, { [year]: '' })];
  place.folder = first;
  const net = async (address: string | URL | Request): Promise<Response> => {
    const url = new URL(String(address));
    if (url.origin === BOARD) {
      const { status, body } = await w.send(null, 'GET', `${url.pathname}${url.search}`);
      return Response.json(body, { status });
    }
    const text = await record.read(url.pathname.split('/').at(-1)!);
    return new Response(text ?? '404: Not Found', { status: text === null ? 404 : 200 });
  };
  const night: Together['night'] = async (who = ['first', 'copy']) => {
    w.now = Date.parse(recordDay(w.now)) + DAY + 3_600_000;
    for (let run = 0; run < 4; run++) {
      await w.service.lookAround();
      w.now += 5 * 60_000;
    }
    const outcomes: Outcome[] = [];
    for (const one of who) {
      const [folder, repository] = one === 'first' ? [first, FIRST] : [copy, COPY];
      const world = { folder, repository, now: w.now, fetch: net as typeof fetch, pause: async () => {} };
      outcomes.push(await keep(world));
    }
    return outcomes;
  };
  return { w, first, copy, night };
}

async function reviewed(w: World, login: string): Promise<{ by: Person; receipt: Envelope }> {
  const [by] = await w.people(login);
  const work = await w.mustClaim(by!, ['correctness', 'security', 'test_run']);
  const { status, body } = await w.submitReview(by!, work);
  assert.equal(status, 200);
  return { by: by!, receipt: (body as { receipt: Envelope }).receipt };
}
const proof = (w: World, by: Person, receipt: Envelope) =>
  w.send<EntryAnswer>(by.key, 'POST', '/v1/record/entry', { receipt });

test('the real board and the real keeper agree over a week, also when the copy misses some days', async () => {
  const { w, first, copy, night } = await together();
  await w.candidate();
  const { by, receipt } = await reviewed(w, 'rita');
  for (const who of [['first', 'copy'], ['first'], ['first'], ['first'], ['first', 'copy']] as const)
    for (const { problems } of await night([...who])) assert.deepEqual(problems, []);
  assert.deepEqual(readFiles(copy), readFiles(first));
  assert.equal(Object.values(readFiles(copy)).join('').trim().split('\n').length, 5);
  const { body } = await proof(w, by, receipt);
  assert.equal(body.proof?.number, 1);
});

test('after a new key of the board, whoever has an old receipt still finds their entry', async () => {
  const { w, night } = await together();
  await w.candidate();
  const { by, receipt } = await reviewed(w, 'rita');
  await night();
  assert.equal((await proof(w, by, receipt)).body.proof?.number, 1, 'control');
  (w.config as { key: DeviceKey }).key = await newKey();
  const { status, body } = await proof(w, by, receipt);
  // Now the board says "This is no receipt of this board", and an honest one looks as if it had hidden an objection.
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.proof?.number, 1);
});

test('a receipt that somebody made up enters nothing, whoever signed it', async () => {
  const { w, night } = await together();
  await w.candidate();
  const { by, receipt } = await reviewed(w, 'rita');
  await night();
  const said = JSON.parse(atob(receipt.payload)) as Receipt;
  const other = { ...said, nonce: randomBytes(32).toString('hex') };
  const payload = btoa(JSON.stringify(other));
  const before = w.count('record_entries');
  const { status } = await proof(w, by, { ...receipt, payload });
  assert.ok(status === 422 || status === 200);
  assert.equal(w.count('record_entries'), before);
});

test('the random number of an entry stands in nothing that somebody else can read', async () => {
  const { w } = await together();
  const { author, task } = await w.qualified();
  const { body } = await w.release<{ authorization: Envelope }>(author, task);
  const { candidate_digest } = JSON.parse(atob(body.authorization.payload)) as { candidate_digest: string };
  const numbers = w.driver
    .exec('SELECT nonce FROM attestations')
    .flatMap(({ nonce }) => (nonce === null ? [] : [String(nonce)]));
  assert.ok(numbers.length >= 3, 'control: every statement has one');
  const answers = [
    await w.send(null, 'GET', `/v1/evidence/${candidate_digest}`),
    await w.send(author.key, 'GET', `/v1/tasks/${task}`),
    await w.send(null, 'GET', '/v1/record'),
  ];
  assert.equal(answers[0]!.status, 200, 'control: the evidence is public');
  for (const { body: said } of answers)
    for (const number of numbers) assert.ok(!JSON.stringify(said).includes(number));
});
