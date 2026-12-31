import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { entryFor, oddName, type Start } from '../../src/background/entry.ts';
import { isOfAProject } from '../../src/background/of-a-project.ts';
import { Timer, thisSystem } from '../../src/background/timer.ts';
import { Context } from '../../src/context.ts';
import { statePaths } from '../../src/platform/paths.ts';
import { FakeTimer, helper } from './by-itself.ts';
import { put, tempDir, World } from './helpers.ts';

/** What the timers of the three systems are told. Nothing here is given to a real one. */

const start = (over: Partial<Start> = {}): Start => ({
  node: '/usr/bin/node',
  script: '/opt/invitedhands/cli.js',
  env: { PATH: '/usr/bin:/home/ada/.local/bin' },
  ...over,
});
const linux = { platform: 'linux', env: {}, home: '/home/ada', uid: 1000 } as const;
const mac = { platform: 'darwin', env: {}, home: '/Users/ada', uid: 501 } as const;
const windows = {
  platform: 'win32',
  env: { LOCALAPPDATA: 'C:\\Users\\Ada Å\\AppData\\Local', SystemRoot: 'C:\\Windows' },
  home: 'C:\\Users\\Ada Å',
  uid: null,
} as const;

test('all three need no administrator, stay with the person, and give way to them', () => {
  const [service, timer] = entryFor(linux, start(), 7).files.map(({ text }) => text) as [string, string];
  assert.match(service, /^ExecStart="\/usr\/bin\/node" "\/opt\/invitedhands\/cli\.js" background$/m);
  assert.match(service, /^ConditionACPower=true$/m);
  assert.match(service, /^Nice=19$/m);
  assert.match(timer, /^OnCalendar=hourly\nRandomizedDelaySec=50min$/m);
  for (const { file, args } of entryFor(linux, start(), 7).on)
    assert.deepEqual([file, args[0]], ['/usr/bin/systemctl', '--user']);

  const plist = entryFor(mac, start({ node: '/opt/a&b/node' }), 7);
  assert.equal(plist.files[0]!.path, '/Users/ada/Library/LaunchAgents/invitedhands.plist');
  assert.match(
    plist.files[0]!.text,
    /<string>\/opt\/a&amp;b\/node<\/string>\n {4}<string>\/opt\/invitedhands\/cli\.js</,
  );
  assert.match(plist.files[0]!.text, /<key>Minute<\/key>\n {4}<integer>7</);
  assert.ok(plist.on.every(({ args }) => args[1] === 'gui/501'));

  const task = entryFor(windows, start({ node: 'C:\\node\\node.exe', script: 'C:\\Ada Å\\cli.js' }), 7);
  const [script, form] = task.files as [(typeof task.files)[number], (typeof task.files)[number]];
  assert.match(form.text, /<LogonType>InteractiveToken<[\s\S]*<RunLevel>LeastPrivilege</);
  assert.match(form.text, /<DisallowStartIfOnBatteries>true<[\s\S]*<WakeToRun>false</);
  assert.match(form.text, /T00:07:00<[\s\S]*wscript\.exe<\/Command>/i);
  assert.match(script.text, /C:\\\\Ada \\u00c5\\\\cli\.js/);
  assert.doesNotMatch(script.text, /[^\x00-\x7e]/, 'readable in every language of Windows');
});

test('the timer of Windows never takes its files or programs from a share or a relative folder', () => {
  for (const bad of ['\\\\attacker\\share', 'relative']) {
    const here = { ...windows, env: { LOCALAPPDATA: bad, SystemRoot: bad } };
    const task = entryFor(here, start(), 7);
    assert.equal(task.on[0]!.file, 'C:\\Windows\\System32\\schtasks.exe');
    assert.deepEqual(
      task.files.map((file) => path.win32.dirname(file.path)),
      Array(2).fill(statePaths(here.env, 'win32', here.home).stateDir),
    );
    assert.doesNotMatch(task.files.map((file) => file.text).join(), /attacker|relative/);
  }
});

test('a program that npx fetched is not put into the timer, also when our own copy has a fixed place', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world);
  Object.assign(timer, { from: '/home/ada/.npm/_npx/0a1b/node_modules/invitedhands' });
  const why = await new Timer(new Context(person.deps())).whyNot();
  assert.match(why ?? '', /started with npx/);
});

test('folders that a project moved are not written into the timer', async (t) => {
  const world = await World.create();
  const { person } = helper(t, world);
  const project = tempDir(t);
  mkdirSync(path.join(project, '.git'));
  person.env = { ...person.env, XDG_CONFIG_HOME: project, XDG_STATE_HOME: path.join(project, 'state') };
  const ours = new Timer(new Context(person.deps()));
  assert.match((await ours.whyNot()) ?? '', /XDG_CONFIG_HOME points into a project/);
  await ours.add(7);
  for (const file of ours.files) {
    assert.ok(!file.startsWith(project), file);
    assert.doesNotMatch(readFileSync(file, 'utf16le') + readFileSync(file, 'utf8'), new RegExp(project));
  }
});

test('folders inside the folder where the program was started are not taken, also without Git', async (t) => {
  const world = await World.create();
  const { person } = helper(t, world);
  const download = tempDir(t);
  const env = { ...person.env, XDG_CONFIG_HOME: download, XDG_STATE_HOME: path.join(download, 'state') };
  const ctx = new Context({ ...person.deps(), env, cwd: download });
  for (const file of Object.values(ctx.paths)) assert.ok(!file.startsWith(download), file);
  const ours = new Timer(ctx);
  assert.match((await ours.whyNot()) ?? '', /XDG_CONFIG_HOME points into a project/);
  await ours.add(7);
  for (const file of ours.files) assert.ok(!file.startsWith(download), file);
});

test('the timer of Windows takes no LOCALAPPDATA from a project', async (t) => {
  const world = await World.create();
  const { person } = helper(t, world);
  const home = 'C:\\Users\\a';
  const cwd = `${home}\\repo`;
  const env = { LOCALAPPDATA: `${cwd}\\.local` };
  for (const { path: file } of entryFor({ ...windows, env, home, cwd }, start(), 7).files)
    assert.ok(file.startsWith(`${home}\\AppData\\Local\\`), file);
  const ctx = new Context({ ...person.deps(), platform: 'win32', home, cwd, env });
  assert.match((await new Timer(ctx).whyNot()) ?? '', /LOCALAPPDATA points into a project/);
});

test('programs of the system are not led into the folder where we were started', async (t) => {
  const before = process.env.XDG_RUNTIME_DIR;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = before;
  });
  process.env.XDG_RUNTIME_DIR = path.join(process.cwd(), 'planted');
  const script = 'process.stdout.write(process.env.XDG_RUNTIME_DIR ?? "none")';
  const { out } = await thisSystem({}).run({ file: process.execPath, args: ['-e', script] });
  assert.equal(out, 'none');
});

test('the timer is told to let go also when the files of the entry are gone', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world);
  const ours = new Timer(new Context(person.deps()));
  await ours.add(7);
  for (const file of ours.files) rmSync(file);
  assert.ok(timer instanceof FakeTimer);
  timer.steps.length = 0;
  assert.equal(await ours.remove(), true);
  assert.equal(timer.known, false);
  assert.match(timer.steps.join('\n'), /disable|bootout|\/Delete/);
  assert.equal(await ours.remove(), false);
});

test('a folder with a sign that means something to a timer is refused and never guessed', async (t) => {
  for (const node of ['/a"b/node', '/a%h/node', '/a\nExecStart=/bin/sh/node'])
    assert.equal(oddName(start({ node })), node);
  assert.equal(oddName(start({ node: '/opt/my node$1/ä/node' })), null);
  const world = await World.create();
  const { person, timer } = helper(t, world);
  Object.assign(timer, { script: '/opt/100%/cli.js' });
  const why = await new Timer(new Context(person.deps())).whyNot();
  assert.match(why ?? '', /has a sign in its name that a timer would misunderstand/);
});

test('the checker of systemd has nothing to say about the entry', (t) => {
  const checker = '/usr/bin/systemd-analyze';
  if (!existsSync(checker)) return t.skip('there is no systemd here');
  const home = tempDir(t);
  // It looks whether the programs exist, so they have to. One has every sign that is allowed.
  const folder = path.join(home, 'my $HOME & \\ä');
  mkdirSync(folder);
  const script = path.join(folder, 'cli.js');
  writeFileSync(script, '');
  const entry = entryFor(
    { ...linux, home, env: { XDG_CONFIG_HOME: home } },
    start({ node: process.execPath, script, env: { PATH: `${folder}:/usr/bin` } }),
    7,
  );
  for (const { path: file, text } of entry.files) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const files = entry.files.map((file) => file.path);
  const out = execFileSync(checker, ['--user', '--man=no', 'verify', ...files], {
    env: { HOME: home, XDG_CONFIG_HOME: home, XDG_RUNTIME_DIR: home, PATH: '/usr/bin' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(out, '');
  return undefined;
});

test('an entry that the timer refuses leaves nothing, and nothing is written through a link', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world);
  const real = timer.run;
  timer.run = async (step) =>
    /\benable\b|^bootstrap|^\/Create/.test(step.args.join(' ')) ? { code: 1, out: '' } : real(step);
  const ours = new Timer(new Context(person.deps()));
  await assert.rejects(ours.add(7), /did not take the entry[\s\S]*Nothing of it was left behind/);
  assert.deepEqual(ours.files, []);

  timer.run = real;
  await ours.add(7);
  const file = ours.files[0]!;
  await ours.remove();
  const precious = path.join(person.home, 'precious');
  writeFileSync(precious, 'mine');
  symlinkSync(precious, file);
  await ours.add(7);
  assert.equal(readFileSync(precious, 'utf8'), 'mine');
  assert.ok(lstatSync(file).isFile(), 'the link itself was taken away');
});

test('an entry that does not go away is said, with the place where the person finds it', async (t) => {
  const world = await World.create();
  const { person, timer } = helper(t, world);
  const ours = new Timer(new Context(person.deps()));
  await ours.add(7);
  assert.ok(timer instanceof FakeTimer);
  const real = timer.run;
  timer.run = async (step) => {
    const answer = await real(step);
    timer.known = true;
    return answer;
  };
  await assert.rejects(ours.remove(), /did not let go of the entry\. Please remove it yourself: /);
});

test('no folder that a project can fill is taken over, and tools of the person are', (t) => {
  const home = tempDir(t);
  const folder = (...parts: string[]): string => {
    const at = path.join(home, ...parts);
    mkdirSync(at, { recursive: true });
    return at;
  };
  // Settings of the person in Git, and nvm, which is a Git project itself.
  folder('.git');
  folder('.nvm', '.git');
  folder('work', 'theirs', '.git');
  put(path.join(folder('downloads', 'zip'), '.envrc'), 'PATH_add bin\n');
  put(path.join(folder('envs', 'one'), 'pyvenv.cfg'), '');
  const link = path.join(home, 'bin');
  symlinkSync(folder('work', 'theirs', 'bin'), link, 'junction');
  for (const theirs of [
    folder('work', 'theirs', '.venv', 'bin'),
    folder('downloads', 'zip', 'bin'),
    folder('envs', 'one', 'bin'),
    link,
  ])
    assert.equal(isOfAProject(theirs, home), true, theirs);
  for (const own of [
    folder('.local', 'bin'),
    folder('.nvm', 'versions', 'node', 'v24', 'bin'),
    path.join(home, 'not-there'),
    '/usr/bin',
  ])
    assert.equal(isOfAProject(own, home), false, own);
});

test('the warning about our own database is left out, and every other one appears', () => {
  const quiet = new URL('../../src/quiet.ts', import.meta.url).href;
  const script = `import ${JSON.stringify(quiet)};
process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
process.emitWarning('Something else is new', 'ExperimentalWarning');
process.emitWarning('This goes away', 'DeprecationWarning');`;
  const { stderr } = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    encoding: 'utf8',
  });
  assert.doesNotMatch(stderr, /SQLite/);
  assert.match(stderr, /Something else is new/);
  assert.match(stderr, /This goes away/);
});
