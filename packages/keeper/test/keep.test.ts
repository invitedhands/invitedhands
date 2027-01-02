import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { follow, type KeptLine, nextLine, signLine } from '../../protocol/src/record.ts';
import { add, Damaged, readOwn } from '../src/files.ts';
import {
  type Around,
  BOARD,
  COPY,
  DAY,
  FIRST,
  filesOf,
  folderOf,
  morningAfter,
  newKey,
  nothing,
  readFiles,
  recordOf,
  run,
  type Seen,
  sent,
} from './helpers.ts';

const key = await newKey();
const keys = [{ key: key.publicKey }];
const real = await recordOf(key, 8);
const NOW = morningAfter(real[7]!);
const numbers = (lines: readonly KeptLine[]): number[] => lines.map(({ number }) => number);
const isRed = ({ problem }: Seen): boolean => (problem?.red ?? null) !== null;

test('an empty repository gets the whole record, one file for each year, and then nothing twice', async () => {
  const long = await recordOf(key, 130);
  const folder = folderOf(keys, { '2025.jsonl': '' });
  const now = morningAfter(long.at(-1)!);
  const all = await run(folder, FIRST, { board: sent(long) }, now);
  assert.equal(all.problem, null);
  assert.equal(all.says, 'Lines 1 to 130 (until 2026-05-08) added.');
  assert.deepEqual(readFiles(folder), filesOf(long));
  assert.deepEqual(
    all.asked,
    [0, 100, 130].map((after) => `${BOARD}/v1/record?after=${after}`),
    'the first repository has nobody to compare itself with',
  );
  const again = await run(folder, FIRST, { board: sent(long) }, now);
  assert.deepEqual([again.added, again.problem], [[], null]);
  assert.equal(again.says, 'Nothing new after line 130 (2026-05-08).');
  assert.deepEqual(readFiles(folder), filesOf(long));
});

test('a new line goes to the end, and every letter before it stays', async () => {
  const folder = folderOf(keys, filesOf(real.slice(0, 7)));
  const before = readFiles(folder)['2026.jsonl']!;
  const found = await run(folder, FIRST, { board: sent(real) }, NOW);
  assert.equal(found.says, 'Line 8 (2026-01-06) added.');
  assert.ok(readFiles(folder)['2026.jsonl']!.startsWith(before));
  assert.deepEqual(readFiles(folder), filesOf(real));
});

test('what somebody else signed or damaged is passed over, and a new key needs a person', async () => {
  const strange = await recordOf(await newKey(), 8);
  const bent = { ...real[7]!.envelope, payload: strange[7]!.envelope.payload };
  const nonsense = [null, 7, {}, 'x', bent, ...sent(strange)];
  const folder = folderOf(keys, filesOf(real.slice(0, 7)));
  const mixed = [...sent(real.slice(0, 7)), ...nonsense, real[7]!.envelope];
  assert.equal((await run(folder, FIRST, { board: mixed }, NOW)).problem, null);
  assert.deepEqual(readFiles(folder), filesOf(real));

  const only = await run(folder, FIRST, { board: [...sent(real), ...sent(strange)] }, NOW);
  assert.ok(isRed(only));
  assert.match(only.problem!.title, /a key that is not in settings\.json \(after line 8\)/);
  assert.deepEqual(readFiles(folder), filesOf(real));
});

test('a second story of the noticeboard is not taken, and the issue holds the proof', async () => {
  const other = await recordOf(key, 1, real.slice(0, 7));
  const changed = await signLine(key, { ...nextLine(real[6]!, '2026-01-06', real[0]!.digest) });
  for (const second of [
    { lines: [changed], named: '8 and 8' },
    // It names a line before it that nobody has seen.
    { lines: await recordOf(key, 1, [...real.slice(0, 7), changed]), named: '8 and 9' },
  ]) {
    const folder = folderOf(keys, filesOf([...real.slice(0, 7), other[7]!]));
    const board = (): Response => Response.json({ lines: sent([second.lines.at(-1)!]) });
    const found = await run(folder, FIRST, { board }, NOW + DAY);
    assert.ok(isRed(found));
    assert.deepEqual([found.added, readFiles(folder)], [[], filesOf(real)]);
    assert.ok(found.asked.length <= 2, 'whoever sends the same again is not asked again');
    assert.ok(found.problem!.title.includes(second.named), found.problem!.title);
    const proof = found.problem!.text.match(/^\{.*\}$/gm)!.map((line) => JSON.parse(line) as unknown);
    assert.equal((await follow([], proof, keys, NOW + DAY)).state, 'two_lines');
  }
  // The noticeboard and the first repository show the same two. One issue is enough.
  const both = { board: () => Response.json({ lines: [changed.envelope] }), first: filesOf([changed]) };
  const once = await run(folderOf(keys, filesOf(real)), COPY, both, NOW);
  assert.equal(once.problems.length, 1);
  // Somebody put the second one into the file by hand.
  const folder = folderOf(keys, filesOf([...real, changed]));
  const found = await run(folder, FIRST, { board: sent(real) }, NOW);
  assert.deepEqual([found.added, isRed(found)], [[], true]);
  assert.match(found.problem!.text, /shown by a file of this repository/);
});

test('what comes behind a gap is kept and does not count, and nothing is taken for a day to come', async () => {
  const early = nextLine(real[5]!, '2026-01-05', nothing);
  const leftOut = await signLine(key, { ...early, day: '2026-01-06' });
  const cases: { board: unknown[]; now?: number; behind: KeptLine[]; why: RegExp }[] = [
    {
      board: [...sent(real.slice(0, 6)), real[7]!.envelope],
      behind: [real[7]!],
      why: /a line in between is missing/,
    },
    {
      board: [...sent(real.slice(0, 6)), leftOut.envelope, leftOut.envelope],
      behind: [leftOut],
      why: /signed no line for the day after/,
    },
    { board: sent(real), now: NOW - 3 * DAY, behind: [], why: /a day that has not come yet/ },
  ];
  for (const { board, now = NOW, behind, why } of cases) {
    const folder = folderOf(keys, filesOf(real.slice(0, 4)));
    const found = await run(folder, FIRST, { board }, now);
    assert.ok(isRed(found));
    assert.match(found.problem!.text, why);
    assert.equal(found.problem!.title, 'The record does not go on after line 6');
    assert.deepEqual(found.added, [real[4], real[5], ...behind]);
    assert.deepEqual(readFiles(folder), filesOf([...real.slice(0, 6), ...behind]));
    // The next day it says the same, so there is no second issue.
    const again = await run(folder, FIRST, { board }, now);
    assert.deepEqual([again.added, again.problems], [[], found.problems]);
  }
  const nobody = await run(folderOf(keys, {}), FIRST, { board: [real[3]!.envelope] }, NOW);
  assert.equal(nobody.problem!.title, 'The record does not begin with line 1');
});

test('behind a gap every line of a day that has passed is kept, whatever its number is', async () => {
  const signed = async (number: number, day: string): Promise<unknown> =>
    (await signLine(key, { ...nextLine(real[0]!, '2025-12-31', nothing), number, day })).envelope;
  // Line 6 is for 4 January, and it is 7 January now.
  for (const [has, number, day, kept] of [
    [6, 9, '2026-01-05', true],
    [6, 10_000, '2026-01-06', true],
    [6, 8, '2026-01-04', false],
    [6, 9, '2026-01-08', false],
    [0, 9, '2025-01-02', true],
    [0, 9, '2024-12-31', false],
  ] as const) {
    const folder = folderOf(keys, filesOf(real.slice(0, has)));
    const line = await signed(number, day);
    const found = await run(folder, FIRST, { board: () => Response.json({ lines: [line] }) }, NOW);
    assert.ok(isRed(found));
    assert.deepEqual(numbers(found.added), kept ? [number] : [], `line ${number}, ${day}`);
  }
});

test('a line behind a gap is compared like every other one', async () => {
  const has = [...real.slice(0, 6), real[7]!];
  const changed = await signLine(key, nextLine(real[6]!, '2026-01-06', real[0]!.digest));
  const silent = (): Error => new Error('no connection');
  // The noticeboard fills the gap, and tells another story after it.
  const folder = folderOf(keys, filesOf(has));
  const late = await run(folder, FIRST, { board: sent([...real.slice(0, 7), changed]) }, NOW);
  assert.equal(late.problem?.title, 'Two signed lines do not fit together (8 and 8)');
  assert.deepEqual([late.added, readFiles(folder)], [[], filesOf(has)]);
  // The first repository shows another one.
  const other = filesOf([...real.slice(0, 6), changed]);
  const fresh = folderOf(keys, filesOf(real.slice(0, 6)));
  const { problems } = await run(fresh, COPY, { board: sent(has), first: other }, NOW);
  assert.deepEqual(
    problems.map(({ title }) => title),
    ['The record does not go on after line 6', 'Two signed lines do not fit together (8 and 8)'],
  );
  const two = await run(folderOf(keys, filesOf(has)), COPY, { board: silent, first: other }, NOW);
  assert.equal(two.problem?.title, 'Two signed lines do not fit together (8 and 8)');
  // It has lost it.
  const without = { board: sent(has), first: filesOf(real.slice(0, 6)) };
  const lost = await run(folderOf(keys, filesOf(has)), COPY, without, NOW + 6 * DAY);
  assert.ok(lost.problems.some(({ title }) => title === `Line 8 is not in ${FIRST} any more`));
  // Only the first repository has it.
  const only = { board: sent(real.slice(0, 6)), first: filesOf(has) };
  const copy = folderOf(keys, filesOf(real.slice(0, 6)));
  assert.deepEqual(numbers((await run(copy, COPY, only, NOW)).added), [8]);
  // Then somebody fills the gap.
  const whole = await run(copy, COPY, { board: sent(real), first: filesOf(real) }, NOW);
  assert.deepEqual([numbers(whole.added), whole.problem], [[7], null]);
});

test('lines behind a gap show that the record goes on, and stand in their order', async () => {
  const folder = folderOf(keys, filesOf(real.slice(0, 2)));
  const board = (): Response => Response.json({ lines: sent([real[7]!, real[6]!]) });
  const found = await run(folder, FIRST, { board }, NOW);
  assert.match(found.says, /^Lines 7 to 8 \(until 2026-01-06\) added\./);
  // Line 2 is a week old, and nobody says that the record has stopped.
  assert.deepEqual(
    found.problems.map(({ title }) => title),
    ['The record does not go on after line 2'],
  );
});

test('a noticeboard that does not answer is no alarm, and after some days people read that the record stopped', async () => {
  const silent: Around['board'][] = [
    () => new Error('no connection'),
    () => new Response('', { status: 503 }),
    () => new Response('{"error":"not_found"}', { status: 404 }),
    () => new Response('<h1>Moved</h1>'),
    () => Response.json({ lines: 'none' }),
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
  ];
  for (const board of silent) {
    const folder = folderOf(keys, filesOf(real));
    const found = await run(folder, FIRST, { board }, NOW);
    assert.equal(found.problem, null);
    assert.match(found.says, /The noticeboard did not answer\.$/);
    const later = await run(folder, FIRST, { board }, NOW + 4 * DAY);
    assert.ok(!isRed(later));
    assert.equal(later.problem!.title, 'The record has stopped after line 8');
    assert.match(later.problem!.text, /The noticeboard does not answer/);
  }
  const quiet = await run(folderOf(keys, filesOf(real)), FIRST, { board: sent(real) }, NOW + 4 * DAY);
  assert.match(quiet.problem!.text, /answers, but has no newer line/);
  const busy = await run(folderOf(keys, filesOf(real)), FIRST, { board: silent[0]! }, NOW);
  assert.equal(busy.asked.length, 3, 'asked three times before it gives up');
});

test('a copy sees when the first repository lost a line, and keeps its own', async () => {
  const files = filesOf(real);
  const [, ...rest] = files['2026.jsonl']!.split('\n');
  const big = `${' '.repeat(512 * 1024)}\n${files['2026.jsonl']}`;
  const cases: { first: Around['first']; line: number }[] = [
    { first: { ...files, '2026.jsonl': rest.join('\n') }, line: 3 },
    { first: { '2026.jsonl': files['2026.jsonl']! }, line: 1 },
    { first: {}, line: 1 },
    // Nobody can hide that by a file that no program reads to its end, or by one that is no text.
    { first: { ...files, '2026.jsonl': big }, line: 3 },
    { first: { ...files, '2026.jsonl': new Uint8Array([255, 254, 10]) }, line: 3 },
  ];
  for (const { first, line } of cases) {
    const folder = folderOf(keys, files);
    const found = await run(folder, COPY, { board: sent(real), first }, NOW);
    assert.ok(isRed(found));
    assert.equal(found.problem!.title, `Line ${line} is not in ${FIRST} any more`);
    assert.deepEqual(readFiles(folder), files);
  }
});

test('a copy that is ahead by some days, or cannot reach GitHub, says nothing bad', async () => {
  const board = sent(real);
  const behind = await run(
    folderOf(keys, filesOf(real)),
    COPY,
    { board, first: filesOf(real.slice(0, 5)) },
    NOW,
  );
  assert.equal(behind.problem, null);
  assert.equal(behind.says, 'Nothing new after line 8 (2026-01-06). Compared with the first repository.');
  const silent = [503, 429].map((status) => () => new Response('', { status }));
  for (const first of [() => new Error('no connection'), ...silent]) {
    const found = await run(folderOf(keys, filesOf(real)), COPY, { board, first }, NOW);
    assert.equal(found.problem, null);
    assert.match(found.says, /The first repository could not be read\.$/);
  }
});

test('a noticeboard cannot show one line to the copy and another one to the first repository', async () => {
  const changed = await signLine(key, nextLine(real[6]!, '2026-01-06', real[0]!.digest));
  const folder = folderOf(keys, filesOf(real.slice(0, 7)));
  const first = filesOf([...real.slice(0, 7), changed]);
  const found = await run(folder, COPY, { board: sent(real), first }, NOW);
  assert.ok(isRed(found));
  assert.equal(found.problem!.title, 'Two signed lines do not fit together (8 and 8)');
  assert.ok(found.problem!.text.includes(`shown by ${FIRST}`));
  assert.deepEqual(readFiles(folder), filesOf(real), 'it keeps what the noticeboard gave to it');
});

test('a copy takes a line from the first repository when the noticeboard keeps it back', async () => {
  const folder = folderOf(keys, filesOf(real.slice(0, 6)));
  const found = await run(folder, COPY, { board: sent(real.slice(0, 6)), first: filesOf(real) }, NOW);
  assert.equal(found.problem, null);
  assert.deepEqual(numbers(found.added), [7, 8]);
  assert.deepEqual(readFiles(folder), filesOf(real));
});

test('nothing is added to files that somebody changed by hand, and the place is named', async () => {
  const files = filesOf(real);
  const [one, two, ...rest] = files['2026.jsonl']!.split('\n');
  const text = (...lines: (string | undefined)[]): Record<string, string> => ({
    ...files,
    '2026.jsonl': lines.join('\n'),
  });
  const cases: [Record<string, string>, string][] = [
    [text(one, two!.replace('"payload":"e', '"payload":"f'), ...rest), '2026.jsonl, line 2,'],
    [text(one, '', two, ...rest), '2026.jsonl, line 2,'],
    [text(one, 'hello', two, ...rest), '2026.jsonl, line 2,'],
    [{ ...files, '2026.jsonl': files['2026.jsonl']!.trimEnd() }, '2026.jsonl'],
    [{ ...files, '2027.jsonl': `${one}\n` }, '2027.jsonl, line 1,'],
    [{ ...files, '2026.jsonl': `${files['2026.jsonl']}${' '.repeat(512 * 1024)}\n` }, '2026.jsonl'],
  ];
  const longer = await recordOf(key, 1, real);
  for (const [changed, place] of cases) {
    const folder = folderOf(keys, changed);
    const found = await run(folder, FIRST, { board: sent(longer) }, NOW + DAY);
    assert.ok(isRed(found));
    assert.equal(found.problem!.title, `${place} cannot be read any more`);
    assert.deepEqual([found.added, readFiles(folder)], [[], changed]);
  }
});

test('a line that somebody deleted comes back, at the end of its file', async () => {
  const [one, two, ...rest] = filesOf(real)['2026.jsonl']!.split('\n');
  const folder = folderOf(keys, { ...filesOf(real), '2026.jsonl': [one, ...rest].join('\n') });
  const silent = await run(folder, FIRST, { board: () => new Error('no connection') }, NOW);
  assert.deepEqual([silent.added, silent.problem], [[], null]);
  const found = await run(folder, FIRST, { board: sent(real) }, NOW);
  assert.deepEqual([numbers(found.added), found.problem], [[4], null]);
  assert.deepEqual(readFiles(folder)['2026.jsonl'], [one, ...rest, ''].join('\n').replace(/\n$/, `${two}\n`));
  const again = await run(folder, FIRST, { board: sent(real) }, NOW);
  assert.deepEqual([again.added, again.problem], [[], null]);
});

test('a copy that begins, or was far behind, after a new key gets everything', async () => {
  const fresh = await newKey();
  const long = await recordOf(key, 230);
  const { number, digest } = long[229]!;
  const both = [{ ...keys[0]!, last: { number, digest } }, { key: fresh.publicKey }];
  const all = await recordOf(fresh, 2, long);
  for (const has of [0, 8, 229]) {
    const folder = folderOf(both, filesOf(long.slice(0, has)));
    const found = await run(folder, FIRST, { board: sent(all) }, morningAfter(all.at(-1)!));
    assert.deepEqual([found.added.length, found.problem], [232 - has, null]);
    assert.deepEqual(readFiles(folder), filesOf(all));
  }
  // The noticeboard is silent, and the first repository has the rest.
  const folder = folderOf(both, filesOf(long.slice(0, 200)));
  const around = { board: () => new Error('no connection'), first: filesOf(all) };
  const found = await run(folder, COPY, around, morningAfter(all.at(-1)!));
  assert.deepEqual([found.added.length, found.problem], [32, null]);
  // Nobody answers. Then the newest line is the newest one here.
  const alone = folderOf(both, filesOf(long.slice(0, 229)));
  const nobody = await run(alone, FIRST, { board: around.board }, morningAfter(long[229]!));
  assert.equal(nobody.problem, null);
  assert.match(nobody.says, /^Nothing new after line 229 .* did not answer\.$/);
  // It answers, and nobody has the last line of the old key.
  const missing = await run(alone, FIRST, { board: sent(long.slice(0, 229)) }, morningAfter(long[229]!));
  assert.equal(missing.problem!.title, 'The record does not go on after line 229');
  // The title stays the same while new lines come, or there would be a new issue each day.
  for (const days of [231, 232]) {
    const board = sent([...all.slice(0, 229), ...all.slice(230, days)]);
    const gap = await run(alone, FIRST, { board }, morningAfter(all[days - 1]!));
    assert.deepEqual([numbers(gap.added), gap.problem!.title], [[days], missing.problem!.title]);
  }
});

test('after a new key the lines of a thief stay in the file and turn it red, and new ones go on', async () => {
  const fresh = await newKey();
  const { number, digest } = real[5]!;
  const both = [{ ...keys[0]!, last: { number, digest } }, { key: fresh.publicKey }];
  const right = await recordOf(fresh, 3, real.slice(0, 6));
  const now = morningAfter(right[8]!);
  const false7 = await signLine(key, nextLine(real[5]!, '2026-01-05', real[0]!.digest));
  const thief = [false7, ...(await recordOf(key, 1, [...real.slice(0, 6), false7])).slice(7)];
  // Without a thief, the noticeboard may have signed the same two lines once more.
  for (const { late, told } of [
    { late: thief, told: '2 lines do not count any more (7 to 8), and others came in their place' },
    { late: real.slice(6), told: undefined },
  ]) {
    const folder = folderOf(both, filesOf([...real.slice(0, 6), ...late]));
    const before = readFiles(folder)['2026.jsonl']!;
    // As long as nothing came in their place, they can still be signed once more.
    for (const board of [() => new Error('no connection'), sent(real.slice(0, 6))])
      assert.equal((await run(folder, FIRST, { board }, now)).problem, null);
    const found = await run(folder, FIRST, { board: sent(right) }, now);
    assert.deepEqual(numbers(found.added), [7, 8, 9]);
    assert.ok(readFiles(folder)['2026.jsonl']!.startsWith(before));
    assert.deepEqual([found.problem?.title, isRed(found)], [told, told !== undefined]);
    const next = await run(folder, FIRST, { board: sent(right) }, now);
    assert.deepEqual([next.added, next.problem?.title], [[], told]);
    const stopped = await run(folder, FIRST, { board: sent(right) }, now + 9 * DAY);
    const titles = stopped.problems.map(({ title }) => title);
    assert.deepEqual(titles, [...(told ? [told] : []), 'The record has stopped after line 9']);
  }
});

test('an answer without an end is not read to its end', async () => {
  let sentBytes = 0;
  const endless = (): Response =>
    new Response(
      new ReadableStream({
        pull(stream) {
          sentBytes += 65_536;
          if (sentBytes > 50_000_000) stream.close();
          else stream.enqueue(new Uint8Array(65_536).fill(32));
        },
      }),
    );
  const folder = folderOf(keys, filesOf(real));
  await run(folder, COPY, { board: endless, first: endless }, NOW);
  assert.ok(sentBytes < 5_000_000, `${sentBytes} bytes were read`);
});

test('a file never grows beyond what every program reads', async () => {
  const folder = folderOf(keys, {});
  const spaces = ' '.repeat(512 * 1024 - 700);
  add(folder, [real[2]!]);
  appendFileSync(path.join(folder, '2026.jsonl'), spaces);
  assert.throws(() => add(folder, real.slice(3, 6)), /2026\.jsonl is full/);
  assert.ok(statSync(path.join(folder, '2026.jsonl')).size <= 512 * 1024);
});

test('without a noticeboard in the settings, or with something wrong there, it does nothing', async () => {
  const right = JSON.parse(readFileSync(path.join(folderOf(keys, {}), 'settings.json'), 'utf8')) as object;
  const cases: [string, RegExp][] = [
    [readFileSync('packages/keeper/repository/settings.json', 'utf8'), /names no noticeboard yet/],
    [JSON.stringify({ ...right, board: 'http://board.example' }), /look at "board"/],
    [JSON.stringify({ ...right, keys: [] }), /look at "keys"/],
    [JSON.stringify({ ...right, keys: [...keys, ...keys] }), /look at "keys"/],
    [JSON.stringify({ ...right, first: 'https://github.com/a/b' }), /look at "first"/],
  ];
  for (const [text, why] of cases) {
    const folder = folderOf(keys, { '2025.jsonl': '' });
    writeFileSync(path.join(folder, 'settings.json'), text);
    await assert.rejects(run(folder, FIRST, { board: sent(real) }, NOW), why);
    assert.deepEqual(readFiles(folder), { '2025.jsonl': '' });
  }
});

test('an answer that sends elsewhere or wants us to wait accuses the first repository of nothing', async () => {
  const headers = { location: `https://raw.githubusercontent.com/somebody/else/HEAD/2026.jsonl` };
  for (const status of [301, 302, 307, 403, 429, 500]) {
    const first = (): Response => new Response(null, { status, headers });
    const found = await run(folderOf(keys, filesOf(real)), COPY, { board: sent(real), first }, NOW);
    assert.equal(found.problem, null, String(status));
    assert.match(found.says, /The first repository could not be read\.$/);
  }
});

test('after a new key, what came in the place of old lines is told also behind a gap', async () => {
  const fresh = await newKey();
  const { number, digest } = real[3]!;
  const both = [{ ...keys[0]!, last: { number, digest } }, { key: fresh.publicKey }];
  const right = real.slice(0, 4);
  for (const { line } of real.slice(4))
    right.push(await signLine(fresh, nextLine(right.at(-1)!, line.day, real[0]!.digest)));
  const board = sent([...right.slice(0, 4), ...right.slice(5)]);
  const folder = folderOf(both, filesOf(real));
  for (let time = 0; time < 2; time++) {
    const found = await run(folder, FIRST, { board }, morningAfter(right[7]!));
    const titles = found.problems.map(({ title }) => title);
    const replaced = '4 lines do not count any more (5 to 8), and others came in their place';
    assert.ok(titles.includes('The record does not go on after line 4'), titles.join());
    assert.ok(titles.includes(replaced), titles.join());
    const { text } = found.problems.find(({ title }) => title === replaced)!;
    assert.ok(text.includes(real[5]!.envelope.payload) && text.includes(right[5]!.envelope.payload));
  }
});

test('a new copy in a later year reads every earlier year of the first repository', async () => {
  const first = filesOf(real);
  const now = Date.parse('2027-01-02T02:00:00Z');
  for (const board of [sent([]), (): Error => new Error('no connection')]) {
    const folder = folderOf(keys, {});
    const found = await run(folder, COPY, { board, first }, now);
    assert.deepEqual(numbers(found.added), numbers(real));
    assert.deepEqual(
      found.problems.map(({ title }) => title),
      ['The record has stopped after line 8'],
    );
    assert.deepEqual(readFiles(folder), first);
    for (const year of [2025, 2026, 2027])
      assert.ok(
        found.asked.some((url) => url.endsWith(`/${year}.jsonl`)),
        `${year}`,
      );
  }
});

test('a new copy gets the lines of an earlier year when the noticeboard has only later ones', async () => {
  // The first two lines are of 2025.
  const long = await recordOf(key, 4);
  const first = filesOf(long);
  for (const board of [sent([]), () => Response.json({ lines: sent(long.slice(1)) })]) {
    const folder = folderOf(keys, {});
    const found = await run(folder, COPY, { board, first }, morningAfter(long.at(-1)!));
    assert.deepEqual(numbers(found.added), numbers(long));
    assert.deepEqual(readFiles(folder), first);
    assert.ok(found.asked.some((url) => url.endsWith('/2025.jsonl')));
  }
});

/** Windows lets only some people make a link. */
function linked(target: string, link: string): boolean {
  try {
    symlinkSync(target, link);
    return true;
  } catch (error) {
    if (process.platform !== 'win32') throw error;
    return false;
  }
}

test('a file of a year that is a link is neither read nor written to', async (t) => {
  const folder = folderOf(keys, filesOf(real.slice(0, 7)));
  const file = path.join(folder, '2026.jsonl');
  const target = path.join(folder, 'elsewhere.txt');
  renameSync(file, target);
  if (!linked(target, file)) return t.skip('no link can be made here');
  const before = readFileSync(target, 'utf8');
  await assert.rejects(readOwn(folder, keys), Damaged);
  assert.throws(() => add(folder, [real[7]!]), Damaged);
  const found = await run(folder, FIRST, { board: sent(real) }, NOW);
  assert.equal(found.problem!.title, '2026.jsonl cannot be read any more');
  assert.equal(readFileSync(target, 'utf8'), before);
  // Also one that leads nowhere yet makes no file.
  const nowhere = path.join(folder, 'not-there.txt');
  symlinkSync(nowhere, path.join(folder, '2025.jsonl.new'));
  renameSync(path.join(folder, '2025.jsonl.new'), path.join(folder, '2025.jsonl'));
  const [first] = await recordOf(key, 1);
  assert.throws(() => add(folder, [first!]), /2025\.jsonl cannot be read any more/);
  assert.ok(!existsSync(nowhere));
});
