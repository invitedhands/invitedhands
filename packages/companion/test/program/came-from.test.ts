import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import type { System } from '../../src/background/timer.ts';
import { programPaths } from '../../src/platform/index.ts';
import { installedAt, rememberNode } from '../../src/program/came-from.ts';
import { ProgramPlace, settle } from '../../src/program/place.ts';
import { ANY, type FakeTimer, helper, YES_BY_ITSELF } from '../cli/by-itself.ts';
import { DAY, reviewWaiting, tempDir } from '../cli/helpers.ts';
import { madeUp } from './made-up.ts';

/**
 * Somebody removes the plugin or the package and thinks that this is all. The timer has a copy of its own, so it has to
 * notice. Claude Code is not started here: what it does with the folder of a plugin is from its documentation.
 */

const HOUR = 60 * 60 * 1000;

/** A package on this computer, as npm or an assistant puts it there. */
function install(folder: string): string {
  mkdirSync(path.join(folder, 'companion'), { recursive: true });
  writeFileSync(path.join(folder, 'companion', 'start.mjs'), '');
  return folder;
}

async function helping(t: TestContext, where: string) {
  const { world } = await reviewWaiting(t);
  const { person, timer: standIn } = helper(t, world);
  const place = new ProgramPlace(programPaths(process.platform, person.home));
  const plugins = path.join(person.home, 'plugins', 'invitedhands');
  const timer: FakeTimer & Pick<System, 'place' | 'settle' | 'from'> = Object.assign(standIn, {
    ...{ place, from: install(path.join(plugins, where)) },
    settle: () => settle(place, madeUp('1.4.0')),
  });
  await person.join(world, [], [[/Should this computer/, { pick: /No, ask me/ }]]);
  assert.equal((await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY])).code, 0);
  /** The timer starts our copy. That start says nothing about what the person installed. */
  const later = async (ms: number): Promise<void> => {
    world.now += ms;
    const { from } = timer;
    timer.from = null;
    const { code, text } = await timer.start();
    assert.equal(code, 0, text);
    timer.from = from;
  };
  const isOn = (): boolean[] => [person.config().schedule.enabled, timer.known];
  return { person, timer, plugins, later, isOn };
}

test('the folder is the one that the person started, never our own copy and never the source', (t) => {
  const home = realpathSync(tempDir(t));
  const place = new ProgramPlace(programPaths(process.platform, home));
  const startedWith = (file: string): string | null => {
    const [, before] = process.argv;
    process.argv[1] = file;
    try {
      return installedAt(place);
    } finally {
      process.argv[1] = before!;
    }
  };
  const plugin = install(path.join(home, 'plugins', '1.4.0'));
  const copy = install(path.join(place.paths.folder, '1.4.0'));
  writeFileSync(place.paths.start, '');
  assert.equal(startedWith(path.join(plugin, 'companion', 'start.mjs')), plugin);
  assert.equal(startedWith(path.join(copy, 'companion', 'start.mjs')), null);
  assert.equal(startedWith(place.paths.start), null, 'the timer');
  assert.equal(startedWith(path.join(home, 'cli.ts')), null);
});

test('whoever removes only the plugin gets no job any more, and after a month the entry is gone', async (t) => {
  const { person, timer, later, isOn } = await helping(t, '1.4.0');
  // Its folder stays for weeks, with this mark.
  writeFileSync(path.join(timer.from!, '.orphaned_at'), '');
  await later(5 * HOUR);
  assert.equal(person.runs.length, 0);
  assert.deepEqual(isOn(), [true, true], 'an update looks the same for a moment');
  await later(30 * DAY);
  assert.equal(person.runs.length, 0);
  assert.deepEqual(isOn(), [false, false]);
});

test('the same holds for a package that npm removed', async (t) => {
  const { person, timer, later, isOn } = await helping(t, 'companion');
  rmSync(timer.from!, { recursive: true });
  await later(5 * HOUR);
  await later(30 * DAY);
  assert.equal(person.runs.length, 0);
  assert.deepEqual(isOn(), [false, false]);
});

test('an update of the plugin changes nothing, also before anybody starts the new version', async (t) => {
  const { person, timer, plugins, later, isOn } = await helping(t, '1.4.0');
  writeFileSync(path.join(timer.from!, '.orphaned_at'), '');
  install(path.join(plugins, '1.5.0'));
  await later(5 * HOUR);
  await later(DAY);
  assert.equal(person.runs.length, 1);
  assert.deepEqual(isOn(), [true, true]);
});

test('a package that is away for an hour, and one that lies somewhere else now, count as installed', async (t) => {
  const { person, timer, plugins, later, isOn } = await helping(t, 'companion');
  const away = path.join(plugins, 'away');
  renameSync(timer.from!, away);
  await later(5 * HOUR);
  assert.equal(person.runs.length, 0);
  renameSync(away, timer.from!);
  await later(HOUR);
  assert.equal(person.runs.length, 1, 'it goes on at once');

  // Another Node.js has another folder for its packages. The first command from there is enough.
  rmSync(timer.from!, { recursive: true });
  timer.from = install(path.join(plugins, 'other', 'companion'));
  await person.run(['status'], [], false);
  await later(5 * HOUR);
  await later(DAY);
  assert.deepEqual(isOn(), [true, true]);
});

test('a drive that is not connected for two weeks, and a program that somebody moved, are no goodbye', async (t) => {
  const { person, timer, plugins, later, isOn } = await helping(t, 'companion');
  const away = path.join(plugins, 'away');
  renameSync(timer.from!, away);
  await later(5 * HOUR);
  // The computer was off meanwhile, so this is only the second look.
  await later(14 * DAY);
  assert.deepEqual([person.runs.length, isOn()], [0, [true, true]]);
  timer.from = away;
  await person.run(['status', '--offline'], [], false);
  await later(5 * HOUR);
  assert.equal(person.runs.length, 1, 'one command from the new place is enough');
});

test('whoever comes back after it ended reads why, until they decide anew', async (t) => {
  const { person, timer, later } = await helping(t, 'companion');
  rmSync(timer.from!, { recursive: true });
  await later(5 * HOUR);
  await later(31 * DAY);
  const said = async () => (await person.run(['schedule'], [], false)).text;
  assert.match(
    await said(),
    /asks you before each job\.\nIt helped by itself until .* gone from its folder for 30 days/,
  );
  await person.run(['schedule', 'off'], [], false);
  assert.doesNotMatch(await said(), /helped by itself until/);
});

test('many versions of the plugin do not push out the package of npm', async (t) => {
  const { person, timer, plugins, later, isOn } = await helping(t, 'npm');
  for (const minor of [1, 2, 3, 4, 5, 6]) {
    timer.from = install(path.join(plugins, 'plugin', `1.${minor}.0`));
    await person.run(['status', '--offline'], [], false);
  }
  rmSync(path.join(plugins, 'plugin'), { recursive: true });
  await later(5 * HOUR);
  assert.equal(person.runs.length, 1);
  assert.deepEqual(isOn(), [true, true]);
});

test('after a new Node.js in another folder, the next command writes the entry anew', async (t) => {
  const { person, timer, isOn } = await helping(t, 'companion');
  const status = async () => (await person.run(['status', '--offline'], [], false)).text;
  assert.doesNotMatch(await status(), /Node\.js/);
  // As after `brew upgrade node`: the folder of the old one is gone.
  rememberNode(timer, path.join(path.dirname(timer.from!), 'node-24.11.0', 'node'));
  const before = timer.steps.length;
  assert.match(await status(), /Node\.js was in another folder before/);
  assert.ok(timer.steps.length > before);
  assert.deepEqual(isOn(), [true, true]);
  assert.doesNotMatch(await status(), /Node\.js/);
});
