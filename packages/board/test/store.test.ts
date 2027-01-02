import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Envelope, type Evidence, openCertificate } from '@invitedhands/protocol';
import { guardTransactions } from '../src/driver.ts';
import { LIMITS, nodeDriver, openStore } from '../src/index.ts';
import { answer, localPort } from '../src/port.ts';
import { migrate } from '../src/schema.ts';
import { DAY, MINUTE, policyText, World } from './world.ts';

test('a transaction refuses async bodies and nesting, and rolls back on any error', () => {
  const sql = nodeDriver(':memory:');
  sql.exec('CREATE TABLE t (x INTEGER)');
  const rows = () => sql.exec('SELECT * FROM t').length;
  const insert = () => sql.exec('INSERT INTO t VALUES (1)');
  assert.throws(() => sql.transaction(async () => insert()), /synchronous/);
  assert.throws(
    () =>
      sql.transaction(() => {
        insert();
        return Promise.resolve();
      }),
    /synchronous/,
  );
  assert.throws(() => sql.transaction(() => sql.transaction(insert)), /do not nest/);
  assert.throws(() =>
    sql.transaction(() => {
      insert();
      throw new Error('stop');
    }),
  );
  assert.equal(rows(), 0);
  sql.transaction(insert);
  assert.equal(rows(), 1, 'the guard is usable again after a failure');
  sql.close();
});

test('the guard works the same around a Durable Object transaction', () => {
  // workerd commits the first writes of an async body, so the guard has to throw inside the transaction.
  let committed = 0;
  const transaction = guardTransactions((body) => {
    const result = body();
    committed++;
    return result;
  });
  assert.throws(() => transaction(() => Promise.resolve(1)), /synchronous/);
  assert.equal(committed, 0);
  assert.equal(
    transaction(() => 7),
    7,
  );
  assert.equal(committed, 1);
});

test('migrations run once, in order, and an unknown newer schema is refused', () => {
  const sql = nodeDriver(':memory:');
  const first = ['CREATE TABLE a (x INTEGER)'];
  migrate(sql, [first]);
  migrate(sql, [first]);
  migrate(sql, [first, ['ALTER TABLE a ADD COLUMN y INTEGER', 'INSERT INTO a VALUES (1, 2)']]);
  assert.deepEqual({ ...sql.exec('SELECT * FROM a')[0] }, { x: 1, y: 2 });
  assert.equal(sql.exec('SELECT version FROM schema_version')[0]!.version, 2);
  assert.throws(() => migrate(sql, [first]), /newer than this program/);
  // A migration that fails half way leaves nothing behind.
  assert.throws(() => migrate(sql, [first, [], ['CREATE TABLE b (x INTEGER)', 'NOT SQL']]));
  assert.equal(sql.exec("SELECT * FROM sqlite_master WHERE name = 'b'").length, 0);
  sql.close();
});

test('the service can reach only the listed store methods', async () => {
  const sql = nodeDriver(':memory:');
  const store = openStore(sql);
  for (const name of ['constructor', '__proto__', 'toString', 'nothing'])
    assert.throws(() => answer(store, name, []), /unknown store method/);
  assert.deepEqual(await localPort(store).switches(), { work: true, releases: false });
  sql.close();
});

test('what the operator said counts more than how a board begins', async () => {
  const w = await World.create({ releases: false });
  const { author, task } = await w.qualified();
  assert.equal(
    (await w.release<{ error: { says: string } }>(author, task)).body.error.says,
    'submissions_paused',
  );
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  assert.equal((await w.release(author, task)).status, 200);
  // The same database after a new start.
  for (const releases of [true, false])
    assert.deepEqual(openStore(w.driver, () => w.now, { releases }).switches(), {
      work: true,
      releases: true,
    });
});

test('the database itself refuses a second open task for one issue and any change to the audit log', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  w.driver.exec('CREATE TEMP TABLE twin AS SELECT * FROM tasks WHERE id = ?', task);
  w.driver.exec(`UPDATE twin SET id = 'other'`);
  assert.throws(() => w.driver.exec('INSERT INTO tasks SELECT * FROM twin'), /UNIQUE.*tasks\.repo/);
  assert.throws(() => w.driver.exec(`UPDATE audit SET event = 'nothing happened'`), /never changed/);
});

test('audit rows hold ids and event names only', async () => {
  const w = await World.create();
  const { author, people } = await w.qualified();
  const rows = w.driver.exec('SELECT * FROM audit');
  assert.ok(rows.length > 8);
  const text = JSON.stringify(rows);
  for (const secret of [author.login, people.correct.login, 'acme', 'widgets', 'guide'])
    assert.ok(!text.includes(secret), secret);
  assert.deepEqual(Object.keys(rows[0]!).sort(), ['at', 'device_id', 'event', 'n', 'task_id']);
});

test('state survives a restart in the middle of the work', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'board-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'state.sqlite');
  let w = await World.create({ database });
  const reopen = async () => {
    w.driver.close();
    w = await World.create({ database, keys: w.keys, github: w.github, now: w.now });
  };
  const author = await w.person('author');
  await w.register(author);
  await reopen();
  const work = await w.mustClaim(author, ['implementer']);
  await reopen();
  assert.equal((await w.mustClaim(author, ['implementer'])).lease.id, work.lease.id);
  await w.submitCandidate(author, work);
  await reopen();
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const person = await w.person(role.replace('_', '-'));
    const review = await w.mustClaim(person, [role]);
    await reopen();
    assert.equal((await w.submitReview(person, review)).status, 200);
  }
  await reopen();
  const first = await w.release(author, work.task_id);
  await reopen();
  assert.deepEqual((await w.release(author, work.task_id)).body, first.body);
  w.driver.close();
});

test('retention: used nonces, discarded work and audit rows are deleted on time', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.qualified();
  assert.ok(w.count('nonces') > 0);
  w.issue(1).state = 'closed';
  w.now += 7 * 60 * MINUTE;
  await w.service.maintain();
  assert.equal(w.state(task), 'cancelled');
  assert.equal(w.count('nonces'), 0);

  w.now += 7 * DAY - MINUTE;
  await w.service.maintain();
  assert.equal(w.count('candidates'), 1);
  w.now += DAY;
  await w.service.maintain();
  for (const table of ['tasks', 'documents', 'candidates', 'attestations', 'evidence'])
    assert.equal(w.count(table), 0, table);
  const reviewed = w.driver.exec('SELECT DISTINCT role FROM participation ORDER BY role');
  assert.deepEqual(
    reviewed.map(({ role }) => role),
    ['correctness', 'security', 'test_run'],
    'who reviewed whom counts for thirty days, and nothing else is left',
  );
  assert.equal((await w.send(author.key, 'GET', `/v1/evidence/${digest}`)).status, 404);
  w.now += 7 * DAY;
  await w.service.maintain();
  assert.ok(w.count('audit') > 0);
  w.now += 16 * DAY;
  await w.service.maintain();
  assert.equal(w.count('participation'), 0);
  w.now += 157 * DAY;
  await w.service.maintain();
  assert.equal(w.count('audit'), 0);
});

const submit = async (w: World) => {
  const done = await w.qualified();
  const { author, task } = done;
  const { authorization } = (await w.release<{ authorization: { payload: string } }>(author, task)).body;
  w.openPull(7, JSON.parse(atob(authorization.payload)).branch, author.login);
  await w.send(author.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request: 7 });
  return done;
};
/** What is left of a bundle: a certificate that still proves the change, and nothing about who reviewed it. */
const onlyCertificate = async (w: World, digest: string): Promise<void> => {
  const { status, body } = await w.send<{ certificate: Envelope }>(null, 'GET', `/v1/evidence/${digest}`);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['certificate', 'note']);
  const certificate = await openCertificate(body.certificate, w.keys.board.publicKey);
  assert.equal(certificate?.candidate_digest, digest);
};

test('retention: the details of a pull request go after ninety days, its certificate stays', async () => {
  const w = await World.create();
  const { author, task, digest } = await submit(w);
  w.now += 89 * DAY;
  await w.service.maintain();
  const whole = await w.send(null, 'GET', `/v1/evidence/${digest}`);
  assert.ok('attestations' in whole.body);
  w.now += 2 * DAY;
  await w.service.maintain();
  await onlyCertificate(w, digest);
  assert.equal(w.count('candidates'), 0);
  assert.equal(w.count('attestations'), 0);
  assert.equal(w.state(task), 'submitted');
  w.openPull(7, 'x', author.login, { state: 'merged' });
  w.now += 2 * DAY;
  await w.service.maintain();
  w.now += 2 * DAY;
  await w.service.maintain();
  assert.equal(w.count('tasks'), 0);
  await onlyCertificate(w, digest);
});

test('a reviewer who leaves takes their data along, and the open pull request stays verified', async () => {
  const w = await World.create();
  const { task, digest, people } = await submit(w);
  assert.equal((await w.send(people.secure.key, 'DELETE', '/v1/devices/me')).status, 200);
  await onlyCertificate(w, digest);
  assert.equal(w.count('attestations'), 3);
  // The operator can still take the code back, through somebody who is left.
  await w.admin({ action: 'revoke_owner', login: people.correct.login });
  assert.equal((await w.send(null, 'GET', `/v1/evidence/${digest}`)).status, 410);
  assert.equal(w.state(task), 'submitted');
});

test('a verification code belongs to the change that was decided first, and goes on when that one is stopped', async () => {
  const w = await World.create();
  const first = await w.qualified();
  const copy = { owner: 'mallory', name: 'widgets' };
  w.addRepo(copy, policyText());
  w.addIssue(1, {}, copy);
  const [mallory] = await w.people('mallory');
  await w.register(mallory!, copy);
  w.now += MINUTE;
  const work = await w.mustClaim(mallory!, ['implementer'], { repositories: [copy], issue: 1 });
  assert.equal((await w.submitCandidate(mallory!, work)).body.candidate_digest, first.digest);
  const { correct, secure, tester } = await w.reviewers('second');
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(work.task_id), 'qualified');
  const owner = async (query = '') => {
    const answer = await w.send<Evidence>(null, 'GET', `/v1/evidence/${first.digest}${query}`);
    return answer.body.task.repository.owner;
  };
  // Only a release makes a code public, and the earlier decision counts, not the earlier release.
  assert.equal((await w.release(mallory!, work.task_id)).status, 200);
  assert.equal(await owner(), 'mallory', 'the only one that anybody may see');
  assert.equal((await w.release(first.author, first.task)).status, 200);
  assert.equal(await owner(), 'acme');
  assert.equal(await owner('?repository=Acme/Widgets'), 'acme');
  assert.equal(await owner('?repository=mallory/widgets'), 'mallory');
  const unknown = await w.send(null, 'GET', `/v1/evidence/${first.digest}?repository=other/thing`);
  assert.equal(unknown.status, 404);
  await w.admin({ action: 'revoke_owner', login: first.author.login });
  assert.equal(await owner(), 'mallory');
});

test('maintenance that finds nothing to do writes nothing', async () => {
  const w = await World.create();
  await w.candidate();
  await w.service.maintain();
  w.now += 5 * MINUTE;
  await w.service.maintain();
  const written = w.written();
  w.now += 5 * MINUTE;
  await w.service.maintain();
  assert.equal(w.written(), written);
});

test('maintenance takes due tasks in random order, so one that never finishes cannot block the rest', async () => {
  const w = await World.create();
  const tasks: string[] = [];
  for (let n = 1; n <= 8; n++) {
    const ref = { owner: 'acme', name: `r${n}` };
    w.addRepo(ref, policyText());
    w.addIssue(1, {}, ref);
    const author = await w.person(`author${n}`);
    await w.register(author, ref);
    const work = await w.mustClaim(author, ['implementer'], { repositories: [ref], issue: 1 });
    assert.equal((await w.submitCandidate(author, work)).status, 200);
    tasks.push(work.task_id);
  }
  w.now += DAY;
  const seen = new Set<string>();
  for (let round = 0; round < 60; round++) {
    const due = w.store.dueTasks();
    assert.equal(due.length, LIMITS.recheckBatch);
    for (const id of due) seen.add(id);
  }
  assert.deepEqual([...seen].sort(), tasks.sort());
});

test('a database of the first version gets what was added since, and keeps its rows', () => {
  const sql = nodeDriver(':memory:');
  migrate(sql);
  // Back to how the first version left it.
  sql.exec('DROP TABLE participation_before');
  sql.exec('DROP TABLE named_lists');
  for (const [table, column] of [
    ['openings', 'returned'],
    ['repositories', 'owner_account'],
    ['nonces', 'request'],
    ['repositories', 'asked_by_account'],
    ['tasks', 'asked_by_account'],
  ])
    sql.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  sql.exec('UPDATE schema_version SET version = 1');
  sql.exec(`INSERT INTO openings (task_id, owner, device_id, at, until) VALUES ('t', 'o', 'd', 1, 2)`);
  sql.exec(`INSERT INTO named (repo, login, account, present, looked_at)
    VALUES ('a/b', 'ann', 5, 6, 7), ('a/b', 'typo', NULL, NULL, 8), ('c/d', 'bob', 9, 9, 10)`);
  migrate(sql);
  const lists = sql.exec('SELECT repo, people FROM named_lists ORDER BY repo');
  assert.deepEqual(
    lists.map(({ repo, people }) => [repo, JSON.parse(String(people))]),
    [
      ['a/b', { ann: [5, 6, 7], typo: [null, null, 8] }],
      ['c/d', { bob: [9, 9, 10] }],
    ],
  );
  assert.deepEqual(sql.exec('SELECT * FROM named'), []);
  assert.deepEqual(
    { ...sql.exec('SELECT task_id, returned FROM openings')[0] },
    { task_id: 't', returned: 0 },
  );
  assert.deepEqual(sql.exec('SELECT * FROM participation_before'), []);
  assert.equal(sql.exec('SELECT version FROM schema_version')[0]!.version, 4);
  sql.close();
});
