import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakePublicIssues } from '../src/fake.ts';
import {
  CACHE_MS,
  type CacheEntry,
  checkReservations,
  type Page,
  PortCache,
  type PublicIssue,
  type Reservation,
  type Target,
} from '../src/index.ts';
import { files, fixture, HOUR, issue, NOW } from './helpers.ts';

const QUEUE = 'eliorpom-cmd/antipode';
const CLAIM = '<!-- bernstein:volunteer:claim -->\nVolunteering via bernstein';

/** Constructed in the shape of the captured requests. */
const request = (number: number, repository: string, labels: string[], text = ''): PublicIssue => ({
  number,
  title: '[request] Work',
  body: `### Repository\n\n${repository}\n\n### Goal\n\n${text}\n`,
  author: 'octo-org',
  labels,
  updated_at: NOW,
});

const target = (extra: Partial<Target> = {}): Target => ({
  repo: { owner: 'octo-org', name: 'example' },
  issue: issue(),
  files: files(),
  ...extra,
});

function setup(queue: PublicIssue[] = [], complete = true) {
  const port = new FakePublicIssues();
  port.issues.set(QUEUE, { items: queue, complete });
  return { port, cache: new PortCache(port) };
}

type Outcome = Extract<Reservation, { may_lease: false }>['outcome'] | 'free';
/** The reason, or an empty text when the way is free. */
function as(result: Reservation, outcome: Outcome): string {
  assert.equal(result.may_lease ? 'free' : result.outcome, outcome, JSON.stringify(result));
  return result.may_lease ? '' : result.reason;
}

test('what GitHub already shows is enough, and then no other platform is asked', async () => {
  const pull = (number: number, head: string) => ({ number, author: 'someone', head });
  const cases: [Partial<ReturnType<typeof issue>>, RegExp][] = [
    [{ assignees: ['someone'] }, /is assigned/],
    [{ state: 'closed' }, /is closed/],
    [{ labels: ['Status: In Progress'] }, /the label Status: In Progress/],
    [{ competing_pull_requests: [pull(12, 'fix')] }, /pull request #12/],
  ];
  for (const [state, why] of cases) {
    const { port, cache } = setup();
    assert.match(
      as(await checkReservations(target({ issue: issue(state) }), { cache, now: NOW }), 'held'),
      why,
    );
    assert.equal(port.calls.length, 0);
  }
});

test('a label that says someone is on it counts in every common spelling, and similar words do not', async () => {
  const outcome = async (label: string): Promise<string> => {
    const { cache } = setup();
    const found = await checkReservations(target({ issue: issue({ labels: [label] }) }), { cache, now: NOW });
    return found.may_lease ? 'free' : found.outcome;
  };
  for (const label of [
    'in progress',
    'S-in-progress',
    'status: claimed',
    'state/taken',
    'WIP',
    'Status: In Progress',
  ])
    assert.equal(await outcome(label), 'held', label);
  for (const label of ['unclaimed', 'progress', 'in review', 'wipe-cache', 'mistaken'])
    assert.equal(await outcome(label), 'free', label);
});

test('an issue history that was cut off blocks a lease, because the missing part may be a claim', async () => {
  const { cache } = setup();
  as(await checkReservations(target({ issue: issue({ truncated: true }) }), { cache, now: NOW }), 'unknown');
});

test('every active Antipode request for the same repository holds the issue', async () => {
  for (const state of ['open', 'claimed', 'relay', 'question', 'delivered', 'review']) {
    const { cache } = setup([request(50, 'Octo-Org/Example', [state])]);
    assert.match(as(await checkReservations(target(), { cache, now: NOW }), 'held'), /on Antipode/);
  }
});

test('finished requests, other repositories and clearly different issues do not hold it', async () => {
  const { cache } = setup([
    request(50, 'octo-org/example', ['open', 'merged']),
    request(51, 'octo-org/example', ['rejected']),
    request(52, 'octo-org/example', ['not-a-state']),
    request(53, 'octo-org/example-two', ['claimed']),
    request(54, 'octo-org/example', ['claimed'], 'Closes octo-org/example#8'),
  ]);
  as(await checkReservations(target(), { cache, now: NOW }), 'free');
  as(await checkReservations(target({ issue: issue({ number: 8 }) }), { cache, now: NOW }), 'held');
  // #80 is not #8.
  as(await checkReservations(target({ issue: issue({ number: 80 }) }), { cache, now: NOW }), 'free');
});

test('a number too long to be an issue does not count as naming another issue', async () => {
  const { cache } = setup([request(50, 'octo-org/example', ['open'], 'See octo-org/example#71234567890')]);
  as(await checkReservations(target(), { cache, now: NOW }), 'held');
});

test('many claims share one request per ten minutes', async () => {
  const { port, cache } = setup();
  const ask = (now: number, number: number) =>
    checkReservations(target({ issue: issue({ number }) }), { cache, now });
  await Promise.all(Array.from({ length: 40 }, (_, index) => ask(NOW, index + 1)));
  assert.equal(port.calls.length, 1, 'concurrent claims share the request in flight');
  await ask(NOW + CACHE_MS - 1, 1);
  assert.equal(port.calls.length, 1);
  await ask(NOW + CACHE_MS, 1);
  assert.equal(port.calls.length, 2);
});

test('the check before a release asks again and sees a claim made after our lease', async () => {
  const { port, cache } = setup();
  assert.equal((await checkReservations(target(), { cache, now: NOW })).may_lease, true);
  port.issues.set(QUEUE, { items: [request(50, 'octo-org/example', ['claimed'])], complete: true });
  const later = NOW + 2 * 60_000;
  assert.equal(
    (await checkReservations(target(), { cache, now: later })).may_lease,
    true,
    'cached for a lease',
  );
  as(await checkReservations(target(), { cache, now: later, max_age_ms: 60_000 }), 'held');
});

test('during an outage only repositories last seen on that platform are blocked', async () => {
  const { port, cache } = setup([request(50, 'octo-org/example', ['open'])]);
  await checkReservations(target(), { cache, now: NOW });
  port.outage = 'offline';
  const later = NOW + CACHE_MS;
  const seen = as(await checkReservations(target(), { cache, now: later }), 'unknown');
  assert.match(seen, /Antipode's public queue could not be read/);
  const elsewhere = { repo: { owner: 'octo-org', name: 'unrelated' } };
  as(await checkReservations(target(elsewhere), { cache, now: later }), 'free');
});

test('an outage costs one request a minute, not one per claim, and ends by itself', async () => {
  const { port, cache } = setup();
  port.outage = 'offline';
  for (let second = 0; second < 60; second += 5)
    await checkReservations(target(), { cache, now: NOW + second * 1000 });
  assert.equal(port.calls.length, 1);
  port.outage = null;
  as(await checkReservations(target(), { cache, now: NOW + 60_000 }), 'free');
  assert.equal(port.calls.length, 2);
});

test('a request to wait longer is respected, up to an hour', async () => {
  for (const [asked, waits] of [
    [600, 600],
    [86_400, 3600],
  ] as const) {
    let calls = 0;
    const fail = async () => {
      calls++;
      throw Object.assign(new Error('limited'), { retry_after_s: asked });
    };
    const cache = new PortCache({ openIssues: fail, comments: fail });
    await checkReservations(target(), { cache, now: NOW });
    await checkReservations(target(), { cache, now: NOW + waits * 1000 - 1 });
    assert.equal(calls, 1);
    await checkReservations(target(), { cache, now: NOW + waits * 1000 });
    assert.equal(calls, 2);
  }
});

test('a malformed answer or a list that was cut off blocks a repository that uses the platform, and no other one', async () => {
  const items = [request(50, 'octo-org/example', ['open'], 'Closes octo-org/example#8')];
  const cases: [Page<PublicIssue>, Outcome][] = [
    [{ items, complete: false }, 'unknown'],
    [{ items: [], complete: false }, 'free'],
    [{ items: [{ number: 'x' } as never], complete: true }, 'free'],
  ];
  for (const [platform, here] of cases) {
    const cache = new PortCache({
      openIssues: async () => platform,
      comments: async () => ({ items: [], complete: true }),
    });
    as(await checkReservations(target(), { cache, now: NOW }), here);
  }
});

const manifest = files({ '.bernstein/volunteer.json': fixture('bernstein/volunteer.json') });

test('a fresh Bernstein claim holds the issue until it is resolved or six hours old', async () => {
  const check = async (body: string, age: number, complete = true) => {
    const { port, cache } = setup();
    port.threads.set('octo-org/example#7', {
      items: [{ body, author: 'volunteer', created_at: NOW - age }],
      complete,
    });
    return checkReservations(target({ files: manifest }), { cache, now: NOW });
  };
  assert.match(as(await check(CLAIM, HOUR), 'held'), /a Bernstein volunteer/);
  as(await check(`${CLAIM}\n<!-- bernstein:volunteer:resolved -->`, HOUR), 'free');
  as(await check(CLAIM, 6 * HOUR), 'free');
  as(await check('I would like to work on this', HOUR), 'free');
  // The claim could be among the comments that we did not get.
  assert.match(as(await check('Any news?', HOUR, false), 'unknown'), /more comments than we read/);
  as(await check(CLAIM, HOUR, false), 'held');
});

test('comments are read only where the Bernstein manifest exists, and an outage there blocks', async () => {
  const { port, cache } = setup();
  await checkReservations(target(), { cache, now: NOW });
  assert.deepEqual(port.calls, [`issues:${QUEUE}`]);
  await checkReservations(target({ files: manifest }), { cache, now: NOW });
  assert.deepEqual(port.calls, [`issues:${QUEUE}`, 'comments:octo-org/example#7']);
  port.outage = 'offline';
  const other = target({ files: manifest, issue: issue({ number: 9 }) });
  as(await checkReservations(other, { cache, now: NOW }), 'unknown');
});

test('an issue labelled for Barnraise is not leased, because its claims are private', async () => {
  const { cache } = setup();
  const labelled = target({ issue: issue({ labels: ['Barnraise'] }) });
  as(await checkReservations(labelled, { cache, now: NOW }), 'unknown');
});

test('a stored cache survives a restart, so the last sighting is not forgotten', async () => {
  const saved = new Map<string, string>();
  const store = {
    get: (key: string) => (saved.has(key) ? (JSON.parse(saved.get(key)!) as CacheEntry) : undefined),
    set: (key: string, entry: CacheEntry) => void saved.set(key, JSON.stringify(entry)),
  };
  const port = new FakePublicIssues();
  port.issues.set(QUEUE, { items: [request(50, 'octo-org/example', ['claimed'])], complete: true });
  await checkReservations(target(), { cache: new PortCache(port, store), now: NOW });
  port.outage = 'offline';
  const restarted = new PortCache(port, store);
  as(await checkReservations(target(), { cache: restarted, now: NOW + CACHE_MS }), 'unknown');
});

test('a request that only mentions another issue still holds this one', async () => {
  for (const text of [
    'See also octo-org/example#999',
    'related to https://github.com/octo-org/example/issues/999',
    'Not like OCTO-ORG/EXAMPLE#999.',
    'This does not close octo-org/example#999',
    'Closes #7 of ours, see octo-org/example#999',
    'Closes octo-org/example#999\nand then octo-org/example#7',
  ]) {
    const { cache } = setup([request(50, 'octo-org/example', ['open'], text)]);
    as(await checkReservations(target(), { cache, now: NOW }), 'held');
  }
  for (const text of [
    'Fixes: octo-org/example#999',
    '- resolves https://github.com/octo-org/example/issues/999',
  ]) {
    const { cache } = setup([request(50, 'octo-org/example', ['open'], text)]);
    as(await checkReservations(target(), { cache, now: NOW }), 'free');
  }
});

test('a request that names the issue late in a long text still holds it', async () => {
  const mentions = 'octo-org/example#9999 '.repeat(60);
  const text = `Closes octo-org/example#9999\n${mentions}octo-org/example#${target().issue.number}`;
  const { cache } = setup([request(50, 'octo-org/example', ['open'], text)]);
  as(await checkReservations(target(), { cache, now: NOW }), 'held');
});
