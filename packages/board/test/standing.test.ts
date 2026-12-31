import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FakePull } from '@invitedhands/github/fake';
import type { RepoEntry, Work } from '@invitedhands/protocol';
import { LIMITS } from '../src/index.ts';
import { DAY, HOUR, MINUTE, policyText, REPO, START, World } from './world.ts';

/** `checks.pull_requests`: a policy that asks for checks of pull requests without a label on each. */

const LABEL = 'ai-check-welcome';
const OTHER = { owner: 'acme', name: 'gadgets' };
const SECOND = 'f'.repeat(40);
const asks = (checks = 'pull_requests: outside'): string => policyText(`checks: {${checks}}\n`);

interface Opened extends Partial<Omit<FakePull, 'author' | 'snapshot'>> {
  by?: string;
  age?: number;
  snapshot?: FakePull['snapshot'];
}

/** A pull request without a label by somebody outside the project, untouched since it was opened. */
async function opened(w: World, number: number, over: Opened = {}, ref = REPO): Promise<void> {
  const { by = `author-${number}`, age = 10 * DAY - number * HOUR, snapshot, ...rest } = over;
  const facts = { labels: [], label_events: [], author_kind: 'outside' as const, created_at: w.now - age };
  await w.addPull(
    number,
    { author: { login: by, is_bot: false }, ...rest, snapshot: { ...facts, ...snapshot } },
    'main',
    ref,
  );
}
const labelled = (w: World): FakePull['snapshot'] => ({
  labels: [LABEL],
  label_events: [{ label: LABEL, actor: 'maintainer', at: w.now - MINUTE }],
});

async function start(policy = asks()): Promise<World> {
  const w = await World.create({ policy });
  w.github.repo(REPO).issues.clear();
  await w.register(await w.person('founder'));
  return w;
}

let people = 0;
const newcomer = (w: World) => w.person(`volunteer-${++people}`);
/** Somebody new takes the correctness seat. */
async function begin(w: World): Promise<Work | null> {
  return (await w.claim(await newcomer(w), ['correctness'])).work;
}
const numberOf = (work: Work | null): number | null => work?.task.issue.number ?? null;
/** Three new people check the next pull request. */
async function finish(w: World): Promise<number> {
  let number = 0;
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const person = await newcomer(w);
    const work = await w.mustClaim(person, [role]);
    number = work.task.issue.number;
    assert.equal((await w.submitReview(person, work)).status, 200);
  }
  return number;
}
const reasonsFor = async (w: World): Promise<string> =>
  (await w.claim(await newcomer(w), ['correctness'], { repositories: [REPO] })).reasons.join('\n');
const entry = async (w: World, name = 'widgets'): Promise<RepoEntry> =>
  (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories.find(
    (one) => one.name === name,
  )!;
/** Long enough for the lists to be read again. */
const later = (w: World, ms = 11 * MINUTE): void => {
  w.now += ms;
};

test('a pull request that gets too old while it waits in our list is not checked without its label', async () => {
  for (const [waited, expected] of [
    [0, 7],
    [2 * MINUTE, null],
  ] as const) {
    const w = await start();
    await opened(w, 7, { age: LIMITS.standingAgeMs - MINUTE });
    // Whoever asks first has the list read, and it is good for ten minutes.
    assert.equal((await w.claim(await newcomer(w), ['implementer'])).work, null);
    later(w, waited);
    assert.equal(numberOf(await begin(w)), expected, `${waited}`);
  }
});

test('a pull request without a label is checked once, and after another push only the label asks again', async () => {
  const w = await start();
  await opened(w, 7);
  later(w);
  assert.equal(await finish(w), 7);
  assert.equal((await entry(w)).checks_wanted, 0);
  later(w, 2 * HOUR);
  assert.equal(await begin(w), null, 'the same commit is not checked twice');

  await opened(w, 7, { head_commit: SECOND });
  later(w, 2 * HOUR);
  assert.equal(await begin(w), null);
  assert.equal((await entry(w)).checks_wanted, 0);

  await opened(w, 7, { head_commit: SECOND, snapshot: labelled(w) });
  later(w, 2 * HOUR);
  const again = await begin(w);
  assert.equal(numberOf(again), 7);
  assert.equal(again!.task.pull_request!.head_commit, SECOND);
  assert.deepEqual(w.errors, []);
});

test('only policies that say so ask without a label, and never for bots, drafts or unknown authors', async () => {
  const cases: [string, string, Opened, boolean][] = [
    ['the policy wants labels', asks('pull_requests: labelled'), {}, false],
    ['the policy says nothing', asks(''), {}, false],
    ['outside', asks(), {}, true],
    ['a member, outside', asks(), { snapshot: { author_kind: 'member' } }, false],
    ['a member, all', asks('pull_requests: all'), { snapshot: { author_kind: 'member' } }, true],
    ['a bot', asks('pull_requests: all'), { snapshot: { author_kind: 'bot' } }, false],
    ['a draft', asks('pull_requests: all'), { is_draft: true }, false],
    ['unknown', asks('pull_requests: all'), { snapshot: { author_kind: undefined } }, false],
    ['excluded', asks(), { snapshot: { labels: ['no-ai'] } }, false],
  ];
  for (const [name, policy, pull, wanted] of cases) {
    const w = await start(policy);
    await opened(w, 7, pull);
    later(w);
    assert.equal(numberOf(await begin(w)), wanted ? 7 : null, name);
    assert.deepEqual(w.errors, [], name);
  }
});

test('nobody checks a pull request that changed within the last hour', async () => {
  const w = await start();
  await opened(w, 7, { updated_at: w.now });
  later(w, 50 * MINUTE);
  assert.equal(await begin(w), null);
  later(w);
  assert.equal(numberOf(await begin(w)), 7);

  // The list was read before the push, so the reading of the pull request itself has to notice.
  const late = await start();
  await opened(late, 7);
  later(late);
  await opened(late, 8, { by: 'dana', updated_at: late.now });
  const read = late.github.readPullRequest.bind(late.github);
  late.github.readPullRequest = async (ref, wanted) => {
    const facts = await read(ref, wanted);
    return facts && { ...facts, head_commit: SECOND };
  };
  assert.match(await reasonsFor(late), /^A pull request in this project waits for a check, and we cannot/);
  late.github.readPullRequest = read;
  await opened(late, 7, { head_commit: SECOND, updated_at: late.now });
  await opened(late, 8, { by: 'dana', is_draft: true });
  later(late, 2 * HOUR);
  assert.equal(await begin(late), null, 'we see the new commit only now');
  later(late, HOUR);
  const work = await begin(late);
  assert.deepEqual([numberOf(work), work!.task.pull_request!.head_commit], [7, SECOND]);
});

test('a push that GitHub shows without a new time of the last change counts from when we see it', async () => {
  const w = await start();
  await opened(w, 7);
  later(w);
  await w.register(await w.person('founder'));
  assert.equal((await entry(w)).checks_wanted, 1);
  await opened(w, 7, { head_commit: SECOND });
  later(w);
  assert.equal(await begin(w), null);
  // Reading the same list again changes nothing about when that was.
  later(w, 50 * MINUTE);
  assert.equal(await begin(w), null);
  later(w);
  const work = await begin(w);
  assert.deepEqual([numberOf(work), work!.task.pull_request!.head_commit], [7, SECOND]);
  assert.deepEqual(w.errors, []);
});

test('the one that waited longest comes first, but nothing older than 30 days', async () => {
  const w = await start(asks('pull_requests: outside, max_active: 5'));
  await opened(w, 7, { age: 2 * DAY });
  await opened(w, 8, { age: 31 * DAY });
  await opened(w, 9, { age: 20 * DAY });
  await opened(w, 10, { age: 5 * DAY });
  later(w);
  const order = [];
  for (let i = 0; i < 4; i++) order.push(numberOf(await begin(w)));
  assert.deepEqual(order, [9, 10, 7, null]);
});

test('labels go first and do not count for the week', async () => {
  const w = await start(asks('pull_requests: outside, max_per_week: 1, max_active: 5'));
  await opened(w, 7, { age: 20 * DAY });
  await opened(w, 8, { age: 10 * DAY });
  await opened(w, 9, { age: DAY, snapshot: labelled(w) });
  await opened(w, 10, { age: DAY, snapshot: labelled(w) });
  later(w);
  const labels = [await finish(w)];
  assert.equal((await entry(w)).checks_wanted, 2, 'the other label, and one of those without');
  labels.push(await finish(w));
  assert.deepEqual(labels.sort(), [10, 9]);
  assert.equal(await finish(w), 7);
  assert.equal(await begin(w), null, 'one without a label a week');
  assert.equal((await entry(w)).checks_wanted, 0);
  later(w, 7 * DAY);
  assert.equal(numberOf(await begin(w)), 8);
});

test('one author gets one check at a time and two a week, whatever the login and the project', async () => {
  const w = await start(asks('pull_requests: outside, max_active: 5'));
  w.addRepo(OTHER, asks('pull_requests: outside, max_active: 5'));
  w.github.repo(OTHER).issues.clear();
  await w.register(await w.person('second-founder'), OTHER);
  await opened(w, 7, { by: 'busy', age: 9 * DAY });
  await opened(w, 8, { by: 'busy', age: 8 * DAY });
  await opened(w, 9, { by: 'busy', age: 7 * DAY });
  await opened(w, 5, { by: 'busy', age: 6 * DAY }, OTHER);
  await opened(w, 10, { by: 'patient', age: DAY });
  later(w);
  const anywhere = async () => {
    const seen = [numberOf(await begin(w)), numberOf(await begin(w)), numberOf(await begin(w))];
    return seen.filter((number) => number !== null);
  };
  const first = await anywhere();
  assert.equal(first.length, 2, `${first}`);
  assert.equal(first.filter((number) => number !== 10).length, 1, `one of the busy author: ${first}`);

  const alone = await start();
  for (const number of [7, 8, 9]) await opened(alone, number, { by: 'busy' });
  later(alone);
  assert.equal(await finish(alone), 7);
  assert.equal(await finish(alone), 8);
  later(alone, DAY);
  assert.equal(await begin(alone), null, 'two in this week');
  later(alone, 6 * DAY);
  assert.equal(numberOf(await begin(alone)), 9);
});

test('an author who renames the account is still the same author', async () => {
  const w = await start(asks('pull_requests: outside, max_active: 5'));
  for (const [number, login] of [[7, 'busy'] as const, [8, 'busy-again'] as const])
    await w.addPull(number, {
      author: { login, is_bot: false, id: 4242 },
      snapshot: { labels: [], label_events: [], author_kind: 'outside', created_at: START - number * DAY },
    });
  later(w);
  assert.equal(numberOf(await begin(w)), 8);
  assert.equal(await begin(w), null);
});

test('pull requests that cannot be checked do not keep the others waiting', async () => {
  const w = await start();
  for (const number of [1, 2, 3, 4]) await opened(w, number, { ...UNREADABLE, age: (20 - number) * DAY });
  await opened(w, 5, {
    age: 15 * DAY,
    snapshot: { body: 'This is a security vulnerability: remote code execution.' },
  });
  await opened(w, 9, { age: DAY });
  later(w);
  const reads: number[] = [];
  const read = w.github.readPullRequest.bind(w.github);
  w.github.readPullRequest = (ref, wanted) => {
    if (!wanted?.earlier) reads.push(ref.number);
    return read(ref, wanted);
  };
  const found: (number | null)[] = [];
  for (let i = 0; i < 4 && !found.includes(9); i++) found.push(numberOf(await begin(w)));
  assert.equal(found.at(-1), 9);
  assert.deepEqual(reads, [1, 2, 3, 4, 5, 9]);
  later(w, 3 * HOUR);
  assert.equal(await finish(w), 9);
  reads.length = 0;
  later(w, 3 * HOUR);
  assert.equal(await begin(w), null);
  assert.deepEqual(reads, [], 'the same commit is not read again');

  await opened(w, 1, { age: 19 * DAY, head_commit: SECOND, updated_at: w.now });
  later(w, 2 * HOUR);
  await begin(w);
  assert.deepEqual(reads, [1], 'a push gives it another chance');
});

/** Two to a page. Returns where each request began. */
function smallPages(w: World): number[] {
  const asked: number[] = [];
  const list = w.github.listOpenPullRequests.bind(w.github);
  w.github.listOpenPullRequests = async (ref, wanted) => {
    asked.push(wanted.created_from);
    const { pulls } = await list(ref, wanted);
    const next = pulls[2];
    return { pulls: pulls.slice(0, 2), next_from: next ? next.created_at : null };
  };
  return asked;
}
/** Read once and then known to be impossible to check. */
const UNREADABLE = { after: { 'docs/guide.md': new Uint8Array([0xff, 0]) } };
/** The first pull request that somebody gets to check, and the number of looks at the list until then. */
async function firstFound(w: World): Promise<{ number: number | null; looks: number }> {
  for (let looks = 1; looks <= 8; looks++) {
    later(w);
    const number = numberOf(await begin(w));
    if (number !== null) return { number, looks };
  }
  return { number: null, looks: 8 };
}

test('a project with more pull requests than one page is read page by page', async () => {
  const w = await start(asks('pull_requests: outside, max_active: 5, max_per_week: 50'));
  const asked = smallPages(w);
  // The first two pages have only pull requests that were seen before.
  for (const number of [1, 2, 3, 4]) await opened(w, number, { ...UNREADABLE, age: (20 - number) * DAY });
  await opened(w, 5, { age: 3 * DAY });
  assert.equal((await firstFound(w)).number, 5);
  assert.ok(new Set(asked).size >= 3, 'it went on where the page before ended');
});

test('a pull request that appears late at an earlier place in the list is found in the next round', async () => {
  const w = await start(asks('pull_requests: outside, max_active: 5, max_per_week: 50'));
  const asked = smallPages(w);
  for (const number of [1, 2, 3, 4]) await opened(w, number, { ...UNREADABLE, age: (20 - number) * DAY });
  // Older than all others, but somebody worked on it until now.
  await opened(w, 6, { age: 25 * DAY, updated_at: w.now });
  while (new Set(asked).size < 2) {
    later(w);
    assert.equal(await begin(w), null);
  }
  later(w, HOUR);
  assert.equal((await firstFound(w)).number, 6);
});

test('the author cannot stop a check that the policy asked for, neither with the text nor by making it a draft', async () => {
  const w = await start();
  await opened(w, 7);
  later(w);
  const first = await newcomer(w);
  const work = await w.mustClaim(first, ['correctness']);
  const body = 'This is a security vulnerability: remote code execution.';
  await opened(w, 7, { snapshot: { body, is_draft: true, edited_at: w.now, edited_by: 'author-7' } });
  later(w, LIMITS.reviewFactsMs + MINUTE);
  for (const role of ['security', 'test_run'] as const) {
    const person = await newcomer(w);
    const next = await w.mustClaim(person, [role]);
    assert.equal(next.task_id, work.task_id);
    assert.equal((await w.submitReview(person, next)).status, 200);
  }
  await w.submitReview(first, work);
  assert.equal(w.state(work.task_id), 'checked');
});

test('the maintainer can stop it with the policy, also while a check runs', async () => {
  const w = await start();
  await opened(w, 7);
  await opened(w, 8);
  later(w);
  const work = (await begin(w))!;
  w.addRepo(REPO, asks('pull_requests: labelled'));
  w.github.repo(REPO).issues.clear();
  later(w, LIMITS.reviewFactsMs + MINUTE);
  assert.equal((await w.claim(await newcomer(w), ['security'])).work, null);
  assert.equal(w.state(work.task_id), 'cancelled');
  assert.equal((await entry(w)).checks_wanted, 0);
});

test('the author of a pull request cannot take a seat in its check', async () => {
  const w = await start();
  const author = await w.person('dana');
  await opened(w, 7, { by: 'dana' });
  later(w);
  assert.equal((await w.claim(author, ['correctness'])).work, null);
  assert.equal(numberOf(await begin(w)), 7);
});
