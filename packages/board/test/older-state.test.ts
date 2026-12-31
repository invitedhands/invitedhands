import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { BoardDatabase } from '../src/database.ts';
import { LIMITS } from '../src/limits.ts';
import { nodeDriver } from '../src/node-driver.ts';
import type { Past } from '../src/older-state.ts';
import { storePort } from '../src/port.ts';
import type { ServiceOptions } from '../src/service.ts';
import { onlyWhatThePageSays, tracesOf } from './kept.ts';
import { DAY, HOUR, MINUTE, type Person, policyText, REPO, World } from './world.ts';

/**
 * An older state of the whole database comes back. The database is real, and the older states of Cloudflare are made up:
 * a test says when one is kept. With Cloudflare's own way to start again it runs in `worker.workerd.ts`.
 */

class Time {
  readonly #folder: string;
  readonly #states: { at: number; file: string }[] = [];
  /** Tests replace it to stop halfway. */
  onRestart = (): void => {};
  #world!: World;
  #next: string | null = null;
  database!: BoardDatabase;
  readonly beside: BoardDatabase;
  readonly besideSql = nodeDriver(':memory:');

  constructor(folder: string) {
    this.#folder = folder;
    this.beside = new BoardDatabase(this.besideSql, this.#older, this.#settings);
  }

  static async start(t: TestContext, more: Partial<ServiceOptions> = {}): Promise<{ w: World; time: Time }> {
    const folder = mkdtempSync(join(tmpdir(), 'board-'));
    const time = new Time(folder);
    t.after(() => {
      time.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    });
    const past: Past = {
      beside: storePort((method, args) => time.beside.call(method, args)),
      close: async (mark) => time.database.close(mark),
      choose: (mark, to) => time.database.choose(mark, to),
      restart: async () => time.restart(),
    };
    const store = storePort((method, args) => time.database.call(method, args));
    const w = await World.create({ service: { store, past, ...more } });
    time.#world = w;
    time.restart();
    return { w, time };
  }

  get #settings() {
    return { releases: true, clock: () => this.#world.now };
  }

  /** Keeps the state of this moment. */
  keep(): number {
    this.#states.push({ at: this.#world.now, file: this.#copy() });
    return this.#world.now;
  }

  #copy(): string {
    const file = join(this.#folder, `${this.#states.length}-${crypto.randomUUID()}.sqlite`);
    this.#world.driver.exec('VACUUM INTO ?', file);
    return file;
  }

  readonly #older = {
    getBookmarkForTime: async (time: number): Promise<string> => {
      const found = this.#states.findLast(({ at }) => at <= time);
      if (!found) throw new Error('nothing was kept then');
      return found.file;
    },
    onNextSessionRestoreBookmark: async (bookmark: string): Promise<string> => {
      this.#next = bookmark;
      return this.#copy();
    },
  };

  close(): void {
    try {
      this.#world?.driver.close();
    } catch {
      // Already closed.
    }
    try {
      this.besideSql.close();
    } catch {
      // Already closed.
    }
  }

  restart(): void {
    this.onRestart();
    if (this.#next !== null) {
      // A state stays as it was, also when it comes back twice.
      const file = join(this.#folder, `${crypto.randomUUID()}.sqlite`);
      copyFileSync(this.#next, file);
      this.#world.driver.close();
      this.#world.driver = nodeDriver(file);
    }
    this.#next = null;
    this.database = new BoardDatabase(this.#world.driver, this.#older, this.#settings);
  }
}

const back = (w: World, to: number | 'undo', more: Record<string, unknown> = {}) =>
  w.send<Record<string, unknown>>(w.keys.operator, 'POST', '/v1/admin', {
    ...{ action: 'go_back', to: to === 'undo' ? to : new Date(to).toISOString() },
    ...more,
  });
const said = ({ status, body }: Awaited<ReturnType<typeof back>>) => {
  assert.equal(status, 409, JSON.stringify(body));
  return JSON.stringify(body);
};
const is = async (w: World, by: Person): Promise<string> => {
  const { status, body } = await w.send(by.key, 'POST', '/v1/claims', { roles: ['security'] });
  return `${status} ${(body as unknown as { error?: { says?: string } }).error?.says ?? ''}`;
};
/** Reads the notes beside, and lets go of them again. */
const notes = (time: Time) => {
  const answer = time.beside.call('openNotes', [{ device_id: '', created: 0, nonce: crypto.randomUUID() }]);
  if (answer.ok) time.beside.call('keepNotes', [answer.value, true]);
  return answer;
};

test('whoever deleted their data since then is deleted once more, with everything they did', async (t) => {
  const { w, time } = await Time.start(t);
  const { author, task } = await w.candidate();
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.review(ann, 'correctness');
  const kept = time.keep();
  const traces = [author, ann].map(({ key }) => tracesOf(w.driver, key.deviceId));
  w.now += HOUR;
  for (const { key } of [author, ann])
    assert.equal((await w.send(key, 'DELETE', '/v1/devices/me')).status, 200);
  const late = await w.person('late');

  w.now += HOUR;
  const { status, body } = await back(w, kept + MINUTE);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.left_again, 2);
  for (const one of traces) onlyWhatThePageSays(w.driver, one);
  assert.notEqual(w.state(task), 'independent_review', 'nobody goes on with a change that was taken back');
  const [left] = w.driver.exec('SELECT until FROM left_in_review');
  assert.equal(left!.until, kept + HOUR + LIMITS.leftInReviewMs, 'counted from the day on which they left');
  assert.deepEqual(
    [await is(w, author), await is(w, ann), await is(w, late), await is(w, bob)],
    ['401 not_connected', '401 not_connected', '401 not_connected', '503 work_paused'],
  );
  assert.deepEqual(notes(time), {
    ok: true,
    value: { stays: null, undo: (notes(time) as { value: { undo: string } }).value.undo },
  });
});

test('whoever was shut out since then stays out, and nobody gets work before the operator has looked', async (t) => {
  const { w, time } = await Time.start(t);
  const [eve, bob] = (await w.people('eve', 'bob')) as [Person, Person];
  const kept = time.keep();
  w.now += HOUR;
  await w.admin({ action: 'revoke_owner', login: 'eve' });
  await w.admin({ action: 'revoke_device', device_id: bob.key.deviceId });
  w.now += HOUR;
  const { body } = await back(w, kept);
  assert.equal(body.blocked_again, 1);
  assert.deepEqual([await is(w, eve), await is(w, bob)], ['403 disconnected', '403 disconnected']);
  await assert.rejects(w.person('eve'), /account_blocked/);
  const info = (await w.send(null, 'GET', '/v1/info')).body as Record<string, unknown>;
  assert.deepEqual([info.accepting_work, info.releases_enabled], [false, false]);
});

test('no request counts a second time because the database forgot it', async (t) => {
  const { w, time } = await Time.start(t);
  const ann = await w.person('ann');
  const kept = time.keep();
  w.now += HOUR;
  const again = await w.sign(ann.key, 'POST', '/v1/repositories', { owner: 'acme', name: 'widgets' });
  assert.equal((await w.deliver(again.clone())).status, 200);
  const order = { action: 'go_back', to: new Date(kept).toISOString() };
  const request = await w.sign(w.keys.operator, 'POST', '/v1/admin', order);
  assert.equal((await w.deliver(request.clone())).status, 200);
  assert.equal((await w.deliver(request.clone())).status, 401);
  assert.equal((await w.deliver(again.clone())).status, 401);
});

test('a time without a state changes nothing, and the board goes on', async (t) => {
  const { w, time } = await Time.start(t);
  const ann = await w.person('ann');
  assert.match(said(await back(w, 'undo')), /nothing to undo/);
  assert.match(said(await back(w, w.now + HOUR)), /none of them is this one/);
  assert.match(said(await back(w, w.now - 31 * DAY)), /none of them is this one/);
  assert.match(said(await back(w, w.now - HOUR)), /nothing was kept then/);
  assert.equal(await is(w, ann), '200 ');
  assert.deepEqual(notes(time), { ok: true, value: { stays: null, undo: null } });
});

test('it can be undone, and whoever left in between is deleted there as well', async (t) => {
  const { w, time } = await Time.start(t);
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const kept = time.keep();
  w.now += HOUR;
  const late = await w.person('late');
  assert.equal((await back(w, kept)).status, 200);
  assert.equal(await is(w, late), '401 not_connected');
  await w.send(ann.key, 'DELETE', '/v1/devices/me');
  const { body } = await back(w, 'undo');
  assert.equal(body.left_again, 1);
  assert.deepEqual(
    [await is(w, ann), await is(w, bob), await is(w, late)],
    ['401 not_connected', '503 work_paused', '503 work_paused'],
  );
});

test('a database that cannot be opened goes back too, and says first what nobody can know any more', async (t) => {
  const { w, time } = await Time.start(t);
  const ann = await w.person('ann');
  const kept = time.keep();
  w.now += HOUR;
  for (const table of ['settings', 'audit', 'tasks']) w.driver.exec(`DROP TABLE ${table}`);
  time.restart();
  assert.equal((await w.send(ann.key, 'POST', '/v1/claims', { roles: ['security'] })).status, 500);
  assert.match(said(await back(w, kept)), /cannot say any more: left, revoked_before\. .*blind=true/);
  const { status, body } = await back(w, kept, { blind: true });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.unreadable, ['left', 'revoked_before']);
  assert.equal(await is(w, ann), '503 work_paused');
});

test('when it stops halfway, the same request once more finishes it', async (t) => {
  const { w, time } = await Time.start(t);
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const kept = time.keep();
  w.now += HOUR;
  await w.send(ann.key, 'DELETE', '/v1/devices/me');
  time.onRestart = () => {
    time.onRestart = () => {};
    // The older state comes back, and whoever asked for it hears nothing any more.
    time.restart();
    throw new Error('the connection is gone');
  };
  assert.equal((await back(w, kept)).status, 500);
  assert.equal(await is(w, ann), '200 ', 'control: here they are again');
  const { body } = await back(w, kept);
  assert.equal(body.left_again, 1, JSON.stringify(body));
  assert.deepEqual([await is(w, ann), await is(w, bob)], ['401 not_connected', '503 work_paused']);
});

test('not before the newest line of the public record is at GitHub, or that day would be signed twice', async (t) => {
  let there = '';
  const { w, time } = await Time.start(t, { record: { read: async () => there } });
  const kept = time.keep();
  w.now += 2 * DAY;
  await w.service.lookAround();
  const { lines } = (await w.send<{ lines: unknown[] }>(null, 'GET', '/v1/record')).body;
  assert.ok(lines.length > 0, 'control');
  assert.match(said(await back(w, kept)), /newest line of the public record, for .* is not at GitHub yet/);
  there = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
  assert.equal((await back(w, kept)).status, 200);
});

test("a board on one's own computer says that its database is a file", async () => {
  const w = await World.create();
  const { status, body } = await back(w, w.now - HOUR);
  assert.equal(status, 404);
  assert.match(JSON.stringify(body), /put an older copy of the file in its place/);
});

test('a project that was shut since then stays shut, and one that stopped by itself for its week only', async (t) => {
  const { w, time } = await Time.start(t);
  const other = { owner: 'beta', name: 'gears' };
  w.addRepo(other, policyText());
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  await w.register(ann);
  await w.register(ann, other);
  const kept = time.keep();
  w.now += HOUR;
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  await w.admin({ action: 'block_repository', repository: other, blocked: true });
  // As when two people report it.
  w.driver.exec(`UPDATE repositories SET stopped_at = ? WHERE key = 'beta/gears'`, w.now);

  w.now += HOUR;
  const { status, body } = await back(w, kept);
  assert.deepEqual([status, body.projects_again], [200, 2]);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  const works = async (ref: typeof REPO): Promise<boolean> =>
    (await w.claim(bob, ['implementer'], { repositories: [ref] })).work !== null;
  assert.deepEqual([await works(REPO), await works(other)], [false, false]);
  const shut = w.driver.exec('SELECT key, blocked, stopped_at FROM repositories ORDER BY key');
  assert.deepEqual(
    shut.map(({ key, blocked, stopped_at }) => [key, blocked, stopped_at === null]),
    [
      ['acme/widgets', 1, true],
      ['beta/gears', 1, false],
    ],
  );
  const twice = await back(w, 'undo');
  assert.equal(twice.body.projects_again, 0, 'there they are shut already');
});

test('whoever left or was disconnected stays so in a later state too, after one that never had them', async (t) => {
  const { w, time } = await Time.start(t);
  const long_ago = time.keep();
  w.now += HOUR;
  const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
  const later = time.keep();
  w.now += HOUR;
  await w.send(ann.key, 'DELETE', '/v1/devices/me');
  await w.admin({ action: 'revoke_device', device_id: bob.key.deviceId });
  const out = async () => [await is(w, ann), await is(w, bob)];
  const [gone, disconnected] = await out();
  w.now += HOUR;
  assert.equal((await back(w, long_ago)).status, 200);
  w.now += HOUR;
  const { body } = await back(w, later);
  assert.equal(body.left_again, 1);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  assert.deepEqual(await out(), [gone, disconnected]);
  w.now += HOUR;
  await back(w, later);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  assert.deepEqual(await out(), [gone, disconnected], 'as often as you like');
});

test('the operator sees that it stopped halfway, until it was finished', async (t) => {
  const { w, time } = await Time.start(t);
  const halfway = async () => (await w.admin({ action: 'metrics' })).went_back_halfway;
  assert.equal(await halfway(), false);
  const kept = time.keep();
  w.now += HOUR;
  const restart = time.restart.bind(time);
  time.restart = () => {
    restart();
    throw new Error('the program was cut off');
  };
  assert.equal((await back(w, kept)).status, 500);
  time.restart = restart;
  assert.equal(await halfway(), true);
  assert.equal((await back(w, kept)).status, 200);
  assert.equal(await halfway(), false);
});

test('only one goes back at a time, and old requests beside are forgotten', async (t) => {
  const { w, time } = await Time.start(t);
  await w.people('ann');
  const kept = time.keep();
  w.now += HOUR;
  // Somebody else has begun and has not ended.
  time.beside.call('openNotes', [{ device_id: '', created: Math.floor(w.now / 1000), nonce: 'first' }]);
  assert.match(said(await back(w, kept)), /going back right now/);
  // It was cut off, so after a while the same may be asked again.
  w.now += 3 * MINUTE;
  assert.equal((await back(w, kept)).status, 200);
  assert.equal((await back(w, kept)).status, 200, 'one that ended holds nobody up');
  w.now += DAY;
  assert.equal((await back(w, kept)).status, 200);
  const [row] = time.besideSql.exec('SELECT COUNT(*) AS n FROM nonces');
  assert.equal(row!.n, 1);
});
