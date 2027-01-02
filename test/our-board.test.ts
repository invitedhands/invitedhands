import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { importKey } from '@invitedhands/protocol';
import { PlaceRefused, settingsFrom } from '../packages/board/src/config.ts';
import { startBoard } from '../packages/board/src/node.ts';
import { requestFrom } from '../packages/board/src/operate.ts';
import { NO_MODES, newFolder } from '../packages/companion/test/system.ts';
import type { Files } from '../tools/our-board/cloudflare.ts';
import { addressFrom, makeFolder } from '../tools/our-board/folder.ts';
import { ourBoard, type World } from '../tools/our-board/main.ts';
import { type Version, versionOf, whatGoesUp } from '../tools/our-board/version.ts';

/** The real board, and a made-up Cloudflare that starts it on this computer. Nothing is put on the internet. */

const KEY = `github_pat_${'a'.repeat(60)}`;
const ROOT = path.resolve(import.meta.dirname, '..');

interface Running {
  at: string;
  vars: Record<string, string>;
  secrets: Record<string, string>;
  close(): Promise<void>;
}

function setting(t: TestContext, { typed = [KEY], fails = false } = {}) {
  const parent = newFolder('our-board-', (remove) => t.after(remove));
  const said: string[] = [];
  /** How often nothing answers yet. */
  const silent = { left: 0 };
  const asked: [string, Files][] = [];
  /** By name, as Cloudflare keeps them. */
  const programs = new Map<string, Running>();
  const answer = (question: string): string => {
    said.push(question);
    return typed.shift() ?? '';
  };
  const world: World = {
    talk: {
      say: (...lines) => void said.push(...lines),
      ask: async (question) => answer(question),
      askHidden: async (question) => answer(question),
      alone: (body) => body(),
    },
    root: ROOT,
    is_terminal: true,
    patience_ms: 0,
    async cloudflare(words, files) {
      const name = String(files.configuration.name);
      const there = programs.get(name);
      await files.before(there?.vars ?? null);
      asked.push([words[0]!, files]);
      if (fails) return false;
      await there?.close();
      programs.delete(name);
      if (words[0] !== 'delete')
        programs.set(name, await start(files, { ...there?.secrets, ...files.secrets }));
      return true;
    },
    fetch: async (input, init) => {
      const { origin, pathname } = new URL(String(input));
      const running = [...programs.values()].find(({ vars }) => vars.BOARD_ORIGIN === origin);
      if (!running || silent.left-- > 0) throw new TypeError('fetch failed');
      return fetch(`${running.at}${pathname}`, init);
    },
  };
  t.after(() => Promise.all([...programs.values()].map(({ close }) => close())));
  const folder = path.join(parent, 'board');
  const run = (command: string, rest: string[] = [], values = {}): Promise<number> => {
    said.length = 0;
    return ourBoard({ command, rest: [folder, ...rest], values }, world);
  };
  const file = (): { board_key: string | null } =>
    JSON.parse(readFileSync(path.join(folder, 'board.json'), 'utf8'));
  const inOther = (command: string, rest: string[] = [], values = {}): Promise<number> => {
    said.length = 0;
    return ourBoard({ command, rest: [`${folder}-2`, ...rest], values }, world);
  };
  return { run, inOther, folder, asked, file, world, silent, programs, text: () => said.join('\n') };
}

/** What Cloudflare would do with what it was given. */
async function start({ configuration }: Files, secrets: Record<string, string>): Promise<Running> {
  const all = configuration.vars as Record<string, string>;
  const { BOARD_ORIGIN, BOARD_PUBLIC_KEY, BOARD_DATA_IN = 'eu', ...vars } = all;
  const key = await importKey({ publicKey: BOARD_PUBLIC_KEY!, privateKey: secrets.BOARD_PRIVATE_KEY! });
  const port = await freePort();
  const board = await startBoard({
    config: {
      ...(await settingsFrom(vars, [])),
      ...{ key, origin: BOARD_ORIGIN!, data_in: BOARD_DATA_IN === 'anywhere' ? null : BOARD_DATA_IN },
    },
    reader: new FakeGitHub(),
    database: ':memory:',
    maintenanceMs: 0,
    port,
  });
  return { at: `http://127.0.0.1:${port}`, vars: all, secrets, close: () => board.close() };
}

/** The board knows itself only by its public address, so the port has to be known before. */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

test('people may copy the address as Cloudflare shows it', () => {
  const free = 'https://invitedhands-board.somebody.workers.dev';
  for (const typed of ['somebody.workers.dev', 'https://Somebody.workers.dev/', free])
    assert.equal(addressFrom(typed, true), free);
  assert.equal(addressFrom(free, false), 'https://invitedhands-board-try.somebody.workers.dev');
  assert.equal(addressFrom('board.example.org', true), 'https://board.example.org');
  for (const typed of ['', 'somebody', 'http://board.example.org', 'board.example.org/path', 'a b.org'])
    assert.throws(() => addressFrom(typed, true), /is no address for a board/);
});

test('from a new folder to a real board that opens no pull request yet, and back to nothing', async (t) => {
  const { run, folder, asked, file, text } = setting(t, { typed: [KEY, 'delete', KEY] });
  assert.equal(await run('new', ['somebody.workers.dev'], { real: true }), 0, text());
  assert.equal(await run('look'), 1);
  assert.match(text(), /never put up/);

  assert.equal(await run('up'), 0, text());
  assert.match(text(), /It is a real one\.\nHands out work: yes\. Lets pull requests open: no\./);
  const [, first] = asked[0]!;
  assert.deepEqual(Object.keys(first.secrets!).sort(), ['BOARD_PRIVATE_KEY', 'GITHUB_TOKEN']);
  const { board_key } = file();

  assert.equal(await run('go'), 0);
  assert.match(text(), /Hands out work: yes\. Lets pull requests open: yes\./);
  assert.equal(await run('stop', ['releases']), 0);
  assert.match(text(), /Hands out work: yes\. Lets pull requests open: no\./);
  assert.equal(await run('stop'), 0);
  assert.match(text(), /Hands out work: no\. Lets pull requests open: no\./);
  assert.equal(await run('stop', ['everything']), 1);
  // One part leaves the other one as it is.
  assert.equal(await run('stop', ['releases']), 0);
  assert.match(text(), /Hands out work: no\. Lets pull requests open: no\./);
  assert.equal(await run('go', ['work']), 0);
  assert.match(text(), /Hands out work: yes\. Lets pull requests open: no\./);

  // A newer version of the program: the same key, which is only at Cloudflare.
  assert.equal(await run('up'), 0, text());
  assert.equal(asked[1]![1].secrets, undefined);
  assert.equal(file().board_key, board_key);

  assert.equal(await run('delete'), 0, text());
  assert.equal(await run('look'), 1);
  assert.equal(await run('up'), 0, text());
  assert.notEqual(file().board_key, board_key, 'a board that begins again gets a new key');
  assert.deepEqual(readdirSync(folder).sort(), ['board.json', 'operator.key.json']);
});

test('the key of the board is never in its folder, and nobody else can read the one of the operator', async (t) => {
  const { run, folder, asked } = setting(t);
  await run('new', ['somebody.workers.dev']);
  await run('up');
  const { BOARD_PRIVATE_KEY, GITHUB_TOKEN } = asked[0]![1].secrets!;
  for (const name of readdirSync(folder)) {
    const words = readFileSync(path.join(folder, name), 'utf8');
    assert.ok(!words.includes(BOARD_PRIVATE_KEY!) && !words.includes(GITHUB_TOKEN!), name);
    if (!NO_MODES) assert.equal(statSync(path.join(folder, name)).mode & 0o077, 0, name);
  }
  const words = JSON.stringify(asked[0]![1].configuration);
  assert.ok(!words.includes(BOARD_PRIVATE_KEY!) && !words.includes(GITHUB_TOKEN!));
});

test('a login for GitHub that can write is refused, and so is half a key', async (t) => {
  for (const typed of ['ghp_0123456789012345678901234567890123456789', 'gho_1234', 'github_pat_', '']) {
    const { run, asked } = setting(t, { typed: [typed] });
    await run('new', ['somebody.workers.dev']);
    assert.equal(await run('up'), 1);
    assert.equal(asked.length, 0);
  }
});

test('without a person at a terminal nothing is asked and nothing is deleted', async (t) => {
  const { run, asked, world } = setting(t);
  await run('new', ['somebody.workers.dev']);
  world.is_terminal = false;
  assert.equal(await run('up'), 1);
  assert.equal(await run('delete'), 1);
  assert.equal(asked.length, 0);
});

test('what Cloudflare gets: the free address or an own one, the standard setups, and nothing that costs', async (t) => {
  const { run, inOther, asked } = setting(t, { typed: [KEY, 'delete', KEY] });
  await run('new', ['somebody.workers.dev']);
  await run('up');
  const { configuration } = asked[0]![1];
  assert.equal(configuration.name, 'invitedhands-board-try');
  assert.equal(configuration.workers_dev, true);
  assert.ok(!('routes' in configuration));
  const { BOARD_SIMULATED, BOARD_RECIPES } = configuration.vars as Record<string, string>;
  assert.equal(BOARD_SIMULATED, 'true');
  const readmes = globSync('recipes/standard-*/README.md', { cwd: ROOT }).map((file) =>
    readFileSync(path.join(ROOT, file), 'utf8'),
  );
  const approved = BOARD_RECIPES!.split(',');
  assert.ok(approved.length >= 1);
  for (const digest of approved) {
    assert.ok(digest.startsWith('sha256:') && readmes.some((readme) => readme.includes(digest)), digest);
  }
  // Each of these is all that the free plan needs. A new one has to be looked at: does it cost something?
  assert.deepEqual(Object.keys(configuration).sort(), [
    ...['assets', 'compatibility_date', 'durable_objects', 'main', 'migrations', 'name', 'observability'],
    ...['preview_urls', 'secrets', 'send_metrics', 'triggers', 'vars', 'workers_dev'],
  ]);

  await inOther('new', ['board.example.org']);
  await run('delete');
  await inOther('up');
  const own = asked[2]![1].configuration;
  assert.equal(own.workers_dev, false);
  assert.deepEqual(own.routes, [{ pattern: 'board.example.org', custom_domain: true }]);
});

test('whoever looks at the board reads how many accounts a program keeps from work, and how to end that', async (t) => {
  const { run, world, text } = setting(t, { typed: [KEY] });
  await run('new', ['somebody.workers.dev']);
  assert.equal(await run('up'), 0, text());
  assert.doesNotMatch(text(), /no work for a while/);
  const board = world.fetch;
  world.fetch = async (input, init) => {
    const answer = await board(input, init);
    if (!String(input).endsWith('/v1/admin')) return answer;
    const body = (await answer.json()) as { metrics: Record<string, number> };
    return Response.json({
      ...{ ...body, metrics: { ...body.metrics, kept_out_accounts: 2 } },
      went_back_halfway: true,
    });
  };
  assert.equal(await run('look'), 0);
  assert.match(text(), /^Going back to an older state STOPPED HALFWAY\..* back .*board <day> <time>$/m);
  assert.match(text(), /^2 accounts get no work for a while.*ask .*board unblock_owner login=<name>$/m);
});

test('the data stays in the European Union, unless somebody says otherwise before the board is made', async (t) => {
  const { run, inOther, folder, asked, world, text } = setting(t, { typed: [KEY, KEY] });
  await run('new', ['somebody.workers.dev']);
  assert.match(text(), /will be in the European Union\. That cannot change later\./);
  assert.equal(await run('up'), 0, text());
  assert.match(text(), /Its database is in the European Union\./);

  // In another place there is another database, and an empty one.
  const file = path.join(folder, 'board.json');
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, before.replace('"eu"', '"us"'));
  assert.equal(await run('look'), 0);
  assert.match(
    text(),
    /Its database is NOT in the United States, as this folder says\. Cloudflare says: eu\./,
  );
  assert.equal(await run('up'), 1);
  assert.match(text(), /would begin again with an empty database, so nothing was changed/);
  assert.equal(asked.length, 1);

  assert.equal(await inOther('new', ['somebody.workers.dev'], { 'data-in': 'europe' }), 1);
  assert.match(text(), /There are: eu, us, anywhere/);
  await inOther('new', ['somebody.workers.dev'], { 'data-in': 'anywhere', real: true });
  assert.equal(await inOther('up'), 0, text());
  assert.match(text(), /Its database is anywhere in the world/);
  assert.equal((asked[1]![1].configuration.vars as Record<string, string>).BOARD_DATA_IN, 'anywhere');

  writeFileSync(file, before);
  world.fetch = async () => Response.json({ error: { message: PlaceRefused.ANSWER } }, { status: 503 });
  assert.equal(await run('look'), 1);
  assert.match(text(), /does not keep the data in the European Union for this account.*nothing is lost/);
  assert.match(text(), /our-board\.mjs delete .*\n.* new folder .* --data-in anywhere$/);
});

test('a board never takes over what another one has stored', async (t) => {
  const { run, inOther, folder, asked, text } = setting(t, { typed: [KEY, KEY, KEY] });
  await run('new', ['board.example.org']);
  assert.equal(await run('up'), 0, text());
  await inOther('new', ['board.example.org'], { real: true });
  assert.equal(await inOther('up'), 1);
  assert.match(text(), /Another board answers/);
  assert.equal(asked.length, 1);

  // The same after a try that was stopped halfway is no other board.
  const file = path.join(folder, 'board.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), is_up: false }));
  assert.equal(await run('up'), 0, text());
});

test('a real board opens nothing by itself, also when its address needs long to answer', async (t) => {
  const { run, silent, text } = setting(t);
  await run('new', ['somebody.workers.dev'], { real: true });
  // The question before it goes up, the one after it, and the look.
  silent.left = 2;
  assert.equal(await run('up'), 1);
  assert.match(text(), /does not answer yet/);
  assert.equal(await run('look'), 0, text());
  assert.match(text(), /Hands out work: yes\. Lets pull requests open: no\./);
});

test('only the folder that a board was made with replaces or deletes it', async (t) => {
  const { run, inOther, asked, programs, text } = setting(t, { typed: [KEY, KEY, 'delete'] });
  await run('new', ['somebody.workers.dev'], { real: true });
  assert.equal(await run('up'), 0, text());
  const { vars } = programs.get('invitedhands-board')!;
  await inOther('new', ['board.example.org'], { real: true });
  assert.equal(await inOther('delete'), 1);
  assert.match(text(), /No board was ever put up from this folder/);
  assert.equal(await inOther('up'), 1);
  assert.match(text(), /Another board has this place in your account/);
  assert.ok(text().includes(vars.BOARD_PUBLIC_KEY!));
  assert.equal(asked.length, 1);
  assert.equal(programs.get('invitedhands-board')?.vars, vars);
  assert.equal(await run('delete'), 0, text());
  assert.match(
    text(),
    /This takes https:\/\/invitedhands-board\.somebody\.workers\.dev off .* 0 people use it\./,
  );
});

test('in another account at Cloudflare nothing is made and nothing is said to be deleted', async (t) => {
  const { run, programs, text, file } = setting(t);
  await run('new', ['somebody.workers.dev']);
  await run('up');
  const [[name, ours]] = [...programs] as [[string, Running]];
  programs.clear();
  for (const command of ['up', 'delete']) {
    assert.equal(await run(command), 1);
    assert.match(text(), /Is it another account\?/);
  }
  programs.set(name, ours);
  assert.equal(await run('look'), 0, 'the folder still knows its board');
  assert.ok(file().board_key);
});

test('an own address that something else uses is left alone', async (t) => {
  const { run, world, asked, text } = setting(t);
  await run('new', ['board.example.org']);
  world.fetch = async () => new Response('used up for today', { status: 429 });
  assert.equal(await run('up'), 1);
  assert.match(text(), /Something is at https:\/\/board\.example\.org already: it answers with 429: used up/);
  assert.equal(asked.length, 0);
});

test('a real board is a version that Git has, and one for trying may be anything', async (t) => {
  const states: Version[] = [
    { commit: null, changed: [] },
    { commit: 'abc1234 of 2026-12-29', changed: ['packages/board/src/http.ts'] },
    { commit: 'abc1234 of 2026-12-29', changed: [] },
  ];
  for (const [at, state] of states.entries())
    for (const real of [true, false]) {
      const { run, world, asked, text } = setting(t);
      world.version = () => state;
      await run('new', ['somebody.workers.dev'], { real });
      const is_fine = !real || at === 2;
      assert.equal(await run('up'), is_fine ? 0 : 1, text());
      assert.equal(asked.length, is_fine ? 1 : 0);
      if (state.commit && is_fine) assert.match(text(), /This is the version abc1234 of 2026-12-29/);
    }
});

/** A repository that is thrown away, and Git in it. */
function repository(t: TestContext) {
  const folder = newFolder('our-board-', (remove) => t.after(remove));
  const git = (...words: string[]): string =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.com', ...words], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  git('init', '--quiet');
  return { folder, git };
}

test('a file that Git ignores counts where it would go up, and not elsewhere', (t) => {
  const { folder, git } = repository(t);
  mkdirSync(path.join(folder, 'packages/web'), { recursive: true });
  writeFileSync(path.join(folder, '.gitignore'), 'node_modules/\n*.log\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'Begin');
  mkdirSync(path.join(folder, 'node_modules/library'), { recursive: true });
  writeFileSync(path.join(folder, 'node_modules/library/index.js'), '');
  writeFileSync(path.join(folder, 'notes.log'), '');
  assert.deepEqual(versionOf(folder).changed, []);
  assert.match(whatGoesUp(versionOf(folder), true), /^This is the version /);

  writeFileSync(path.join(folder, 'packages/web/debug.log'), '');
  assert.deepEqual(versionOf(folder).changed, ['packages/web/debug.log']);
  assert.throws(() => whatGoesUp(versionOf(folder), true), /packages\/web\/debug\.log/);
});

test('the name of a changed file cannot give orders to the terminal', (t) => {
  const { folder, git } = repository(t);
  writeFileSync(path.join(folder, 'first.txt'), '');
  git('add', '.');
  git('commit', '--quiet', '--message', 'Begin');
  // Windows takes no ESC in a name, and does take a sign that turns the direction of text.
  const name = process.platform === 'win32' ? 'a\u202eb' : 'a\u001b[2J\u202eb';
  writeFileSync(path.join(folder, name), '');
  assert.throws(
    () => whatGoesUp(versionOf(folder), true),
    ({ message }: Error) => message.includes('a?b') && !/[\u001b\u202e]/.test(message),
  );
});

test('a file with a new name is one file that is different, and not two', (t) => {
  const { folder, git } = repository(t);
  writeFileSync(path.join(folder, 'before.txt'), 'the same text\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'Begin');
  git('mv', 'before.txt', 'after.txt');
  assert.deepEqual(versionOf(folder).changed, ['after.txt']);
});

test('no folder with a key inside of the project', async (t) => {
  const { world, text } = setting(t);
  for (const name of ['board', 'packages/board', '.', 'packages/../board'])
    assert.equal(
      await ourBoard({ command: 'new', rest: [path.join(ROOT, name), 'a.workers.dev'], values: {} }, world),
      1,
    );
  assert.match(text(), /is in the project, and the project is public/);
  assert.ok(!existsSync(path.join(ROOT, 'board')));
});

test('a folder inside of the project is refused also when its name begins with two dots', async (t) => {
  const parent = newFolder('our-board-', (remove) => t.after(remove));
  const root = path.join(parent, 'project');
  mkdirSync(root);
  const make = (folder: string) => makeFolder(root, folder, 'a.workers.dev', false, 'eu');
  await assert.rejects(make(path.join(root, '..board')), /is in the project/);
  assert.deepEqual(readdirSync(root), []);
  await make(path.join(parent, 'board'));
  assert.ok(existsSync(path.join(parent, 'board', 'operator.key.json')));
});

test('what a board answers cannot give orders to the terminal', async (t) => {
  const { run, world, text } = setting(t);
  await run('new', ['somebody.workers.dev']);
  assert.equal(await run('up'), 0, text());
  const board = world.fetch;
  const odd = '\u001b[2J\u202e';
  world.fetch = async (input, init) => {
    const answer = await board(input, init);
    if (!String(input).endsWith('/v1/admin')) return answer;
    const body = (await answer.json()) as { metrics: Record<string, unknown> };
    return Response.json({ ...body, data_in: odd, metrics: { ...body.metrics, accounts: odd } });
  };
  assert.equal(await run('look'), 0, text());
  assert.doesNotMatch(text(), /[\u001b\u202e]/);
  assert.equal(await run('ask', ['metrics']), 0, text());
  assert.doesNotMatch(text(), /\u202e/);
  world.fetch = async () => new Response(`no ${odd}`, { status: 500 });
  assert.equal(await run('look'), 1);
  assert.doesNotMatch(text(), /[\u001b\u202e]/);
});

test('a folder is made once, and a failed try leaves it as it was', async (t) => {
  const { run, folder, text } = setting(t, { fails: true });
  await run('new', ['somebody.workers.dev']);
  assert.equal(await run('new', ['somebody.workers.dev']), 1);
  assert.match(text(), /not empty/);
  assert.equal(await run('up'), 1);
  assert.equal(await run('look'), 1);
  assert.match(text(), /never put up/);
  writeFileSync(path.join(folder, 'board.json'), '{}');
  assert.equal(await run('look'), 1);
  assert.match(text(), /is not the folder of a board/);
});

test('the board goes back to a time on the clock of this computer, after a yes, and says how to undo it', async (t) => {
  const { run, world, text } = setting(t, { typed: [KEY, 'no', 'back', 'back', 'back'] });
  await run('new', ['somebody.workers.dev']);
  await run('up');
  assert.equal(await run('back', ['2026-12-29']), 1);
  assert.match(text(), /Type a day and a time, such as 2026-12-29 14:00, or undo/);
  assert.equal(await run('back', ['2026-12-29', '14:00']), 1);
  assert.match(text(), /Everything that it learned since then is gone[\s\S]*Stopped\./);

  const board = world.fetch;
  const sent: unknown[] = [];
  world.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body ?? 'null')) as { action: string } | null;
    if (body?.action !== 'go_back') return board(input, init);
    sent.push(body);
    return Response.json({ left_again: 2, blocked_again: 0, projects_again: 1 });
  };
  assert.equal(await run('back', ['2026-12-29', '14:00']), 0, text());
  assert.equal(await run('back', ['undo']), 0, text());
  assert.deepEqual(sent, [
    { action: 'go_back', to: new Date(2026, 11, 29, 14).toISOString() },
    { action: 'go_back', to: 'undo' },
  ]);
  assert.match(
    text(),
    /Deleted again: 2 computers\. Shut out again: 0 accounts and 1 project\.[\s\S]*To undo it, within 30 days: .* back .* undo/,
  );

  world.fetch = board;
  assert.equal(await run('back', ['undo']), 1);
  assert.match(text(), /The board refused: [\s\S]*database in a file/);
  world.is_terminal = false;
  assert.equal(await run('back', ['undo']), 1);
  assert.match(text(), /Please open a terminal yourself/);
});

test('the operator types words, and the board gets a request', async (t) => {
  assert.deepEqual(requestFrom(['revoke_owner', 'login=mallory']), {
    action: 'revoke_owner',
    login: 'mallory',
  });
  assert.deepEqual(requestFrom(['block_repository', 'repository=acme/widgets', 'blocked=true']), {
    action: 'block_repository',
    repository: { owner: 'acme', name: 'widgets' },
    blocked: true,
  });
  assert.deepEqual(requestFrom(['{"action":"metrics"}']), { action: 'metrics' });
  for (const words of [['drop'], ['revoke_owner'], ['revoke_owner', 'name=x'], ['{action:metrics}'], []])
    assert.throws(() => requestFrom(words));
  const { run, text } = setting(t);
  await run('new', ['somebody.workers.dev']);
  await run('up');
  assert.equal(await run('ask', ['projects_to_look_at']), 0, text());
  assert.match(text(), /"projects": \[\]/);
  assert.equal(await run('ask', ['drop']), 1);
});
