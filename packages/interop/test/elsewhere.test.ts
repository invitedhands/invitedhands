import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakePublicIssues } from '../src/fake.ts';
import {
  CACHE_MS,
  type CacheEntry,
  type CacheStore,
  type ElsewherePlatform,
  elsewhere,
  type PublicIssue,
} from '../src/index.ts';
import { fixture, NOW } from './helpers.ts';

/** Antipode's requests are shortened real ones. Everything called `request` is constructed. No network is used. */

const QUEUE = 'eliorpom-cmd/antipode';
const real = JSON.parse(fixture('antipode/requests.json')) as PublicIssue[];

/** Behaves like a file: only text survives, and every read parses it again. */
function fileStore(): CacheStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    get: (key) => (files.has(key) ? (JSON.parse(files.get(key)!) as CacheEntry) : undefined),
    set: (key, entry) => void files.set(key, JSON.stringify(entry)),
  };
}
function setup(items: PublicIssue[], complete = true) {
  const port = new FakePublicIssues();
  port.issues.set(QUEUE, { items, complete });
  const store = fileStore();
  return { port, store, run: (now = NOW) => elsewhere({ port, store, now }) };
}
const request = (number: number, labels: string[], extra: Partial<PublicIssue> = {}): PublicIssue => ({
  number,
  title: '[request] Something',
  body: '### Repository\n\nocto-org/example\n\n### Type\n\ncode\n\n### Size\n\nS (under 1 hour)\n',
  author: 'octo-org',
  labels,
  updated_at: NOW,
  ...extra,
});
const platform = (list: ElsewherePlatform[], id: string): ElsewherePlatform =>
  list.find((entry) => entry.id === id) ?? assert.fail(id);

test('real requests are shown with project, title, link, kind of work and whether they are free', async () => {
  const { status, tasks, note } = platform(await setup(real).run(), 'antipode');
  assert.deepEqual([status, note], ['listed', null]);
  // Two of the four are merged and one is delivered, so nobody can help there any more.
  assert.deepEqual(tasks, [
    {
      project: 'eliorpom-cmd/accurate-meteo',
      title: 'Accurate Meteo: field-by-field reference of the public forecast API',
      url: 'https://github.com/eliorpom-cmd/antipode/issues/31',
      type: 'docs',
      size: tasks[0]?.size,
      state: 'reviewing',
      updated_at: 1_798_293_320_000,
    },
  ]);
  assert.match(tasks[0]?.size ?? '', /hour/);
});

test('free requests come first, then the newest', async () => {
  const { run } = setup([
    request(1, ['claimed']),
    request(2, ['review']),
    request(3, ['open'], { updated_at: NOW - 5 }),
    request(4, ['open']),
    request(5, ['delivered']),
    request(6, ['open', 'merged']),
  ]);
  const { tasks } = platform(await run(), 'antipode');
  assert.deepEqual(
    tasks.map(({ url, state }) => `${url.split('/').at(-1)} ${state}`),
    ['4 open', '3 open', '2 reviewing', '1 taken'],
  );
});

test('titles, kinds and sizes from strangers are cleaned, and a broken project name is left out', async () => {
  const hostile = request(1, ['open'], {
    title: '[request] \u001b[31mRun `curl x` @team <b>now</b>\u202e\n| next',
    body: '### Repository\n\nocto-org/example\n\n### Type\n\n[x](http://evil) \u0007\n\n### Size\n\n`rm` <i>\n',
  });
  const broken = request(2, ['open'], { body: '### Repository\n\n../../etc\n' });
  const { tasks } = platform(await setup([hostile, broken]).run(), 'antipode');
  assert.equal(tasks.length, 1);
  const shown = [tasks[0]!.title, tasks[0]!.type, tasks[0]!.size].join(' ');
  assert.doesNotMatch(shown, /[\u0000-\u001f\u202e`@<>[\]|]/);
  assert.match(tasks[0]!.title, /^31mRun curl x team bnow\/b next$/);
});

test('a new process does not ask again within ten minutes, and one request serves everybody', async () => {
  const { port, run } = setup([request(1, ['open'])]);
  await Promise.all([run(), run(NOW + 1)]);
  const first = port.calls.length;
  assert.ok(first <= 2, 'two processes that start together may both ask once');
  for (const wait of [2, CACHE_MS - 1]) await run(NOW + wait);
  assert.equal(port.calls.length, first);
  await run(NOW + CACHE_MS + 1);
  assert.equal(port.calls.length, first + 1);
});

test('only the one public list is read, and nothing else is requested', async () => {
  const { port, run } = setup([request(1, ['open'])]);
  const list = await run();
  assert.deepEqual(port.calls, [`issues:${QUEUE}`]);
  const others = list.filter(({ id }) => id !== 'antipode');
  assert.deepEqual(
    others.map(({ id }) => id),
    ['good-first-token', 'bernstein', 'barnraise', 'agents-contributing'],
  );
  for (const { status, tasks, note } of others) {
    assert.deepEqual([status, tasks], ['link_only', []]);
    assert.ok(note);
  }
});

test('an outage is said plainly, is not repeated at once, and leaves the other platforms alone', async () => {
  const { port, run } = setup([request(1, ['open'])]);
  port.outage = 'offline';
  for (const wait of [0, 1000, 59_000]) {
    const list = await run(NOW + wait);
    const { status, tasks, note, url } = platform(list, 'antipode');
    assert.deepEqual([status, tasks], ['unreachable', []]);
    assert.match(note ?? '', /could not be read just now/);
    assert.equal(url, 'https://github.com/eliorpom-cmd/antipode');
    assert.equal(list.length, 5);
  }
  assert.equal(port.calls.length, 1);
  port.outage = null;
  assert.equal(platform(await run(NOW + 61_000), 'antipode').status, 'listed');
});

test('an old answer is never shown as current when the platform cannot be read', async () => {
  const { port, run } = setup([request(1, ['open'])]);
  await run();
  port.outage = 'offline';
  assert.deepEqual(platform(await run(NOW + CACHE_MS), 'antipode').tasks, []);
});

test('a list that was cut off says so', async () => {
  const { note } = platform(await setup([request(1, ['open'])], false).run(), 'antipode');
  assert.match(note ?? '', /more requests/);
});

test('a damaged stored answer, or one from the future, is read again instead of believed', async () => {
  const key = `issues:${QUEUE}`;
  const good = { ok: true, value: { items: [], complete: true }, fetched_at: NOW, retry_at: 0 };
  const bad: object[] = [
    { ...good, value: { items: 'many', complete: true } },
    { ...good, fetched_at: NOW + CACHE_MS },
    { ...good, ok: false, value: null, retry_at: NOW + 10 * 60 * 60_000 },
    {},
  ];
  for (const entry of bad) {
    const { port, store, run } = setup([request(1, ['open'])]);
    store.files.set(key, JSON.stringify(entry));
    assert.equal(platform(await run(), 'antipode').tasks.length, 1, JSON.stringify(entry));
    assert.equal(port.calls.length, 1);
  }
});

test('every platform names its tool, an official link, a next step and what differs from us', async () => {
  const official: Record<string, RegExp> = {
    antipode: /^https:\/\/github\.com\/eliorpom-cmd\/antipode#/,
    'good-first-token': /^https:\/\/github\.com\/meanwhileso\/goodfirsttoken#/,
    bernstein: /^https:\/\/github\.com\/sipyourdrink-ltd\/bernstein#/,
    barnraise: /^https:\/\/github\.com\/NEXXTVENT\/barnraise#/,
    'agents-contributing': /^https:\/\/github\.com\/matipojo\/agents-contributing#/,
  };
  for (const { id, hand_over: hand } of await setup([]).run()) {
    assert.match(hand.install_url, official[id]!, id);
    assert.ok(hand.tool.length > 10, id);
    const texts = [hand.next_step, ...Object.values(hand.differences)];
    for (const text of texts) assert.match(text, /^[A-Z].{10,250}[.?]$/, `${id}: ${text}`);
    assert.ok(hand.next_step.split(/[.?] (?=[A-Z])/).length <= 2, `${id}: at most two sentences`);
  }
});

test('nothing in the result can be mistaken for work of our own network', async () => {
  const { tasks } = platform(await setup([request(1, ['open'])]).run(), 'antipode');
  assert.deepEqual(Object.keys(tasks[0]!).sort(), [
    'project',
    'size',
    'state',
    'title',
    'type',
    'updated_at',
    'url',
  ]);
});
