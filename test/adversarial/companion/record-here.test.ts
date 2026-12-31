import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  canonicalJson,
  type DeviceKey,
  digestOf,
  type Envelope,
  generateKey,
  signEnvelope,
} from '@invitedhands/protocol';
import {
  type AnyLine,
  type BoardKeys,
  everythingOf,
  groupDigest,
  groupOf,
  type KeptLine,
  leafOf,
  nextLine,
  proveEntry,
  RECORD_GROUPS,
  type RecordEntry,
  recordDay,
  recordFile,
  signLine,
  signReceipt,
} from '@invitedhands/protocol/record';
import { Context } from '../../../packages/companion/src/context.ts';
import { takeCare } from '../../../packages/companion/src/flow/alarm.ts';
import { type RecordState, RecordStore, recordFolder } from '../../../packages/companion/src/record/store.ts';
import { contribute, DAY, Person, reviewWaiting } from '../../../packages/companion/test/cli/helpers.ts';

/**
 * The public record on the computer of somebody who helps. Here the board itself is the attacker: it has its key, writes
 * whatever lines it likes, and answers whatever it likes. GitHub is made up, and shows what the attacker put there.
 */

const RAW = 'https://raw.githubusercontent.com';
const SECRET = 'a'.repeat(64);
const ALARM = /two different versions/;
const ACCUSES = /It can be a mistake|two different versions|does not show|left out|missing/;

/** What the board says about one day, with exactly these entries in it. */
async function dayWith(entries: readonly RecordEntry[]) {
  const leaves = await Promise.all(entries.map(leafOf));
  const inGroup = (group: number): string[] => leaves.filter((leaf) => groupOf(leaf) === group);
  const groups = await Promise.all(
    Array.from({ length: RECORD_GROUPS }, (_, group) => groupDigest(SECRET, group, inGroup(group))),
  );
  const prove = async (entry: RecordEntry) => {
    const leaf = await leafOf(entry);
    return proveEntry(SECRET, leaf, { leaves: inGroup(groupOf(leaf)), groups });
  };
  return { everything: await everythingOf(groups), prove };
}
/** A line of a form that this program does not know yet. */
async function signedAnew(key: DeviceKey, line: AnyLine): Promise<KeptLine> {
  const { payloadType } = (await signLine(key, nextLine(null, '2026-12-28', nothing('0')))).envelope;
  const envelope = await signEnvelope(key, payloadType, canonicalJson(line));
  return { line, number: line.number, digest: await digestOf(line), envelope };
}
const nothing = (letter: string): string => `sha256:${letter.repeat(64)}`;

async function scene(t: TestContext) {
  const { world } = await reviewWaiting(t, '', ['review'], {
    read: async (file: string) => (file === '2026.jsonl' ? '' : null),
  });
  const { key } = world.config;
  const github = { lines: [] as Envelope[], up: true };
  const board: { entry: (receipt: Envelope) => Promise<Response> | Response; asked: number } = {
    entry: () => Response.json({ proof: null }),
    asked: 0,
  };
  const place = {
    board: world.config.origin,
    repository: 'invitedhands/record',
    keys: [{ key: key.publicKey }] as BoardKeys,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === RAW) {
      if (!github.up) throw new TypeError('no network');
      const file = url.pathname.split('/').at(-1)!;
      const dayOf = ({ payload }: Envelope): string => (JSON.parse(atob(payload)) as { day: string }).day;
      const lines = github.lines.filter((line) => recordFile(dayOf(line)) === file);
      return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    }
    if (url.pathname === '/v1/record/entry') {
      board.asked++;
      return board.entry(((await request.json()) as { receipt: Envelope }).receipt);
    }
    return world.fetch(request);
  };
  const person = await new Person(t, 'grace', {
    fetch: fetcher,
    now: () => world.now,
    deps: { record: place },
  }).join(world);
  const store = new RecordStore(person.paths);
  const state = (): RecordState => store.load();
  return {
    ...{ world, key, github, board, place, person, store, state },
    context: () => new Context(person.deps()),
    /** The moment comes in which this computer looks at the record, at least so many days later. */
    later: async (days: number, keys: BoardKeys = place.keys): Promise<string> => {
      world.now = Math.max(world.now + days * DAY, state().next_at);
      return (await person.run(['status'], [], false, { record: { ...place, keys } })).text;
    },
    line: (last: KeptLine | null, day: string, everything: string): Promise<KeptLine> =>
      signLine(key, nextLine(last, day, everything)),
  };
}
const isStopped = (person: Person): boolean => person.config().paused === true;

test('a board that left out one day is still held to every line after it', async (t) => {
  const { github, person, later, line, key } = await scene(t);
  const one = await line(null, '2026-12-28', nothing('1'));
  const two = await line(one, '2026-12-29', nothing('2'));
  const after = async (last: KeptLine, day: string, letter: string): Promise<KeptLine> =>
    signLine(key, {
      ...{ form: 1, number: last.number + 1, day, before: last.digest },
      everything: nothing(letter),
    });
  // Nothing for 30 December, and from then on everything is in order again.
  const three = await after(two, '2026-12-31', '3');
  const four = await after(three, '2027-01-01', '4');
  github.lines = [one, two, three, four].map(({ envelope }) => envelope);
  await later(5);
  assert.match(await later(3), /left out a day/, 'control: it is said');
  assert.equal(isStopped(person), false);

  // Then it changes what happened on 31 December and on every day since.
  const other = await after(two, '2026-12-31', '7');
  github.lines = [one, two, other, await after(other, '2027-01-01', '8')].map(({ envelope }) => envelope);
  assert.match(await later(1), ALARM);
  assert.equal(isStopped(person), true);
});

test('a board that left out one day still has to show the results of this person', async (t) => {
  const { github, board, person, later, line, key } = await scene(t);
  await contribute(person, 'correctness');
  const one = await line(null, '2026-12-28', nothing('1'));
  const late = await signLine(key, {
    ...{ form: 1, number: 2, day: '2026-12-30', before: one.digest },
    everything: nothing('2'),
  });
  github.lines = [one.envelope, late.envelope];
  await later(4);
  const text = await later(4);
  assert.ok(board.asked > 0, 'it was asked for the entry');
  assert.match(text, /does not show it in its public record/);
});

test('an entry that is put off every day again was never entered, and that is what the person reads', async (t) => {
  const { world, github, board, key, person, state, later, line } = await scene(t);
  await contribute(person, 'correctness');
  const { receipt } = state().sent[0]!.first!;
  board.entry = async () =>
    Response.json({ proof: null, receipt: await signReceipt(key, { ...receipt, received_at: world.now }) });
  let last: KeptLine | null = null;
  let text = '';
  for (let day = 0; day < 8; day++) {
    last = await line(last, recordDay(Date.parse('2026-12-28') + day * DAY), nothing('1'));
    github.lines.push(last.envelope);
    text = await later(1);
  }
  assert.ok(board.asked >= 5, 'control: it was asked again and again');
  assert.doesNotMatch(text, /and entered it/);
  assert.match(text, /does not show it in its public record/);
});

test('a result whose line does not count any more has to be shown again', async (t) => {
  const { github, board, person, state, later, line, key } = await scene(t);
  await contribute(person, 'correctness');
  const mine = state().sent[0]!.first!.receipt;
  const day = await dayWith([mine]);
  const true_one = await line(null, '2026-12-28', day.everything);
  github.lines = [true_one.envelope];
  board.entry = async () => Response.json({ proof: { number: 1, entry: await day.prove(mine) } });
  await later(1);
  assert.equal(state().sent[0]!.found, true, 'control: the entry was there');

  // A new version of the program comes with a new key, and names another line as the last one of the old key.
  const empty = await dayWith([]);
  const rewritten = await line(null, '2026-12-28', empty.everything);
  const fresh = (await generateKey()).key;
  const keys: BoardKeys = [
    { key: key.publicKey, last: { number: 1, digest: rewritten.digest } },
    { key: fresh.publicKey },
  ];
  github.lines = [rewritten.envelope];
  board.entry = () => Response.json({ proof: null });
  assert.match(await later(1, keys), /1 line of the public record .* does not count any more/, 'control');
  await later(1, keys);
  assert.match(await later(4, keys), /does not show it in its public record/);
});

test('the proof that the board signed two versions outlives a new version of this program', async (t) => {
  const { github, person, later, line, key, store } = await scene(t);
  const [known, other] = [
    await line(null, '2026-12-28', nothing('1')),
    await line(null, '2026-12-28', nothing('2')),
  ];
  github.lines = [known.envelope];
  await later(1);
  github.lines = [other.envelope];
  assert.match(await later(1), ALARM);
  const folder = recordFolder(person.paths);
  const holds = ({ envelope }: KeptLine): boolean =>
    existsSync(folder) &&
    readdirSync(folder).some((name) =>
      readFileSync(path.join(folder, name), 'utf8').includes(envelope.payload),
    );
  assert.deepEqual([holds(known), holds(other)], [true, true], 'control');
  await person.run(['resume']);

  // Whoever makes the program often runs the board as well. The new key says that the known line was the right one.
  const keys: BoardKeys = [
    { key: key.publicKey, last: { number: 1, digest: known.digest } },
    { key: (await generateKey()).key.publicKey },
  ];
  const text = await later(1, keys);
  assert.equal(store.lines().length, 1);
  assert.deepEqual([holds(known), holds(other)], [true, true], 'both are still here');
  assert.match(text, ALARM, 'and the person still reads that it happened');
});

test('a board that jumps ahead in its numbers is held to every line after that', async (t) => {
  const { github, person, later, line, key } = await scene(t);
  const one = await line(null, '2026-12-28', nothing('1'));
  const after = (number: number, letter: string): Promise<KeptLine> =>
    signLine(key, {
      ...{ form: 1, number, day: '2026-12-29', before: one.digest },
      everything: nothing(letter),
    });
  github.lines = [one.envelope, (await after(10_002, '2')).envelope];
  await later(2);
  assert.equal(isStopped(person), false, 'control: this alone can be a mistake');
  // The same day once more, with another fingerprint of everything that happened on it.
  github.lines = [one.envelope, (await after(20_002, '3')).envelope];
  assert.match(await later(1), ALARM);
});

test('a result that the board hides is asked for again, however many new ones there are', async (t) => {
  const { github, board, person, later, line, state, store, key } = await scene(t);
  await contribute(person, 'correctness');
  const hidden = state().sent[0]!;
  const { receipt } = hidden.first!;
  const entries = new Map<string, RecordEntry[]>();
  board.entry = async (envelope) => {
    const asked = JSON.parse(atob(envelope.payload)) as typeof receipt;
    if (asked.nonce === receipt.nonce) return Response.json({ proof: null });
    const day = recordDay(asked.received_at);
    const number = 1 + (Date.parse(day) - Date.parse('2026-12-28')) / DAY;
    const entry = await (await dayWith(entries.get(day)!)).prove(asked);
    return Response.json({ proof: { number, entry } });
  };
  let last: KeptLine | null = null;
  let text = '';
  for (let day = 0; day < 6; day++) {
    const name = recordDay(Date.parse('2026-12-28') + day * DAY);
    const news = Array.from({ length: 10 }, (_, at) => ({
      ...receipt,
      nonce: (day * 10 + at).toString(16).padStart(64, 'b'),
      received_at: Date.parse(name) + 10 * 3_600_000 + at,
    }));
    entries.set(name, news);
    const signed = await Promise.all(news.map((one) => signReceipt(key, one)));
    store.update(({ sent }) => {
      for (const [at, one] of news.entries())
        sent.push({ ...hidden, at: one.received_at, first: { envelope: signed[at]!, receipt: one } });
    });
    last = await line(last, name, (await dayWith(news)).everything);
    github.lines.push(last.envelope);
    text = await later(1);
  }
  assert.ok(state().sent.filter(({ found }) => found).length >= 40, 'control: the others are found');
  assert.match(text, /does not show it in its public record/);
});

test('an alarm about the board is not replaced by another one', async (t) => {
  const { github, person, later, line, context, state } = await scene(t);
  github.lines = [(await line(null, '2026-12-28', nothing('1'))).envelope];
  await later(1);
  github.lines = [(await line(null, '2026-12-28', nothing('2'))).envelope];
  await later(1);
  // A job was going on at that moment, and its assistant broke out.
  takeCare(context(), { owner: 'acme', name: 'widgets' }, 'agent_broke_rules');
  const { text } = await person.run(['status'], [], false);
  assert.match(text, /Your assistant did something/);
  assert.match(text, ALARM);
  assert.equal(state().two_lines?.went_on, false);
});

test('a question that never reached the board accuses nobody', async (t) => {
  const { github, board, person, later, line } = await scene(t);
  await contribute(person, 'correctness');
  github.lines = [(await line(null, '2026-12-28', nothing('1'))).envelope];
  board.entry = () => {
    throw new TypeError('no network');
  };
  await later(1);
  assert.equal(board.asked, 1);
  // Four days later the computer is switched on again, in a train.
  github.up = false;
  assert.doesNotMatch(await later(4), ACCUSES);
});

test('whatever the board answers to the question for an entry, nothing breaks and nothing counts', async (t) => {
  const { world, github, board, person, state, later, line, key } = await scene(t);
  await contribute(person, 'correctness');
  const mine = state().sent[0]!.first!;
  const [with_mine, without] = [await dayWith([mine.receipt]), await dayWith([])];
  const proof = await with_mine.prove(mine.receipt);
  const stranger = (await generateKey()).key;
  github.lines = [(await line(null, '2026-12-28', without.everything)).envelope];
  const answers: (() => unknown)[] = [
    () => null,
    () => [],
    () => 'x'.repeat(100_000),
    () => ({ proof: { number: 1, entry: proof } }),
    () => ({ proof: { number: 2, entry: proof } }),
    () => ({ proof: { number: 1, entry: { ...proof, leaves: [] } } }),
    () => ({ proof: { number: 1, entry: { ...proof, groups: proof.groups.slice(1) } } }),
    () => ({ proof: null, receipt: mine.envelope }),
    () => ({ proof: null, receipt: { ...mine.envelope, payload: 'not base64 ***' } }),
    () => ({ proof: null, receipt: { ...mine.envelope, signatures: [] } }),
    () =>
      signReceipt(stranger, { ...mine.receipt, received_at: world.now }).then((receipt) => ({
        proof: null,
        receipt,
      })),
    () =>
      signReceipt(key, { ...mine.receipt, nonce: 'e'.repeat(64) }).then((receipt) => ({
        proof: null,
        receipt,
      })),
  ];
  for (const [at, answer] of answers.entries()) {
    board.entry = async () => Response.json(await answer());
    const before = board.asked;
    await later(1);
    assert.equal(board.asked, before + 1, `control: asked at ${at}`);
    assert.equal(state().sent[0]!.found, false, `answer ${at}`);
    assert.deepEqual(state().sent[0]!.first, mine, 'the first receipt stays');
  }
  assert.equal(isStopped(person), false);
});

test('damaged files of this computer stop nothing and accuse nobody', async (t) => {
  const { github, person, later, line } = await scene(t);
  const one = await line(null, '2026-12-28', nothing('1'));
  const two = await line(one, '2026-12-29', nothing('2'));
  github.lines = [one.envelope, two.envelope];
  await later(2);
  const file = (name: string): string => path.join(recordFolder(person.paths), name);
  const good = readFileSync(file('lines.jsonl'), 'utf8');
  for (const [name, text] of [
    ['lines.jsonl', ''],
    ['lines.jsonl', good.slice(0, good.length / 3)],
    ['lines.jsonl', good.replaceAll('"digest":"sha256:', '"digest":"sha256:0')],
    ['lines.jsonl', good.replaceAll('2026-12-2', '2026-11-2')],
    ['lines.jsonl', '7\n'],
    ['lines.jsonl', '{}\n'],
    ['lines.jsonl', 'null\n'],
    ['lines.jsonl', '{"line":{"day":5}}\n'],
    ['state.json', ''],
    ['state.json', '{"v":1,"next_at":"soon"}'],
    ['state.json', 'null'],
  ] as const) {
    writeFileSync(file(name), text);
    const why = `${name}: ${text.slice(0, 40)}`;
    const said = await later(1);
    assert.doesNotMatch(said, ACCUSES, why);
    assert.match(said, /record/i, why);
    assert.equal(isStopped(person), false, why);
  }
});

test('a board that writes its lines in a newer form does not get rid of the question for a result', async (t) => {
  const { github, board, person, later, key } = await scene(t);
  await contribute(person, 'correctness');
  // Any proof at all, because no program of today can check it.
  const some = await dayWith([]);
  const entry = await some.prove({ nonce: null, of: nothing('9') });
  board.entry = () => Response.json({ proof: { number: 1, entry: { ...entry, leaves: [nothing('8')] } } });
  let last: KeptLine | null = null;
  let text = '';
  for (let day = 0; day < 8; day++) {
    const next = nextLine(last, recordDay(Date.parse('2026-12-28') + day * DAY), nothing('1'));
    // The four parts that stay for ever are right. What the line says about its day is new.
    last = await signedAnew(key, { ...next, form: 2 });
    github.lines.push(last.envelope);
    text = await later(1);
  }
  assert.ok(board.asked > 0, 'control: it was asked');
  assert.doesNotMatch(text, /everything fits/);
});

test('a result from a day before the first line is not passed over', async (t) => {
  const { github, board, person, state, later, line } = await scene(t);
  await contribute(person, 'correctness');
  assert.equal(recordDay(state().sent[0]!.first!.receipt.received_at), '2026-12-28', 'control');
  let last: KeptLine | null = null;
  let text = '';
  for (let day = 1; day < 9; day++) {
    last = await line(last, recordDay(Date.parse('2026-12-28') + day * DAY), nothing('1'));
    github.lines.push(last.envelope);
    text = await later(1);
  }
  assert.doesNotMatch(text, /everything fits/, `asked ${board.asked} times`);
});

test('whoever leaves because of the alarm hears that the proof goes with them', async (t) => {
  for (const command of ['disconnect', 'uninstall']) {
    const { github, person, later, line } = await scene(t);
    github.lines = [(await line(null, '2026-12-28', nothing('1'))).envelope];
    await later(1);
    github.lines = [(await line(null, '2026-12-28', nothing('2'))).envelope];
    assert.match(await later(1), ALARM, 'control');
    const { text } = await person.run([command, '--yes'], [], false);
    const stays = existsSync(path.join(recordFolder(person.paths), 'state.json'));
    assert.ok(stays || /proof/i.test(text), `${command}: ${text}`);
  }
});
