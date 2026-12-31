import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodeDriver } from '../src/index.ts';
import { migrate } from '../src/schema.ts';
import { columnsOf, columnsWith, KEPT, onlyWhatThePageSays, rowsOfPage, tablesOf, tracesOf } from './kept.ts';
import { DAY, HOUR, type Person, REPO, World } from './world.ts';

const YEAR = 365 * DAY;

/** The board cleans up once a day. */
async function pass(w: World, ms: number): Promise<void> {
  w.now += ms;
  await w.service.maintain();
  w.now += DAY + HOUR;
  await w.service.maintain();
}

/** A finished change with its pull request, and what leads to each person. */
async function opened(merged: boolean) {
  const w = await World.create();
  const { author, task, people, digest } = await w.qualified();
  await w.submit({ author, task }, 21);
  if (merged) {
    Object.assign(w.github.repo(REPO).pulls.get(21)!, { state: 'closed', merged: true });
    await pass(w, DAY);
    assert.equal(w.state(task), 'closed');
  }
  const traces = (person: Person) => tracesOf(w.driver, person.key.deviceId);
  return {
    ...{ w, author, reviewer: people.correct, digest },
    ...{ ofAuthor: traces(author), ofReviewer: traces(people.correct) },
  };
}

const leave = async (w: World, { key }: Person, path = '/v1/devices/me') =>
  assert.equal((await w.send(key, 'DELETE', path)).status, 200);

const evidenceOf = (w: World, digest: string) => w.send(null, 'GET', `/v1/evidence/${digest}`);

test('every column of the database is on the page about what we keep, and nothing else is', () => {
  const sql = nodeDriver(':memory:');
  migrate(sql);
  const real = tablesOf(sql).flatMap((table) =>
    sql.exec(`SELECT name FROM pragma_table_info('${table}')`).map(({ name }) => `${table}.${name}`),
  );
  const named = Object.values(KEPT)
    .flatMap(columnsOf)
    .map((column) => column.replace(/\/.*/, ''));
  assert.deepEqual([...new Set(named)].sort(), real.sort());
  assert.deepEqual(
    rowsOfPage().map(({ label }) => label),
    Object.keys(KEPT),
  );
});

const inWords = (ms: number): string => {
  const [n, unit] = ms >= YEAR ? [ms / YEAR, 'year'] : ms >= DAY ? [ms / DAY, 'day'] : [ms / HOUR, 'hour'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

test('the page names the times that the board really uses', () => {
  const wrong = rowsOfPage().flatMap(({ label, until }) =>
    (KEPT[label]?.times ?? [])
      .map(inWords)
      .filter(
        (time) =>
          !until
            .replace(/\ba year\b/g, '1 year')
            .replace(/\bA week\b/g, '7 days')
            .includes(time),
      )
      .map((time) => `${label} ${time}`),
  );
  assert.deepEqual(wrong, []);
});

for (const merged of [true, false])
  test(`whoever deletes their data is gone after a year, ${merged ? 'merged' : 'with an open pull request'}`, async () => {
    for (const later of [0, 91 * DAY]) {
      const { w, author, reviewer, ofAuthor, ofReviewer } = await opened(merged);
      if (later > 0) await pass(w, later);
      assert.ok(columnsWith(w.driver, ofAuthor).includes('evidence.body'), 'control: a signed text is read');
      await leave(w, reviewer);
      assert.deepEqual(columnsWith(w.driver, ofReviewer), ['audit.device_id']);
      await leave(w, author);
      assert.deepEqual(columnsWith(w.driver, ofAuthor), ['audit.device_id']);
      await pass(w, YEAR);
      assert.deepEqual(columnsWith(w.driver, [...ofAuthor, ...ofReviewer]), []);
    }
  });

test('the name in a certificate goes with its author, also long after the merge', async () => {
  const { w, author, digest } = await opened(true);
  await pass(w, 91 * DAY);
  assert.equal(w.count('tasks'), 0);
  assert.equal((await evidenceOf(w, digest)).status, 200, 'the pull request does not look forged');
  const { body } = await w.send<{ certificates: unknown[] }>(author.key, 'GET', '/v1/devices/me');
  assert.equal(body.certificates.length, 1);
  await leave(w, author);
  const gone = await evidenceOf(w, digest);
  assert.equal(gone.status, 410);
  assert.match(JSON.stringify(gone.body), /deleted their data/);
});

test('whoever opened it for somebody else is named for 90 days, and then the certificate goes', async () => {
  const w = await World.create();
  const { task, digest } = await w.qualified();
  const bob = await w.person('bob');
  w.now += DAY + HOUR;
  const asked = await w.send<{ opening: unknown }>(bob.key, 'POST', '/v1/openings', { repositories: [] });
  assert.ok(asked.body.opening);
  await w.submit({ author: bob, task }, 21);
  const traces = tracesOf(w.driver, bob.key.deviceId);
  await leave(w, bob);
  assert.deepEqual(columnsWith(w.driver, traces), ['audit.device_id', 'evidence.body/opened_by']);
  assert.equal((await evidenceOf(w, digest)).status, 200, 'it is the work of somebody else');
  await pass(w, 91 * DAY);
  assert.deepEqual(columnsWith(w.driver, traces), ['audit.device_id']);
  assert.equal((await evidenceOf(w, digest)).status, 410);
});

test('nobody keeps the text of a permission that is used', async () => {
  const { w, author } = await opened(false);
  assert.deepEqual(
    w.driver.exec('SELECT envelope, owner FROM releases').map((row) => ({ ...row })),
    [{ envelope: '', owner: `github:${w.accountOf(author)}` }],
  );
});

test('a computer that asks nothing for a year is forgotten, and its work stays valid', async () => {
  const { w, author, reviewer, digest, ofAuthor } = await opened(true);
  await pass(w, 200 * DAY);
  assert.equal((await w.send(reviewer.key, 'POST', '/v1/claims', { roles: ['correctness'] })).status, 200);
  const [{ seen }] = w.driver.exec('SELECT seen FROM devices WHERE device_id = ?', reviewer.key.deviceId) as [
    { seen: number },
  ];
  assert.equal(seen % DAY, 0, 'the day, not the minute');
  await pass(w, 170 * DAY);
  assert.equal((await w.send(reviewer.key, 'GET', '/v1/devices/me')).status, 200, 'this one still asked');
  assert.equal((await w.send(author.key, 'GET', '/v1/devices/me')).status, 401);
  assert.equal((await evidenceOf(w, digest)).status, 200);
  assert.deepEqual(columnsWith(w.driver, ofAuthor), ['evidence.body', 'evidence.writer']);

  // Whoever comes back can still delete the rest.
  assert.equal(
    (await w.send(author.key, 'POST', '/v1/devices', await w.enrolment(author.login, author.key))).status,
    200,
  );
  await leave(w, author);
  assert.deepEqual(columnsWith(w.driver, ofAuthor), ['audit.device_id']);
});

test('from one computer somebody can delete all of theirs, and nobody else', async () => {
  const w = await World.create();
  const [first, second, other] = [await w.person('ann'), await w.person('ann'), await w.person('bob')];
  const { body } = await w.send<{ device: { other_computers: number } }>(second.key, 'GET', '/v1/devices/me');
  assert.equal(body.device.other_computers, 1);
  const traces = [first, second].flatMap(({ key }) => tracesOf(w.driver, key.deviceId));
  await leave(w, second, '/v1/devices');
  onlyWhatThePageSays(w.driver, traces);
  assert.equal(w.count('known'), 1);
  assert.deepEqual(
    w.driver.exec('SELECT login FROM devices').map(({ login }) => login),
    [other.login],
  );
  assert.equal((await w.send(first.key, 'GET', '/v1/devices/me')).status, 401);
});
