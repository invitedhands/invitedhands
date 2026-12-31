import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { DeviceKey } from '@invitedhands/protocol';
import {
  type BoardKeys,
  type KeptLine,
  nextLine,
  type RecordLine,
  recordDay,
  signLine,
} from '@invitedhands/protocol/record';
import { keep } from '../../../packages/keeper/src/keep.ts';
import {
  BOARD,
  COPY,
  DAY,
  FIRST,
  filesOf,
  folderOf,
  morningAfter,
  newKey,
  run,
  type Seen,
  sent,
} from '../../../packages/keeper/test/helpers.ts';

/**
 * The keeper of the public record: a board that cheats, a new key, and a copy that belongs to somebody outside. GitHub is made up, and so is every key.
 */

/** Unlike the lines of the keeper's own tests, no two of these say the same about their day. */
async function days(key: DeviceKey, count: number, before: readonly KeptLine[] = []): Promise<KeptLine[]> {
  const lines = [...before];
  for (let made = 0; made < count; made++) {
    const last = lines.at(-1) ?? null;
    const day = last ? recordDay(Date.parse(last.line.day) + DAY) : '2025-12-30';
    lines.push(await signLine(key, nextLine(last, day, `sha256:${randomBytes(32).toString('hex')}`)));
  }
  return lines;
}
const [old, fresh] = [await newKey(), await newKey()];
const real = await days(old, 40);
/** The settings that the project publishes for its new key: where the old one ends, and the new one. */
const after = ({ number, digest }: KeptLine): BoardKeys => [
  { key: old.publicKey, last: { number, digest } },
  { key: fresh.publicKey },
];
const isRed = ({ problem }: Seen): boolean => (problem?.red ?? null) !== null;
/** The noticeboard and the first repository tell the same, because one person runs both. */
const visit = (folder: string, lines: readonly KeptLine[]) =>
  run(folder, COPY, { board: sent(lines), first: filesOf(lines) }, morningAfter(lines.at(-1)!));

test('control: a copy that has everything follows a new key', async () => {
  const lines = await days(fresh, 2, real);
  const found = await visit(folderOf(after(real[39]!), filesOf(real)), lines);
  assert.deepEqual([found.added.length, found.problem], [2, null]);
});

test('control: without the new settings, a copy sees that the past was written anew', async () => {
  const lines = await days(fresh, 11, real.slice(0, 30));
  const found = await visit(folderOf([{ key: old.publicKey }], filesOf(real)), lines);
  assert.ok(isRed(found), found.says);
});

test('a new key does not let anybody write the last weeks anew without an alarm in every copy', async () => {
  // "The old key was stolen five weeks ago." The copy fetched these lines from the noticeboard, day by day.
  const lines = await days(fresh, 37, real.slice(0, 4));
  const found = await visit(folderOf(after(real[3]!), filesOf(real)), lines);
  assert.match(found.problem?.title ?? '', /36 lines/, 'control: it knows');
  assert.ok(isRed(found), `it is green, and says: ${found.problem?.text.split('\n\n')[0]}`);
});

test('a copy that was behind when the new key came goes on, and accuses nobody', async () => {
  const lines = await days(fresh, 2, real);
  for (const has of [39, 20, 0]) {
    const folder = folderOf(after(real[39]!), filesOf(real.slice(0, has)));
    const found = await visit(folder, lines);
    assert.deepEqual(
      [found.added.length, found.problem?.title],
      [42 - has, undefined],
      `it had ${has} lines`,
    );
  }
});

test('a new key that names another line than the one in the copy is not called a damaged file', async () => {
  const told = await days(old, 10, real.slice(0, 30));
  const lines = await days(fresh, 2, told);
  const found = await visit(folderOf(after(told[39]!), filesOf(real)), lines);
  assert.ok(isRed(found), 'control');
  // This is the strongest sign of a changed past. Now its owner reads that somebody has their password.
  assert.doesNotMatch(found.problem!.text, /by hand|password/);
});

test('whoever keeps a copy learns that strangers can write issues there, too', async () => {
  const readme = readFileSync('packages/keeper/repository/README.md', 'utf8');
  // The name that GitHub shows next to the issues of this program. Nobody else can have it.
  assert.match(readme, /github-actions/);
  const lines = await days(fresh, 1, real);
  const found = await visit(folderOf([{ key: old.publicKey }], filesOf(real)), lines);
  // One issue for each title, also when the first one was closed years ago.
  assert.match(found.problem!.title, /40/);
});

test('a board that left out one day is still held to every line after it, in the copies as well', async () => {
  const had = real.slice(0, 30);
  /** One day is missing, and after that everything is in order again. */
  const goingOn = async (): Promise<KeptLine[]> => {
    const last = had.at(-1)!;
    const next = await signLine(old, {
      ...{ form: 1, number: 31, day: recordDay(Date.parse(last.line.day) + 2 * DAY), before: last.digest },
      everything: `sha256:${randomBytes(32).toString('hex')}`,
    });
    return days(old, 5, [...had, next]);
  };
  const folder = folderOf([{ key: old.publicKey }], filesOf(had));
  const first = await visit(folder, await goingOn());
  assert.match(first.problem?.title ?? '', /does not go on after line 30/, 'control');
  // The owner read that it can be a mistake, and closed the issue. Then the board writes these six days anew.
  const second = await visit(folder, await goingOn());
  assert.deepEqual(
    second.problems.map(({ title }) => title).filter((title) => title.startsWith('Two signed lines')).length,
    1,
    second.says,
  );
});

/** What the noticeboard answers here goes by the number of each line, as it does in the real one. */
async function visitAt(folder: string, lines: readonly KeptLine[], first: readonly KeptLine[], now: number) {
  const files: Record<string, string> = filesOf(first);
  const net = async (address: string | URL | Request): Promise<Response> => {
    const url = new URL(String(address));
    if (url.origin === BOARD) {
      const after = Number(url.searchParams.get('after'));
      return Response.json({ lines: sent(lines.filter(({ number }) => number > after).slice(0, 100)) });
    }
    return new Response(files[url.pathname.replace(`/${FIRST}/HEAD/`, '')] ?? '');
  };
  return keep({ folder, repository: COPY, now, fetch: net as typeof fetch, pause: async () => {} });
}

test('a board that jumps ahead in its numbers is held to every line after that, too', async () => {
  const had = real.slice(0, 30);
  /** No day is missing, but the numbers go on somewhere else. */
  const jumping = async (by: number): Promise<KeptLine[]> => {
    const last = had.at(-1)!;
    const next = await signLine(old, {
      ...{ form: 1, number: 31 + by, day: recordDay(Date.parse(last.line.day) + DAY), before: last.digest },
      everything: `sha256:${randomBytes(32).toString('hex')}`,
    });
    return days(old, 5, [...had, next]);
  };
  for (const [by, then] of [
    [1, 1],
    [1, 3],
    [10_000, 10_000],
    [10_000, 20_000],
  ] as const) {
    const folder = folderOf([{ key: old.publicKey }], filesOf(had));
    const [one, other] = [await jumping(by), await jumping(then)];
    const now = morningAfter(one.at(-1)!);
    const first = await visitAt(folder, one, one, now);
    assert.match(first.problems[0]?.title ?? '', /does not go on after line 30/, 'control');
    const second = await visitAt(folder, other, other, now);
    assert.match(second.problems[0]?.title ?? '', /^Two signed lines/, `${by}, then ${then}: ${second.says}`);
  }
});

test('nobody can fill the files of a copy that is behind when a new key comes', async () => {
  // Numbers up to the last one of the old key do not count when the new key signs them, so two of them are no alarm.
  const many: KeptLine[] = [];
  const { line } = real[20]!;
  for (let at = 0; at < 150; at++)
    many.push(
      await signLine(fresh, { ...line, number: 21 + (at % 20), before: digestLike(at) } as RecordLine),
    );
  const folder = folderOf(after(real[39]!), filesOf(real.slice(0, 20)));
  const { added } = await visitAt(folder, many, real.slice(0, 20), morningAfter(real[39]!));
  assert.ok(added.length <= 20, `${added.length} lines for 20 days`);
});
const digestLike = (at: number): string => `sha256:${at.toString(16).padStart(64, '0')}`;

test('a new key that signs the same days once more is no alarm, and a second new key hides nothing', async () => {
  // The end was named some days too early. So the new key signs those days again, word for word.
  const again = [...real.slice(0, 35)];
  for (const { line } of real.slice(35)) again.push(await signLine(fresh, line as never));
  const folder = folderOf(after(real[34]!), filesOf(real));
  const same = await visit(folder, again);
  assert.deepEqual([same.problems, same.added.length], [[], 5], same.says);

  const third = await newKey();
  const ends = (line: KeptLine) => ({ number: line.number, digest: line.digest });
  const keys: BoardKeys = [
    { key: old.publicKey, last: ends(again[34]!) },
    { key: fresh.publicKey, last: ends(again[36]!) },
    { key: third.publicKey },
  ];
  const anew = await days(third, 5, again.slice(0, 37));
  const later = await visit(folderOf(keys, filesOf(again)), anew);
  assert.match(later.problem?.title ?? '', /^3 lines .*38 to 40/, later.says);
  assert.ok(isRed(later));
});
