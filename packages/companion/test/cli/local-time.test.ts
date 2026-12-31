import assert from 'node:assert/strict';
import { test } from 'node:test';

/**
 * Whoever reads when something happens to them reads it by their own clock. The computers that run these tests are in
 * UTC and would hide a mistake, so this file moves to India, half an hour beside every other clock, before it loads.
 */
process.env.TZ = 'Asia/Kolkata';
const { Context } = await import('../../src/context.ts');
const { dayInWords, localDay, localTime, minute } = await import('../../src/terminal.ts');
const { howItGoes } = await import('../../src/flow/how-it-goes.ts');
const { HistoryStore } = await import('../../src/state/history.ts');
const { INIT, Person } = await import('./helpers.ts');
const { describeGaps } = await import('@invitedhands/interop/watch');
const { rulesText, supportText } = await import('../../src/draft/cra-texts.ts');
const { gettingOld } = await import('../../src/maintainer/cra.ts');
const { monthFields } = await import('../../src/page/month.ts');

test('a time has the day, the year and the hour of this computer, and the one for others stays as it was', () => {
  const late = Date.parse('2026-12-31T19:05:00Z');
  assert.equal(localTime(late), 'Friday 1 January 2027, 00:35');
  assert.equal(localDay(late), '2027-01-01');
  assert.equal(minute(late), '2026-12-31 19:05 UTC', 'people compare this one with GitHub');
});

test('the next job and the list of jobs use it', async (t) => {
  const person = new Person(t, 'ada');
  await person.run(INIT, [], false);
  const evening = Date.parse('2026-12-28T20:00:00Z');
  const history = new HistoryStore(person.paths, () => evening);
  const limit = person.config().budget.max_jobs_per_week;
  for (let job = 0; job < limit; job++) assert.ok(history.tryStart(limit));
  history.append({
    ...{ board: 'https://board.test', owner: 'acme', name: 'queue', issue: 7, role: 'correctness' },
    ...{ task_id: 'task-1', outcome: 'uploaded', detail: '', candidate: null, minutes: 1 },
    ...{ simulated: false, log: null },
  });
  const later = { now: () => evening + 60_000 };
  const going = await howItGoes(new Context(person.deps(undefined, later)));
  assert.match(JSON.stringify(going), /The next one can start on Tuesday 5 January 2027, 01:30\./);
  const { text } = await person.run(['history'], [], false, later);
  assert.match(text, /2026-12-29 +.*#7/);
});

test('every other day that a person reads is one of this computer as well', () => {
  const late = Date.parse('2026-12-31T19:05:00Z');
  const repo = { owner: 'acme', name: 'queue' };
  const [gap] = describeGaps(repo, { looked: late, github: null, npm: [], packages: null });
  assert.match(gap!, /since 1 January\./);
  assert.match(rulesText(repo, new Date(late)), /\*\*Date:\*\* 1 January 2027\n/);
  const until = (month: number, year: number): object =>
    supportText({ kind: 'until', month, year, product: 'Queue', next_to_free: false }, new Date(late));
  assert.ok('problem' in until(12, 2026), 'that month is over here');
  assert.ok('text' in until(1, 2027));
  assert.match(monthFields(late).text, /min="2027"/);
  assert.equal(dayInWords(Date.parse('2026-12-31'), 'UTC'), '31 December 2026', 'a day of the public record');
});

test('a month is the same everywhere, also west of London', (t) => {
  t.after(() => {
    process.env.TZ = 'Asia/Kolkata';
  });
  process.env.TZ = 'America/Los_Angeles';
  assert.equal(new Date('2027-01-01T00:00:00Z').getDate(), 31, 'the clock did move');
  const at = Date.parse('2026-12-20');
  const mine = { at, answers: null, repairs_until: '2027-01' };
  const ctx = {
    deps: { now: () => at },
    notices: { load: () => ({ eu_law: { 'acme/queue': mine } }) },
  } as unknown as Parameters<typeof gettingOld>[0];
  assert.match(gettingOld(ctx, { owner: 'acme', name: 'queue' })!.text, /January 2027/);
});
