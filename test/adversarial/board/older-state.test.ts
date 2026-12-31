import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { BoardDatabase } from '../../../packages/board/src/database.ts';
import { nodeDriver } from '../../../packages/board/src/node-driver.ts';
import { storePort } from '../../../packages/board/src/port.ts';
import { HOUR, type Person, REPO, World } from '../../../packages/board/test/world.ts';

/**
 * The operator sets the whole database back. What people and the operator refused since then has to hold in the older
 * state as well. The database is real, Cloudflare's older states are made up here: a test says when one is kept.
 */

interface Board {
  w: World;
  /** Keeps the state of this moment and gives its time. An hour goes by before and after. */
  keep(): number;
  back(to: number | 'undo'): Promise<Record<string, unknown>>;
}

async function start(t: TestContext): Promise<Board> {
  const folder = mkdtempSync(join(tmpdir(), 'older-'));
  const kept: { at: number; file: string }[] = [];
  let world: World | null = null;
  let next: string | null = null;
  const besideDriver = nodeDriver(':memory:');
  t.after(() => {
    try {
      world?.driver.close();
    } catch {
      // Already closed.
    }
    try {
      besideDriver.close();
    } catch {
      // Already closed.
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const settings = { releases: true, clock: () => world!.now };
  const copy = (): string => {
    const file = join(folder, crypto.randomUUID());
    world!.driver.exec('VACUUM INTO ?', file);
    return file;
  };
  const older = {
    getBookmarkForTime: async (time: number) => kept.findLast(({ at }) => at <= time)!.file,
    onNextSessionRestoreBookmark: async (bookmark: string) => {
      next = bookmark;
      return copy();
    },
  };
  const beside = new BoardDatabase(besideDriver, older, settings);
  let database: BoardDatabase;
  const restart = (): void => {
    if (next !== null) {
      const file = join(folder, crypto.randomUUID());
      copyFileSync(next, file);
      world!.driver.close();
      world!.driver = nodeDriver(file);
    }
    next = null;
    database = new BoardDatabase(world!.driver, older, settings);
  };
  const w = await World.create({
    service: {
      store: storePort((method, args) => database.call(method, args)),
      past: {
        beside: storePort((method, args) => beside.call(method, args)),
        close: async (mark) => database.close(mark),
        choose: (mark, to) => database.choose(mark, to),
        restart: async () => restart(),
      },
    },
  });
  world = w;
  restart();
  return {
    w,
    keep() {
      w.now += HOUR;
      kept.push({ at: w.now, file: copy() });
      w.now += HOUR;
      return w.now - HOUR;
    },
    async back(to) {
      const time = to === 'undo' ? to : new Date(to).toISOString();
      const { status, body } = await w.send(w.keys.operator, 'POST', '/v1/admin', {
        action: 'go_back',
        to: time,
      });
      assert.equal(status, 200, JSON.stringify(body));
      return body as Record<string, unknown>;
    },
  };
}

const asks = async (w: World, { key }: Person): Promise<number> =>
  (await w.send(key, 'POST', '/v1/claims', { roles: ['security'] })).status;

test('a project that was blocked since then stays blocked', async (t) => {
  const { w, keep, back } = await start(t);
  await w.register(await w.person('owner'));
  const before = keep();
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  const ann = await w.person('ann');
  assert.equal((await w.claim(ann, ['implementer'], { repositories: [REPO] })).work, null);
  await back(before);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  const again = await w.person('ann');
  assert.equal((await w.claim(again, ['implementer'], { repositories: [REPO] })).work, null);
});

test('a project that the older state never knew stays blocked as well', async (t) => {
  const { w, keep, back } = await start(t);
  const before = keep();
  await w.register(await w.person('owner'));
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal((await back(before)).projects_again, 1);
  await w.admin({ action: 'kill_switch', work: true, releases: true });
  const owner = await w.person('owner');
  const { status } = await w.send(owner.key, 'PUT', `/v1/repositories/${REPO.owner}/${REPO.name}`);
  const { work } = await w.claim(await w.person('ann'), ['implementer'], { repositories: [REPO] });
  assert.equal(work, null, `registering again: ${status}`);
});

test('whoever deleted their data stays deleted, also when the first try went back too far', async (t) => {
  const { w, keep, back } = await start(t);
  const long_ago = keep();
  const ann = await w.person('ann');
  const shortly_before = keep();
  assert.equal((await w.send(ann.key, 'DELETE', '/v1/devices/me')).status, 200);
  w.now += HOUR;
  await back(long_ago);
  w.now += HOUR;
  await back(shortly_before);
  assert.deepEqual(w.driver.exec('SELECT login FROM devices'), []);
});

test('a computer that was disconnected stays so, also when the first try went back too far', async (t) => {
  const { w, keep, back } = await start(t);
  const long_ago = keep();
  const ann = await w.person('ann');
  const shortly_before = keep();
  await w.admin({ action: 'revoke_device', device_id: ann.key.deviceId });
  assert.notEqual(await asks(w, ann), 200);
  w.now += HOUR;
  await back(long_ago);
  w.now += HOUR;
  await back(shortly_before);
  assert.notEqual(await asks(w, ann), 200);
});

test('a time that is none changes nothing', async (t) => {
  const { w } = await start(t);
  for (const to of ['yesterday', '', '2026-13-45T00:00:00Z']) {
    const { status } = await w.send(w.keys.operator, 'POST', '/v1/admin', { action: 'go_back', to });
    assert.ok(status >= 400 && status < 500, `${to}: ${status}`);
  }
});
