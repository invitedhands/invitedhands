import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RepoEntry } from '@invitedhands/protocol';
import type { SqlValue } from '../src/driver.ts';
import { LIMITS } from '../src/limits.ts';
import { fill } from './scale.ts';
import { HOUR, MINUTE, World } from './world.ts';

/**
 * With many projects a request may still only read what it needs. Node does not count the rows that a query reads, so
 * these tests ask the database how it runs each query, and count what comes back.
 */

const SIZE = { projects: 200, tasks: 2000, busiest: 50, results: 5 };
const BUSIEST = { owner: 'own0', name: 'r0' };

/** Queries that were run since, with the largest number of rows that one of them returned. */
function watch(w: World): { queries: Map<string, number>; plan: (sql: string) => string } {
  const queries = new Map<string, number>();
  const exec = w.driver.exec.bind(w.driver);
  w.driver.exec = (sql: string, ...params: SqlValue[]) => {
    const rows = exec(sql, ...params);
    queries.set(sql, Math.max(rows.length, queries.get(sql) ?? 0));
    return rows;
  };
  const plan = (sql: string): string => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((match) => Number(match[1]));
    const count = numbered.length > 0 ? Math.max(...numbered) : sql.split('?').length - 1;
    return exec(`EXPLAIN QUERY PLAN ${sql}`, ...new Array<null>(count).fill(null))
      .map((row) => String(row.detail))
      .join('\n');
  };
  return { queries, plan };
}

/** Reading a whole table, or everything that waits anywhere, without a limit. */
const readsEverything = (sql: string, plan: string): boolean =>
  /^SCAN (?:tasks|repositories|leases|participation|issues|attestations|releases|standing_checks|r|t|l|i|s)\b/m.test(
    plan,
  ) ||
  (/\b(?:tasks_review|repositories_offers)\b/.test(plan) && !/\bLIMIT \?/.test(sql));

test('no step of a claim or a review reads everything there is', async () => {
  const w = await World.create();
  const people = await w.people('a', 'b', 'c', 'd', 'e');
  fill(w.driver, w.now, SIZE);
  const { queries, plan } = watch(w);
  const work = await w.mustClaim(people[0]!, ['correctness', 'test_run']);
  await w.send(people[0]!.key, 'POST', `/v1/leases/${work.lease.id}/renew`, { fence: work.lease.fence });
  await w.send(people[0]!.key, 'POST', `/v1/leases/${work.lease.id}/release`, { fence: work.lease.fence });
  await w.claim(people[1]!, ['implementer']);
  await w.mustClaim(people[2]!, ['implementer', 'security'], { repositories: [BUSIEST] });
  await w.claim(people[3]!, ['test_run'], { profiles: [] });
  // By now the lists are old, and some leases have run out.
  w.now += HOUR + MINUTE;
  await w.claim(people[4]!, ['implementer']);
  await w.send(people[0]!.key, 'GET', `/v1/tasks/${work.task_id}`);
  w.store.dueTasks();
  assert.ok(queries.size > 30, 'control: the requests were seen');
  for (const [sql, rows] of queries) {
    assert.ok(!readsEverything(sql, plan(sql)), `${sql}\n${plan(sql)}`);
    assert.ok(rows <= LIMITS.maintenanceTasks / 2, `${rows} rows from ${sql}`);
  }
  assert.ok(
    readsEverything('', plan('SELECT * FROM tasks WHERE state = ?')),
    'control: a scan is recognised',
  );
});

test('looking for pull requests without a label reads a few projects and only their part', async () => {
  const w = await World.create();
  const [alice, bob] = await w.people('alice', 'bob');
  fill(w.driver, w.now, { projects: 200, tasks: 0, busiest: 0, standing: 20 });
  const { queries, plan } = watch(w);
  assert.equal((await w.claim(alice!, ['correctness'])).work, null);
  await w.claim(bob!, ['correctness'], { repositories: [BUSIEST] });
  assert.ok(
    [...queries.keys()].some((sql) => sql.includes('standing_checks s')),
    'control: it looked at the authors',
  );
  for (const [sql, rows] of queries) {
    assert.ok(!readsEverything(sql, plan(sql)), `${sql}\n${plan(sql)}`);
    assert.ok(rows <= 100, `${rows} rows from ${sql}`);
  }
  const looked = w.driver.exec('SELECT COUNT(*) AS n FROM repositories WHERE offers = 1')[0]!.n as number;
  assert.ok(looked <= LIMITS.projectsPerClaim + 1, 'control: the others are left for the next claim');
  assert.ok(looked > 1);
});

test('every waiting task is drawn after some time, however many there are', async () => {
  const w = await World.create();
  fill(w.driver, w.now, { projects: 60, tasks: 700, busiest: 5 });
  const caller = {
    device_id: (await w.person('alice')).key.deviceId,
    nonce: 'n',
    created: w.now / 1000,
    request: 'r',
  };
  const request = { roles: ['correctness' as const], repositories: [], profiles: [] };
  const undrawn = () =>
    w.driver.exec("SELECT id FROM tasks WHERE state = 'independent_review' AND draw_at = 0").length;
  const before = undrawn();
  assert.ok(before > 20 * LIMITS.drawsPerClaim, `control: ${before} of them wait`);
  for (let n = 0; n < 20; n++) w.store.planClaim(caller, request);
  assert.ok(w.count('drawn') > 20, 'control');
  const done = before - undrawn();
  // The first question of somebody looks for changes of their own as well.
  assert.ok(
    done >= 20 * LIMITS.drawsPerClaim && done <= 21 * LIMITS.drawsPerClaim,
    `each request does a part of them: ${done}`,
  );
});

test('a large list is used again for a while, a small one is always new', async () => {
  const w = await World.create();
  const list = async () =>
    (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories;
  const alice = await w.person('alice');
  assert.deepEqual(await list(), []);
  await w.register(alice);
  assert.equal((await list()).length, 1, 'a new project shows at once');
  fill(w.driver, w.now, SIZE);
  const full = await list();
  assert.equal(full.length, 1 + SIZE.projects, 'nothing is left out');
  const { queries } = watch(w);
  assert.deepEqual(await list(), full);
  assert.equal(queries.size, 0);
  w.now += HOUR;
  await list();
  assert.ok(queries.size > 0, 'it is made anew later');
  const busiest = full.find((entry) => entry.name === BUSIEST.name)!;
  assert.ok(busiest.reviews_wanted > 20, JSON.stringify(busiest));
  assert.ok(full.filter((entry) => entry.implementations_wanted === 20).length > 100);
});
