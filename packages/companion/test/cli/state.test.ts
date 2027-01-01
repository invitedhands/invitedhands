import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { canonicalJson, generateKey, signEnvelope } from '@invitedhands/protocol';
import { ConfigSchema } from '../../src/config.ts';
import type { Deps } from '../../src/context.ts';
import { END_TYPE } from '../../src/program/lines.ts';
import { ConfigStore } from '../../src/state/config-store.ts';
import { StateError } from '../../src/state/files.ts';
import { HistoryStore } from '../../src/state/history.ts';
import { acquireLock, Busy } from '../../src/state/lock.ts';
import { NoticeStore } from '../../src/state/notices.ts';
import { statePaths } from '../../src/state/paths.ts';
import { madeUp } from '../program/made-up.ts';
import { linkFile, NO_FILE_LINKS, NO_MODES } from '../system.ts';
import { cli, environment, homeDir, INIT, NOW, Person, put, tempDir, World } from './helpers.ts';

const EMPTY = ConfigSchema.parse({ version: 1, board: null, login: null });
const mode = (file: string): string => (statSync(file).mode & 0o777).toString(8);

function place(t: TestContext, folder = tempDir) {
  const home = folder(t);
  return { home, paths: statePaths(environment(home), process.platform, home) };
}

test('settings from an older format are converted, and the old file is kept as a backup', (t) => {
  const { paths } = place(t);
  put(paths.config, JSON.stringify({ version: 0, server: null, login: null }));
  const store = new ConfigStore(paths, () => NOW, {
    0: ({ server, ...rest }) => ({ ...rest, board: server }),
  });
  assert.equal(store.load()!.board, null);
  assert.equal(JSON.parse(readFileSync(paths.config, 'utf8')).version, 1);
  const [backup] = store.backups();
  assert.equal(JSON.parse(readFileSync(path.join(paths.backups, backup!), 'utf8')).version, 0);
});

test('a failed conversion leaves the old settings exactly as they were', (t) => {
  const { paths } = place(t);
  const old = JSON.stringify({ version: 0, login: 'ada' });
  for (const step of [
    () => {
      throw new Error('broken step');
    },
    () => ({ nonsense: true }),
  ]) {
    put(paths.config, old);
    const store = new ConfigStore(paths, () => NOW, { 0: step });
    assert.throws(() => store.load(), StateError);
    assert.equal(readFileSync(paths.config, 'utf8'), old);
  }
});

test('settings from a newer version are not touched', (t) => {
  const { paths } = place(t);
  const text = JSON.stringify({ version: 9 });
  put(paths.config, text);
  assert.throws(() => new ConfigStore(paths, () => NOW).load(), /newer version/);
  assert.equal(readFileSync(paths.config, 'utf8'), text);
});

test('settings that cannot be read are a question, and ten backups are kept', async (t) => {
  const person = new Person(t, 'ada');
  const { paths } = person;
  let now = NOW;
  const store = new ConfigStore(paths, () => now++);
  store.update((config) => config, EMPTY);
  for (let jobs = 1; jobs <= 14; jobs++)
    store.update((old) => ({ ...old, budget: { ...old.budget, max_jobs_per_week: jobs } }));
  assert.equal(store.backups().length, 10);
  assert.doesNotMatch((await person.run(['doctor'])).text, /Bring those back/, 'nothing is wrong with them');
  put(paths.config, '{ damaged');
  assert.match((await person.run(['status'])).text, /To bring the previous ones back: invitedhands doctor/);
  const plain = person.env;
  person.env = { ...plain, CLAUDECODE: '1' };
  assert.doesNotMatch((await person.run(['doctor'])).text, /Bring those back/, 'an assistant is not asked');
  person.env = plain;
  assert.equal((await person.run(['doctor'], [[/Bring those back\?/, 'no']])).code, 1);
  assert.equal(readFileSync(paths.config, 'utf8'), '{ damaged');
  await person.run(
    ['doctor'],
    [[/from before the last change are still here[\s\S]*Bring those back\?/, 'yes']],
  );
  assert.equal(store.load()!.budget.max_jobs_per_week, 13);
});

test('one word that this version does not know takes nothing else out of the notices', (t) => {
  const { paths } = place(t);
  const store = new NoticeStore(paths);
  store.update((notices) => {
    notices.never_ask = true;
    notices.month_told = '2026-11';
    notices.alarm = { at: NOW, text: 'Something happened.' };
    notices.background.hold = { at: NOW, text: 'It waits.' };
  });
  const text = readFileSync(paths.notices, 'utf8');
  const write = <T>(change: (all: T) => void): void => {
    const all = JSON.parse(text);
    change(all);
    writeFileSync(paths.notices, JSON.stringify(all));
  };
  write((all: { background: { trial: string } }) => {
    all.background.trial = 'a word of a newer version';
  });
  const { never_ask, alarm, background, month_told } = store.load();
  assert.deepEqual([never_ask, alarm?.text, month_told], [true, 'Something happened.', '2026-11']);
  assert.match(
    background.hold?.text ?? '',
    /could not be read, so it does not know whether something waited/,
  );
  store.update(() => undefined);
  assert.deepEqual(store.load().background, background, 'it waits until the person goes on');

  write((all: { alarm: unknown; background: { hold: unknown } }) => {
    all.alarm = 'another form';
    all.background.hold = null;
  });
  assert.match(store.load().background.hold?.text ?? '', /could not be read/);
  write((all: { month_told: unknown; background: { hold: unknown } }) => {
    all.month_told = 11;
    all.background.hold = null;
  });
  assert.deepEqual([store.load().month_told, store.load().background.hold], [null, null]);

  for (const broken of ['{"version":1', '[]', '']) {
    writeFileSync(paths.notices, broken);
    const lost = store.load();
    assert.ok(lost.never_ask && lost.background.hold, 'whoever said "never ask" is not asked again');
  }
});

test('everything saved is private to this user', { skip: NO_MODES }, async (t) => {
  const person = new Person(t, 'ada');
  const { paths } = person;
  assert.equal((await person.run(INIT, [], false)).code, 0);
  await person.run(['stop'], [], false);
  for (const dir of [paths.configDir, paths.stateDir, paths.backups]) assert.equal(mode(dir), '700', dir);
  for (const dir of [paths.configDir, paths.stateDir, paths.backups])
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isFile()) assert.equal(mode(path.join(dir, entry.name)), '600', entry.name);
});

test('a symbolic link in place of the settings is refused and its target stays unchanged', {
  skip: NO_FILE_LINKS,
}, async (t) => {
  const person = new Person(t, 'ada');
  const { home, paths } = person;
  const target = put(path.join(home, 'precious.txt'), 'keep me');
  mkdirSync(paths.configDir, { recursive: true, mode: 0o700 });
  linkFile(t, target, paths.config);
  const { code, text } = await person.run(INIT, [], false);
  assert.equal(code, 1);
  assert.match(text, /link/);
  assert.equal(readFileSync(target, 'utf8'), 'keep me');
});

test('a device key that others can read is not used', { skip: NO_MODES }, async (t) => {
  const person = new Person(t, 'ada');
  const { paths } = person;
  await person.run(INIT, [], false);
  put(paths.key, '{}', 0o644);
  const { code, text } = await person.run(['status'], [], false);
  assert.equal(code, 1);
  assert.match(text, /can be read by other users/);
});

test('a lock belongs to one process and ends with it', async (t) => {
  const { paths } = place(t);
  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  const module = new URL('../../src/state/lock.ts', import.meta.url).href;
  const script = `import { acquireLock } from ${JSON.stringify(module)};
    globalThis.lock = acquireLock(${JSON.stringify(paths.workLock)}, 0);
    console.log('locked'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  if (!NO_MODES) assert.equal(mode(paths.workLock), '600');
  assert.throws(() => acquireLock(paths.workLock, 0), Busy);
  child.kill('SIGKILL');
  await once(child, 'exit');
  acquireLock(paths.workLock, 1000).release();
});

test('parallel changes do not overwrite each other', async (t) => {
  const { home } = place(t, homeDir);
  await cli(home, INIT);
  const names = ['one', 'two', 'three'];
  const runs = await Promise.all(names.map((name) => cli(home, ['projects', 'add', `acme/${name}`])));
  assert.deepEqual(
    runs.map((run) => run.code),
    [0, 0, 0],
  );
  const { out } = await cli(home, ['projects', 'list', '--offline']);
  assert.deepEqual([...out.matchAll(/^ {2}acme\/(\w+)/gm)].map(([, name]) => name).sort(), [...names].sort());
});

test('a damaged history line is skipped, and a damaged job counter never becomes a fresh budget', (t) => {
  const { paths } = place(t);
  const history = new HistoryStore(paths, () => NOW);
  history.append({
    ...{ board: 'https://c.test', owner: 'acme', name: 'widgets', issue: 1, role: 'correctness' },
    ...{
      task_id: 't',
      outcome: 'uploaded',
      detail: '',
      candidate: null,
      minutes: 1,
      simulated: false,
      log: null,
    },
  });
  writeFileSync(paths.history, `${readFileSync(paths.history, 'utf8')}{"half": \n`);
  assert.deepEqual([history.read().entries.length, history.read().damaged], [1, 1]);
  put(paths.ledger, 'garbage');
  assert.throws(() => history.tryStart(5));
});

test('the next job is possible a week after the one that used up the limit', (t) => {
  const { paths } = place(t);
  let now = NOW;
  const history = new HistoryStore(paths, () => now);
  assert.equal(history.nextStart(2), null);
  assert.ok(history.tryStart(2));
  now = NOW + 60_000;
  assert.ok(history.tryStart(2));
  const week = 7 * 24 * 60 * 60 * 1000;
  assert.deepEqual(
    [history.nextStart(3), history.nextStart(2), history.nextStart(1)],
    [null, NOW + week, now + week],
  );
  assert.equal(history.nextStart(0), null, 'with a limit of nothing there is no such time');
  now = NOW + week;
  assert.equal(history.nextStart(2), null);
  assert.ok(history.tryStart(2), 'and then it really starts');
});

test('uninstall lists first, removes only files of this program and keeps everything else', async (t) => {
  const person = new Person(t, 'ada');
  const { home, paths } = person;
  await person.run(INIT, [], false);
  await person.run(['stop'], [], false);
  const mine = [
    put(path.join(paths.configDir, 'notes.txt'), 'my notes'),
    put(path.join(paths.backups, 'config-mine.json'), 'my backup'),
    put(path.join(paths.stateDir, 'my-folder', 'files', 'work.md'), 'my work'),
    put(path.join(paths.logs, 'other.log'), 'my log'),
    put(path.join(home, 'config', 'other-program', 'config.json'), '{}'),
  ];
  const link = path.join(paths.stateDir, 'history.jsonl');
  const outside = put(path.join(home, 'outside.txt'), 'outside');
  linkFile(t, outside, link);
  const log = put(path.join(paths.logs, 'job-2026-12-28T12-00-00-0123abcd.log'), 'log');

  const dry = await person.run(['uninstall'], [], false);
  assert.equal(dry.code, 0);
  assert.ok(dry.text.includes(paths.config) && dry.text.includes(log));
  assert.match(dry.text, /Nothing was removed/);
  assert.ok(existsSync(paths.config));

  const { code, text } = await person.run(['uninstall', '--yes'], [], false);
  assert.equal(code, 0, text);
  assert.ok(!existsSync(paths.config) && !existsSync(paths.stateLock) && !existsSync(log));
  for (const file of [...mine, outside]) assert.ok(existsSync(file), `${file} must stay`);
});

test('uninstall leaves nothing behind when only this program used the folders', async (t) => {
  const person = new Person(t, 'ada');
  const { paths } = person;
  await person.run(INIT, [], false);
  await person.run(['stop'], [], false);
  assert.equal((await person.run(['uninstall', '--yes'], [], false)).code, 0);
  assert.ok(!existsSync(paths.configDir) && !existsSync(paths.stateDir));
  assert.match((await person.run(['uninstall'], [], false)).text, /nothing to remove/);
});

test('status says what is known about the own version, and asks nobody with --offline', async (t) => {
  const { key } = await generateKey();
  const line = await signEnvelope(
    key,
    END_TYPE,
    canonicalJson({ ended_versions: ['1.4.0'], ended_keys: [] }),
  );
  const world = await World.create();
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now });
  await person.run(INIT, [], false);
  await person.joinOnly(world);
  let asked = 0;
  const over: Partial<Deps> = {
    fetch: async (input, init) => {
      if (new URL(String(input)).host !== 'raw.githubusercontent.com') return world.fetch(input, init);
      asked++;
      const date = new Date(world.now).toUTCString();
      return Response.json({ lines: [line] }, { headers: { date } });
    },
    updates: async () => ({
      ...{ keys: { daily: key.publicKey, paper: key.publicKey }, running: '1.4.0', node: '24.24.0' },
      ...{ project: { owner: 'tidy', name: 'tidy' }, own: () => madeUp('1.4.0') },
      load: () => Promise.reject(new Error('not in this test')),
      startsWell: async () => true,
    }),
  };
  const offline = await person.run(['status', '--offline'], [], false, over);
  assert.doesNotMatch(offline.text, /1\.4\.0/);
  assert.equal(asked, 0);
  assert.match(
    (await person.run(['status'], [], false, over)).text,
    /Version 1\.4\.0 of this program must not work/,
  );
  assert.doesNotMatch(
    (await person.run(['status'], [], false)).text,
    /must not work/,
    'no keys, no question',
  );
});
