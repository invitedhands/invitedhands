import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { type Envelope, generateKey } from '@invitedhands/protocol';
import {
  type BoardKeys,
  everythingOf,
  groupDigest,
  groupOf,
  type KeptLine,
  leafOf,
  nextLine,
  openLine,
  proveEntry,
  RECORD_GROUPS,
  type Receipt,
  recordDay,
  recordFile,
  signLine,
  signReceipt,
} from '@invitedhands/protocol/record';
import type { Deps } from '../../src/context.ts';
import { Context } from '../../src/context.ts';
import { howItGoes } from '../../src/flow/how-it-goes.ts';
import { KEYS, RECORD_ON } from '../../src/record/ours.ts';
import { type RecordState, RecordStore, recordFolder } from '../../src/record/store.ts';
import type { StatePaths } from '../../src/state/paths.ts';
import {
  ASKING,
  contribute,
  DAY,
  OUR_BOARD,
  Person,
  type PersonOptions,
  ROOT,
  reviewWaiting,
  tempDir,
  type World,
  YES,
} from './helpers.ts';

/** The public record on a computer that helps. The board is the real one, and GitHub is made up. */

const RAW = 'https://raw.githubusercontent.com';
const FITS = /Public record of the board: everything fits\./;
/** The first hour after midnight belongs to the board, and the workflow at GitHub needs some minutes. */
const TWO_IN_THE_MORNING = Date.parse('2026-12-29T02:00:00Z');

/** What stands at GitHub. */
class Published {
  /** Whoever sets it up puts an empty file there. */
  files = new Map<string, unknown[]>([['2026.jsonl', []]]);
  asked = 0;
  status = 200;
  record = { read: async (file: string): Promise<string | null> => this.text(file) };

  text(file: string): string | null {
    return (
      this.files
        .get(file)
        ?.map((line) => `${JSON.stringify(line)}\n`)
        .join('') ?? null
    );
  }
  answer(url: URL): Response {
    this.asked++;
    const [, owner, name, head, file = ''] = url.pathname.split('/');
    assert.deepEqual([owner, name, head], ['invitedhands', 'record', 'HEAD']);
    const text = this.text(file);
    return new Response(this.status === 200 ? text : 'no', { status: text === null ? 404 : this.status });
  }
}

/** A person who made one review on 28 December, and a board with a record that writes a line for each day. */
async function reviewed(t: TestContext) {
  const github = new Published();
  const { world } = await reviewWaiting(t, '', ['review'], github.record);
  /** What the board answers to the question for an entry, when it does not tell the truth. */
  const board: { entry?: (receipt: Envelope) => Promise<Response> | Response; noReceipt?: boolean } = {};
  const place = {
    board: world.config.origin,
    repository: 'invitedhands/record',
    keys: [{ key: world.config.key.publicKey }] as BoardKeys,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === RAW) {
      assert.deepEqual(
        [request.headers.get('authorization'), url.search],
        [null, ''],
        'nobody learns who reads',
      );
      return github.answer(url);
    }
    if (url.pathname === '/v1/record/entry' && board.entry)
      return board.entry(((await request.json()) as { receipt: Envelope }).receipt);
    const answer = await world.fetch(request);
    if (!board.noReceipt || !/\/(?:attestation|candidate)$/.test(url.pathname)) return answer;
    const { receipt: _, ...rest } = (await answer.json()) as Record<string, unknown>;
    return Response.json(rest, { status: answer.status });
  };
  const options: PersonOptions = { fetch: fetcher, now: () => world.now, deps: { record: place } };
  const person = await new Person(t, 'grace', options).join(world);
  const store = new RecordStore(person.paths);
  const all = { world, github, board, place, person, store };
  return {
    ...all,
    state: (): RecordState => store.load(),
    status: async (over: Partial<Deps> = {}): Promise<string> =>
      (await person.run(['status'], [], false, over)).text,
    /** Midnight goes by, the board writes its line, and the workflow publishes it. */
    nextDay: async (days = 1): Promise<void> => {
      for (let day = 0; day < days; day++) {
        world.now = Math.max(world.now + DAY, TWO_IN_THE_MORNING);
        await world.lookAround();
        await publish(world, github);
      }
    },
  };
}

async function publish(world: World, github: Published): Promise<void> {
  const known = [...github.files.values()].flat().length;
  const answer = await world.fetch(`${world.config.origin}/v1/record?after=${known}`);
  const { lines } = (await answer.json()) as { lines: Envelope[] };
  for (const line of lines) {
    const { day } = JSON.parse(atob(line.payload)) as { day: string };
    github.files.set(recordFile(day), [...(github.files.get(recordFile(day)) ?? []), line]);
  }
}

/** In another project, because the first one takes one change a week. */
async function writeAnother(world: World, person: Person): Promise<void> {
  const repo = { owner: 'other', name: 'tools' };
  world.addProject(repo, ASKING());
  world.addIssue(2, repo);
  await person.run(['projects', 'register', 'other/tools']);
  await contribute(person, 'implementer');
}

/** Which line the last result names that somebody sent. */
const recordNamed = (world: World): unknown => {
  const sent = world.requests.findLast(({ path }) => /\/(?:attestation|candidate)$/.test(path))!;
  const { attestation } = JSON.parse(sent.body) as { attestation: Envelope };
  return (JSON.parse(atob(attestation.payload)) as { predicate: { record?: unknown } }).predicate.record;
};

test('a review stands in the line of its day, and nobody is asked or told anything but one line', async (t) => {
  const { world, github, person, store, state, status, nextDay } = await reviewed(t);
  assert.doesNotMatch(await status(), /record/i, 'before the first line there is nothing to say');
  await contribute(person, 'correctness');
  assert.equal(recordNamed(world), undefined);
  const [sent] = state().sent;
  assert.deepEqual([sent?.role, sent?.found, sent?.late], ['correctness', false, null]);

  await nextDay();
  // Another moment on each computer, so tomorrow at the latest.
  world.now = Math.max(world.now, state().next_at);
  assert.match(await status(), FITS);
  assert.equal(state().sent[0]?.found, true);
  assert.equal(store.lines().length, 1);
  const { asked } = github;
  await status();
  assert.equal(github.asked, asked, 'once a day is enough');
  const next = state().next_at;
  assert.ok(next > world.now && next < world.now + 2 * DAY);

  // The next result names the newest line, as a witness.
  await writeAnother(world, person);
  assert.deepEqual(
    state().sent.map(({ role, first }) => [role, first !== null]),
    [
      ['correctness', true],
      ['implementer', true],
    ],
    'there is a receipt for a change as well',
  );

  // Whoever stopped everything also stopped this.
  await person.run(['stop'], [], false);
  world.now = state().next_at;
  await status();
  assert.equal(github.asked, asked);
  const line = await openLine(github.files.get('2026.jsonl')![0], world.config.key.publicKey);
  assert.deepEqual(recordNamed(world), { number: 1, digest: line!.digest });
});

test('two different lines for one day stop everything, until the person goes on or another key comes', async (t) => {
  const { world, github, person, store, state, status, nextDay, place } = await reviewed(t);
  await nextDay(2);
  world.now = Math.max(world.now, state().next_at);
  assert.match(await status(), FITS);
  const [first, second] = github.files.get('2026.jsonl') as [Envelope, Envelope];
  const known = (await openLine(first, world.config.key.publicKey))!;
  const other = await signLine(world.config.key, {
    ...{ form: 1, number: 1, day: known.line.day, before: null },
    everything: `sha256:${'5'.repeat(64)}`,
  });
  github.files.set('2026.jsonl', [other.envelope, second]);
  world.now = state().next_at;
  world.requests.length = 0;
  const { code, text } = await person.run(['work'], [], true);
  assert.equal(code, 4);
  assert.match(text, /Alarm, .*The board signed two different versions of its public record[\s\S]*resume/);
  assert.equal(world.sent('POST', '/v1/claims'), 0);
  assert.deepEqual([person.config().paused, state().two_lines?.went_on], [true, false]);
  assert.equal(state().two_lines?.proof.length, 2, 'both stay as a proof');
  assert.equal(store.lines().length, 2, 'what this computer knew stays');
  const { first: said } = await howItGoes(new Context(person.deps()));
  assert.match(said.join(' '), /two different versions/);
  const proof = path.join(recordFolder(person.paths), 'two-versions.json');
  assert.ok(text.includes(`nothing in it is about you: ${proof}`));
  assert.equal(JSON.parse(readFileSync(proof, 'utf8')).length, 2);

  // Only the person goes on, and is not stopped again for the same reason. What this computer knew counts again.
  await person.run(['resume']);
  world.now += 3 * DAY;
  assert.match(await status(), /You went on all the same/);
  assert.equal(person.config().paused, false);
  await contribute(person, 'correctness');
  const kept = (await openLine(second, world.config.key.publicKey))!;
  assert.deepEqual(recordNamed(world), { number: 2, digest: kept.digest });

  // A new version of this program says which line was the last one of the old key.
  const fresh = (await generateKey()).key;
  const ends = { number: known.number, digest: known.digest };
  const keys: BoardKeys = [{ key: place.keys[0]!.key, last: ends }, { key: fresh.publicKey }];
  const text2 = await status({ record: { ...place, keys } });
  assert.match(text2, /two different versions/, 'it happened, and nobody may forget it');
  assert.match(
    text2,
    /Since 3 January 2027, 1 line of the public record that .* does not count any more, because/,
  );
  assert.ok(
    existsSync(`${recordFolder(person.paths)}/set-aside.jsonl`),
    'and it stays for whoever wants to see it',
  );

  // Many people leave after an alarm. The proof is not lost by that without a word.
  assert.match(
    (await person.run(['disconnect', '--yes'], [], false)).text,
    /This file stays, with the proof/,
  );
  assert.deepEqual(readdirSync(recordFolder(person.paths)), ['two-versions.json']);
  assert.match(
    (await person.run(['uninstall', '--yes'], [], false)).text,
    /It goes too\. If you want to keep it/,
  );
  assert.ok(!existsSync(proof));
});

test('after resume the record is followed again, and only something new stops the work again', async (t) => {
  const { world, github, person, store, state, status, nextDay } = await reviewed(t);
  const { key } = world.config;
  const read = async (): Promise<void> => {
    world.now = Math.max(world.now, state().next_at);
    await status();
  };
  const other = (number: number, day: string, before: string | null, letter: string): Promise<KeptLine> =>
    signLine(key, { ...{ form: 1, number, day, before }, everything: `sha256:${letter.repeat(64)}` });
  await nextDay(2);
  await read();
  const [one, two] = store.lines() as [KeptLine, KeptLine];
  const changed = await other(1, one.line.day, null, '5');
  const onIt = await other(2, two.line.day, changed.digest, '6');
  const [, second] = github.files.get('2026.jsonl') as [Envelope, Envelope];
  github.files.set('2026.jsonl', [changed.envelope, second]);
  await read();
  assert.equal(person.config().paused, true, 'control');

  await person.run(['resume']);
  // The board goes on, and also builds on what it changed. That is the same story. It writes only while GitHub shows its
  // own lines, so the others are put there afterwards.
  const goOn = async (...more: KeptLine[]): Promise<void> => {
    const honest = github.files.get('2026.jsonl')!.filter((line) => !added.includes(line as Envelope));
    github.files.set('2026.jsonl', [one.envelope, ...honest.slice(1)]);
    await nextDay();
    added.push(...more.map(({ envelope }) => envelope));
    github.files.set('2026.jsonl', [changed.envelope, ...github.files.get('2026.jsonl')!.slice(1), ...added]);
    await read();
  };
  const added: Envelope[] = [];
  await goOn(onIt);
  assert.equal(person.config().paused, false);
  const reached = state().newest!.number;
  assert.ok(reached > 2, 'new lines are stored');
  assert.deepEqual([store.lines().length, state().unclear], [reached, null]);
  await contribute(person, 'correctness');
  assert.deepEqual(recordNamed(world), state().newest);

  // Another line that does not fit is a new alarm, and after "resume" neither of the two comes back.
  const again = await other(2, two.line.day, one.digest, '7');
  await goOn(again);
  assert.deepEqual([person.config().paused, state().two_lines?.went_on], [true, false]);
  await person.run(['resume']);
  await goOn();
  assert.equal(person.config().paused, false);
  assert.ok(state().newest!.number > reached);
});

test('a line for a day far ahead is not kept, and does not decide what is read', async (t) => {
  const { world, github, store, state, status, nextDay } = await reviewed(t);
  const files: string[] = [];
  const answer = github.answer.bind(github);
  github.answer = (url) => {
    files.push(url.pathname.split('/').at(-1)!);
    return answer(url);
  };
  const read = async (): Promise<boolean> => {
    world.now = Math.max(world.now, state().next_at);
    files.length = 0;
    await status();
    // This year, and the next one on its last day.
    return files.includes('2026.jsonl') && files.every((file) => file <= '2027.jsonl');
  };
  await nextDay(2);
  await read();
  const last = store.lines().at(-1)!;
  const far = await signLine(world.config.key, {
    ...{ form: 1, number: 3, day: '2099-01-01', before: last.digest },
    everything: `sha256:${'8'.repeat(64)}`,
  });
  github.files.get('2026.jsonl')!.push(far.envelope);
  for (let time = 0; time < 2; time++) {
    assert.ok(await read(), files.join());
    assert.equal(store.lines().length, 2);
  }

  // Also when it is in the file already, no year of its own is asked for.
  store.saveLines([...store.lines(), far], []);
  assert.ok(await read(), files.join());

  // Without it, the real line with that number is taken and stops nothing.
  store.saveLines(store.lines().slice(0, 2), []);
  github.files.get('2026.jsonl')!.pop();
  await nextDay();
  await read();
  assert.ok(state().newest!.number > 2);
  assert.deepEqual([state().unclear, state().two_lines], [null, null]);
});

test('a receipt that cannot be kept after sending is said, and the result counts as sent', async (t) => {
  const { world, person, place } = await reviewed(t);
  const state = path.join(recordFolder(person.paths), 'state.json');
  const fetcher = person.deps().fetch;
  const breaking: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const answer = await fetcher(request);
    if (request.url.endsWith('/attestation')) {
      rmSync(state, { force: true });
      mkdirSync(state, { recursive: true });
    }
    return answer;
  };
  const { code, text } = await person.run(['work', '--role', 'correctness'], YES, true, {
    record: place,
    fetch: breaking,
  });
  assert.equal(world.sent('POST', '/attestation'), 1);
  assert.equal(code, 0, text);
  assert.match(text, /Your result arrived, but this computer could not keep the receipt/);
  assert.doesNotMatch(text, /ZodError|EISDIR/);
});

test('a result that the board does not show is said after three days, and stops nothing', async (t) => {
  for (const entry of [
    () => Response.json({ proof: null }),
    () => Response.json({ error: { code: 'unprocessable', message: 'no' } }, { status: 422 }),
    () => new Response('no', { status: 500 }),
  ]) {
    const { world, person, board, state, status, nextDay } = await reviewed(t);
    await contribute(person, 'correctness');
    board.entry = entry;
    for (let day = 1; day <= 4; day++) {
      await nextDay();
      world.now = Math.max(world.now, state().next_at);
      const text = await status();
      if (day < 4) assert.match(text, FITS, `day ${day}`);
      else
        assert.match(
          text,
          /The board received your result for acme\/widgets #1 on 28 December 2026 and does not show it in its public record\. It can be a mistake\./,
        );
    }
    assert.equal(person.config().paused, false);
    const { first } = await howItGoes(new Context(person.deps()));
    assert.match(first.join(' '), /does not show it in its public record/);
    // Without the list of the jobs, no name is left here.
    await person.run(['history', '--delete', '--yes']);
    assert.match(await status(), /The board received a result of yours on 28 December 2026/);
    delete board.entry;
    world.now = Math.max(world.now, state().next_at);
    assert.match(await status(), FITS, 'as soon as it is shown, all is well');
  }
});

/** A day with exactly these entries, as the board would sign it. */
async function dayWith(...entries: Receipt[]) {
  const secret = 'a'.repeat(64);
  const leaves = await Promise.all(entries.map(leafOf));
  const inGroup = (group: number): string[] => leaves.filter((leaf) => groupOf(leaf) === group);
  const groups = await Promise.all(
    Array.from({ length: RECORD_GROUPS }, (_, group) => groupDigest(secret, group, inGroup(group))),
  );
  return {
    everything: await everythingOf(groups),
    prove: async (entry: Receipt) => {
      const leaf = await leafOf(entry);
      return proveEntry(secret, leaf, { leaves: inGroup(groupOf(leaf)), groups });
    },
  };
}

test('a late entry is said, both receipts stay, and a receipt for something else is refused', async (t) => {
  const { world, github, person, board, state, status } = await reviewed(t);
  const { key } = world.config;
  await contribute(person, 'correctness');
  const { receipt } = state().sent[0]!.first!;
  const empty = await dayWith();
  let last: KeptLine | null = null;
  const addDay = async (everything = empty.everything): Promise<void> => {
    const at = Date.parse('2026-12-28') + (last?.number ?? 0) * DAY;
    last = await signLine(key, nextLine(last, recordDay(at), everything));
    const file = recordFile(recordDay(at));
    github.files.set(file, [...(github.files.get(file) ?? []), last.envelope]);
    world.now = Math.max(world.now, at + DAY, state().next_at);
  };
  const late = (over: Partial<Receipt>) => (): Promise<Receipt> =>
    Promise.resolve({ ...receipt, received_at: world.now, ...over });
  for (const wrong of [
    { nonce: 'f'.repeat(64) },
    { of: `sha256:${'f'.repeat(64)}` },
    { received_at: Date.parse('2028-01-01') },
    { received_at: receipt.received_at - DAY },
  ]) {
    await addDay();
    board.entry = async () =>
      Response.json({ proof: null, receipt: await signReceipt(key, await late(wrong)()) });
    await status();
    assert.equal(state().sent[0]!.late, null, JSON.stringify(wrong));
  }

  // The board enters it on the day of the fifth question. The line of that day comes one day later.
  await addDay();
  const second = await late({})();
  board.entry = async () => Response.json({ proof: null, receipt: await signReceipt(key, second) });
  assert.doesNotMatch(await status(), /entered it/, 'not yet');
  while (last!.line.day < recordDay(second.received_at)) {
    const isTheDay = recordDay(Date.parse(last!.line.day) + DAY) === recordDay(second.received_at);
    await addDay(isTheDay ? (await dayWith(second)).everything : undefined);
  }
  const { number } = last!;
  board.entry = async () =>
    Response.json({ proof: { number, entry: await (await dayWith(second)).prove(second) } });
  assert.match(
    await status(),
    /The board received your result for acme\/widgets #1 on 28 December 2026 and entered it in its public record only on \d+ January 2027\. It can be a mistake\./,
  );
  const [sent] = state().sent;
  assert.deepEqual([sent!.first!.receipt, sent!.late!.receipt], [receipt, second], 'both stay');
  assert.equal(person.config().paused, false);
});

test('a board that keeps a record and gives no receipt is mentioned, and one without a record is not', async (t) => {
  const { world, person, board, state, status, nextDay } = await reviewed(t);
  board.noReceipt = true;
  await contribute(person, 'correctness');
  assert.deepEqual(state().sent, [], 'nobody knows of a record yet');
  await nextDay();
  world.now = Math.max(world.now, state().next_at);
  assert.match(await status(), FITS);
  await writeAnother(world, person);
  assert.match(
    await status(),
    /The board gave no valid receipt for your result for other\/tools #2 on .*It can be a mistake\./,
  );
});

test('what is not known is said only after three days, and never as an accusation', async (t) => {
  const { world, github, state, status, nextDay } = await reviewed(t);
  await nextDay(3);
  world.now = Math.max(world.now, state().next_at);
  assert.match(await status(), FITS);
  const later = async (days: number): Promise<string> => {
    world.now = Math.max(world.now + days * DAY, state().next_at);
    return status();
  };

  github.status = 503;
  assert.match(await later(1), FITS);
  assert.match(await later(3), /could not be read at GitHub since \d+ January 2027/);
  github.status = 200;

  // The board writes nothing more.
  const text = await later(2);
  assert.match(text, /The public record has stopped\. Its last line is for 30 December 2026\./);
  assert.doesNotMatch(text, /It can be a mistake|does not fit/);

  // Somebody else can write into the files, but not sign.
  const stranger = (await generateKey()).key;
  const line = {
    form: 1,
    number: 1,
    day: '2026-12-28',
    before: null,
    everything: `sha256:${'5'.repeat(64)}`,
  } as const;
  const lines = github.files.get('2026.jsonl')!;
  github.files.set('2026.jsonl', [(await signLine(stranger, line)).envelope, { any: 'thing' }, 7, ...lines]);
  assert.match(await later(1), /has stopped/);
  github.files.set('2026.jsonl', lines);

  // A line is missing on this computer and at GitHub.
  await world.lookAround();
  await world.lookAround();
  await publish(world, github);
  const all = github.files.get('2027.jsonl')!;
  github.files.set('2027.jsonl', all.slice(1));
  assert.doesNotMatch(await later(1), /missing/);
  assert.match(
    await later(3),
    /A line of the public record is missing\. This computer noticed it on .* It can be a mistake\./,
  );
  github.files.set('2027.jsonl', all);
  assert.doesNotMatch(await later(1), /missing/);
});

test('while GitHub does not answer the first time, it is asked once an hour and not with every command', async (t) => {
  const { github, place, state, status, world } = await reviewed(t);
  github.status = 503;
  const asked = async (): Promise<number> => {
    const before = github.asked;
    await status();
    return github.asked - before;
  };
  assert.equal(state().asked_with, null, 'control: nobody has read it yet');
  const once = await asked();
  assert.ok(once > 0);
  assert.deepEqual([await asked(), await asked()], [0, 0]);
  world.now += 60 * 60 * 1000;
  assert.equal(await asked(), once);
  // A program with another key looks at once, because the time was meant for the old ones.
  place.keys = [...place.keys, { key: (await generateKey()).key.publicKey }];
  assert.deepEqual([await asked(), await asked()], [once, 0]);
});

test('the keys of our board stand in two places, and both name the same ones', () => {
  // `check` trusts the first list and the record the second one. On the day of the start both are filled in.
  const trusted: readonly string[] = OUR_BOARD.board_keys;
  const all = KEYS.map(({ key }) => key);
  assert.ok(trusted.every((key) => all.includes(key)));
  assert.ok(all.length === 0 || trusted.includes(all.at(-1)!), 'the newest one');
});

test('whoever leaves takes all of it along, the random numbers most of all', async (t) => {
  for (const args of [['disconnect'], ['uninstall']]) {
    const { world, person, state, status, nextDay } = await reviewed(t);
    await contribute(person, 'correctness');
    await nextDay();
    world.now = Math.max(world.now, state().next_at);
    await status();
    assert.deepEqual(readdirSync(recordFolder(person.paths)).sort(), ['lines.jsonl', 'state.json']);
    await person.run([...args, '--yes'], [], false);
    assert.ok(
      !existsSync(recordFolder(person.paths)) || readdirSync(recordFolder(person.paths)).length === 0,
      args[0],
    );
  }
});

test('no more results are kept than there is room for, also of those that were never found', (t) => {
  const stateDir = tempDir(t);
  const paths = { stateDir, stateLock: path.join(stateDir, 'lock') } as StatePaths;
  const store = new RecordStore(paths);
  const one = (at: number): RecordState['sent'][number] => ({
    ...{ task_id: 'task_abc', role: 'correctness', at, first: null, late: null },
    ...{ asked_since: null, asked_last: null, found: false, found_in: null },
  });
  store.update((state) => {
    state.sent = Array.from({ length: 2001 }, (_, at) => one(at));
  });
  const { sent } = store.load();
  assert.deepEqual([sent.length, sent[0]?.at, sent.at(-1)?.at], [2000, 1, 2000]);
  writeFileSync(path.join(recordFolder(paths), 'state.json'), ' '.repeat(33 * 1024 * 1024));
  assert.deepEqual(store.load().sent, [], 'one that is too large is begun anew');
});

test('the guide says whether it is switched on', () => {
  const guide = readFileSync(`${ROOT}docs/guides/privacy.md`, 'utf8');
  assert.equal(guide.includes('**The public record, once a day.** *Not switched on yet.*'), !RECORD_ON);
});

test('when it is switched off, nobody reads GitHub, keeps a receipt or hears of it', async (t) => {
  const { github, person, nextDay } = await reviewed(t);
  const off = { record: undefined } as unknown as Partial<Deps>;
  await person.run(
    ['work', '--role', 'correctness'],
    [
      [/Do this job now\?/, 'yes'],
      [/Send .* to https/, { pick: /Yes, send/ }],
    ],
    true,
    off,
  );
  await nextDay();
  assert.doesNotMatch((await person.run(['status'], [], false, off)).text, /public record/i);
  assert.equal(github.asked, 0);
  assert.ok(!existsSync(recordFolder(person.paths)));
});
