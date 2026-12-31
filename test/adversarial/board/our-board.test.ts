import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { type Settings, settingsFrom } from '../../../packages/board/src/config.ts';
import { startBoard } from '../../../packages/board/src/node.ts';
import { newFolder } from '../../../packages/companion/test/system.ts';
import { FakeGitHub } from '../../../packages/github/src/fake.ts';
import { importKey } from '../../../packages/protocol/src/index.ts';
import type { Files } from '../../../tools/our-board/cloudflare.ts';
import { ourBoard, type World } from '../../../tools/our-board/main.ts';

/**
 * The tool that puts our board on the internet, against a made-up Cloudflare that keeps programs by their name, as the
 * real one does. Boards run on this computer only, and the keys are made for the test.
 */

const ROOT = path.resolve(import.meta.dirname, '../../..');
const KEY = `github_pat_${'a'.repeat(60)}`;

interface Up {
  configuration: Files['configuration'];
  secrets: Record<string, string>;
  board: { port: number; close(): Promise<void> };
}

/** `slow`: how often a new address does not answer yet. */
function world(t: TestContext, { slow = 0 } = {}) {
  const parent = newFolder('our-board-', (remove) => t.after(remove));
  const programs = new Map<string, Up>();
  const said: string[] = [];
  const talk = {
    say: (...lines: string[]) => void said.push(...lines),
    ask: async () => 'delete',
    askHidden: async () => KEY,
    alone: <T>(body: () => Promise<T>) => body(),
  } as World['talk'];
  let left = slow;
  const place: World = {
    talk,
    root: ROOT,
    is_terminal: true,
    patience_ms: 0,
    async cloudflare([word], { configuration, secrets = {}, before: look }) {
      const name = String(configuration.name);
      const before = programs.get(name);
      // The real one answers with the settings that anybody in the account can read, and before anything changes.
      await look(before ? (before.configuration.vars as Record<string, string>) : null);
      await before?.board.close();
      programs.delete(name);
      if (word === 'delete') return true;
      const all = { ...before?.secrets, ...secrets };
      programs.set(name, { configuration, secrets: all, board: await start(configuration, all) });
      return true;
    },
    async fetch(input, init) {
      const { origin, pathname } = new URL(String(input));
      const up = [...programs.values()].find(
        ({ configuration }) => (configuration.vars as Settings).BOARD_ORIGIN === origin,
      );
      if (!up || left-- > 0) throw new TypeError('fetch failed');
      return fetch(`http://127.0.0.1:${up.board.port}${pathname}`, init);
    },
  };
  t.after(() => Promise.all([...programs.values()].map(({ board }) => board.close())));
  const run = (command: string, folder: string, rest: string[] = [], values = {}): Promise<number> => {
    said.length = 0;
    return ourBoard({ command, rest: [path.join(parent, folder), ...rest], values }, place);
  };
  return { run, programs, text: () => said.join('\n') };
}

async function start(configuration: Files['configuration'], secrets: Record<string, string>) {
  const { BOARD_ORIGIN, BOARD_PUBLIC_KEY, ...vars } = configuration.vars as Settings & Record<string, string>;
  const key = await importKey({ publicKey: BOARD_PUBLIC_KEY!, privateKey: secrets.BOARD_PRIVATE_KEY! });
  // Whoever asks in this test gives the public address, so the port may be any.
  const port = 20_000 + Math.floor(Math.random() * 30_000);
  const board = await startBoard({
    config: { ...(await settingsFrom(vars, [])), key, origin: BOARD_ORIGIN! },
    reader: new FakeGitHub(),
    database: ':memory:',
    maintenanceMs: 0,
    port,
  });
  return { port, close: () => board.close() };
}

const REAL = { real: true };
const keyOf = (up: Up | undefined): unknown =>
  (up?.configuration.vars as Record<string, string> | undefined)?.BOARD_PUBLIC_KEY;

test('a real board opens no pull request before `go`, also when its address needs long to answer', async (t) => {
  const { run, text } = world(t, { slow: 2 });
  assert.equal(await run('new', 'one', ['somebody.workers.dev'], REAL), 0);
  assert.equal(await run('up', 'one'), 1, 'it does not answer yet');
  assert.equal(await run('look', 'one'), 0, text());
  assert.match(text(), /Lets pull requests open: no\./);
});

test('a second folder does not replace the real board at another address', async (t) => {
  const { run, programs } = world(t);
  await run('new', 'first', ['somebody.workers.dev'], REAL);
  assert.equal(await run('up', 'first'), 0);
  const before = keyOf(programs.get('invitedhands-board'));
  await run('new', 'second', ['board.example.org'], REAL);
  assert.equal(await run('up', 'second'), 1);
  assert.equal(keyOf(programs.get('invitedhands-board')), before);
});

test('a folder whose board was never put up deletes no other one', async (t) => {
  const { run, programs } = world(t);
  await run('new', 'draft', ['somebody.workers.dev'], REAL);
  await run('new', 'used', ['board.example.org'], REAL);
  assert.equal(await run('up', 'used'), 0);
  assert.equal(await run('delete', 'draft'), 1);
  assert.ok(programs.has('invitedhands-board'));
});

test('a folder of a deleted board, or a copy of an old one, takes nothing from the board of today', async (t) => {
  const { run, programs, text } = world(t);
  await run('new', 'old', ['somebody.workers.dev'], REAL);
  assert.equal(await run('up', 'old'), 0);
  assert.equal(await run('delete', 'old'), 0, text());
  await run('new', 'today', ['board.example.org'], REAL);
  assert.equal(await run('up', 'today'), 0, text());
  const before = keyOf(programs.get('invitedhands-board'));
  for (const command of ['up', 'delete']) assert.equal(await run(command, 'old'), 1, command);
  assert.equal(keyOf(programs.get('invitedhands-board')), before);
});

test('the key that can stop and start a board cannot get into the public project', (t) => {
  // Only the published list counts, also in a download without the folder of Git, and never the settings of this computer.
  const project = newFolder('ignored-', (remove) => t.after(remove));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: project, env }).status;
  assert.equal(git('init', '--quiet'), 0);
  copyFileSync(path.join(ROOT, '.gitignore'), path.join(project, '.gitignore'));
  for (const file of ['operator.key.json', 'my-board/operator.key.json'])
    assert.equal(git('check-ignore', '--quiet', file), 0, file);
  assert.equal(git('check-ignore', '--quiet', 'package.json'), 1);
});
