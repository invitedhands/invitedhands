import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { builtInAdapters } from '../../src/adapters/index.ts';
import { boardOrigin } from '../../src/client.ts';
import { parseCommandLine } from '../../src/command.ts';
import { COMMANDS } from '../../src/main.ts';
import { statePaths } from '../../src/platform/index.ts';
import {
  cli,
  environment,
  homeDir,
  INIT,
  installAgent,
  installDocker,
  Person,
  reviewWaiting,
} from './helpers.ts';

/** Most commands run in this process, because each start of Node costs a second on a small computer. */
const piped = (person: Person, ...args: string[]) => person.run(args, [], false);

test('the real program sets up, reports, pauses and removes itself in a temporary home', async (t) => {
  const home = homeDir(t);
  // The container program of this computer may hold images of other tests, and `uninstall` would remove them.
  const env = { PATH: home, FORCE_COLOR: '3', CLICOLOR_FORCE: '1', TERM: 'xterm-256color' };
  const { config, configDir, stateDir } = statePaths(environment(home), process.platform, home);
  const steps: [string[], number, RegExp][] = [
    [[], 0, /New here\? .*invitedhands setup/],
    [['status'], 3, /not set up yet\.\nRun: invitedhands setup/],
    [INIT, 0, /Saved\./],
    [['stop'], 0, /Stopped/],
    [['status'], 0, /You stopped everything\./],
    [['work'], 4, /You stopped everything/],
    [['uninstall', '--yes'], 0, /Removed \d+ files/],
  ];
  for (const [args, expected, message] of steps) {
    const { code, out, err } = await cli(home, args, { env });
    assert.equal(code, expected, `${args.join(' ')}\n${out}${err}`);
    assert.match(out + err, message);
    assert.doesNotMatch(out + err, /\u001b/, 'no colour or cursor movement');
    if (args === INIT) assert.ok(existsSync(config), 'in the temporary home and nowhere else');
    if (code !== 0) assert.equal(out, '', 'problems go to standard error');
  }
  assert.ok(!existsSync(configDir) && !existsSync(stateDir));
});

test('every command explains itself without being set up and without writing anything', async (t) => {
  const person = new Person(t, 'ada');
  const overview = (await piped(person)).text;
  for (const { name } of COMMANDS) {
    // `schedule` is in the list as soon as a version can do it, see `background.test.ts`.
    assert.equal(overview.includes(`  ${name} `), name !== 'schedule', `${name} in the overview`);
    const { code, text } = await piped(person, name, '--help');
    assert.equal(code, 0);
    assert.match(text, new RegExp(`^invitedhands ${name}: [\\s\\S]*Usage:\\n {2}invitedhands ${name}`));
  }
  assert.ok(!existsSync(person.paths.configDir) && !existsSync(person.paths.stateDir));
});

test('a report of a mistake can say which version it was', async (t) => {
  const person = new Person(t, 'ada');
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const args of ['--version', '-v', 'version'])
    assert.deepEqual(await piped(person, args), { code: 0, text: `invitedhands ${version}\n` });
  assert.match((await piped(person, 'help')).text, /invitedhands --version/);
  const here = `version ${version}, on ${process.platform} ${process.arch}`;
  assert.match((await piped(person, 'doctor', '--offline')).text, new RegExp(`^OK: InvitedHands: ${here}\n`));
  assert.ok((await piped(person, 'doctor', '--offline', '--json')).text.includes(here));
  assert.ok(!existsSync(person.paths.configDir) && !existsSync(person.paths.stateDir), 'nothing is written');
  await piped(person, ...INIT);
  assert.match(
    (await piped(person, 'status', '--offline')).text,
    new RegExp(`\nInvitedHands, ${here}\\.\n$`),
  );
});

test('wrong usage and missing setup have their own exit codes and say what to do', async (t) => {
  const person = new Person(t, 'ada');
  const cases: [string[], number, RegExp][] = [
    [['fly'], 2, /There is no command "fly"/],
    [['status', '--fast'], 2, /--fast[\s\S]*status --help/],
    [['projects', 'dance'], 2, /cannot do "dance"\. Choose one of: list, add/],
    [['verify'], 2, /needs to know more[\s\S]*invitedhands verify <evidence\.json>/],
    [['stop', 'now'], 2, /does not know what to do with "now"[\s\S]*invitedhands stop\n/],
    [['work'], 3, /invitedhands setup/],
    [['setup'], 2, /need a terminal/],
  ];
  for (const [args, expected, message] of cases) {
    const { code, text } = await piped(person, ...args);
    assert.equal(code, expected, args.join(' '));
    assert.match(text, message);
  }
});

test('setup in a script assumes nothing: what is not allowed stays off', async (t) => {
  const person = new Person(t, 'ada');
  const without = (...left: string[]) => INIT.filter((arg) => !left.includes(arg));
  assert.equal((await piped(person, ...without('--yes'))).code, 2);
  const unknown = await piped(person, ...INIT.map((arg) => (arg === 'claude-code' ? 'codex' : arg)));
  assert.equal(unknown.code, 2);
  assert.ok(!existsSync(person.paths.config));

  await piped(person, ...without('--allow-network', '--allow-agent-use', '--allow-attribution'));
  assert.deepEqual(person.config().consent, {
    ...{ network: null, agent_use: null, attribution: null, unattended: null, github_login: null },
  });
  assert.match(
    (await piped(person, 'status', '--offline')).text,
    /Only tests can be run here, because you have not/,
  );
  const { code, text } = await piped(person, 'work');
  assert.equal(code, 4);
  assert.match(text, /you have not agreed to: contacting the board, showing your GitHub name/);
});

test('setup at a terminal asks, summarises and saves only after a yes', async (t) => {
  const person = new Person(t, 'ada');
  installDocker(person.home);
  installAgent(person.home);
  const answer = (last: RegExp) =>
    person.run(
      ['setup'],
      [
        [/What the AI sees[\s\S]*Let Claude Code help open source\?/, { pick: /details first/ }],
        [/1 of 4\. Whom would you like to help/, { pick: /Wherever help is needed/ }],
        [/2 of 4\. How would you like to help[\s\S]*Press Enter for the marked ones/, ''],
        [/3 of 4/, { pick: /Two, at most 20/ }],
        [
          /at most two jobs a week, 20 minutes each[\s\S]*Your GitHub name is public[\s\S]*4 of 4\. Is this right\?/,
          { pick: last },
        ],
      ],
    );
  assert.equal((await answer(/Stop without/)).code, 5);
  assert.ok(!existsSync(person.paths.config));
  const { code, text } = await answer(/Yes, start/);
  assert.equal(code, 0, text);
  assert.match(text, /There is no noticeboard yet that hands out work, so no job can come for now\./);
  assert.doesNotMatch(text, /Read on/, 'somebody took it for an answer');
  const { budget, consent, schedule } = person.config();
  assert.deepEqual([budget.max_jobs_per_week, schedule.enabled], [2, false]);
  assert.ok(consent.network && consent.attribution && consent.agent_use);
});

test('without an assistant that can work, setup says which one can, and saves the rest', async (t) => {
  const person = new Person(t, 'ada', { runner: { adapters: async () => builtInAdapters() } });
  installAgent(person.home, 'codex');
  const { code, text } = await person.run(
    ['setup'],
    [
      [/1 of 4/, { pick: /Wherever help is needed/ }],
      [/2 of 4[\s\S]*such as 1 2:/, ''],
      [/3 of 4/, { pick: /Two, at most 20/ }],
      [
        /today: Claude Code\.[\s\S]*No assistant that can do the work is here yet, so no job can start[\s\S]*4 of 4\. Is this right\?/,
        { pick: /Yes, save it/ },
      ],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /Codex CLI cannot work here yet\. [\s\S]*To ask for it, [\s\S]*today: Claude Code\./);
  assert.equal(person.config().adapter, null);
  // Nothing there to connect to, so nobody is sent to a command that cannot help.
  assert.match(text, /There is no noticeboard yet/);
  assert.doesNotMatch((await person.run(['status'])).text, /To connect/);
  const doctor = await person.run(['doctor', '--offline']);
  assert.match(doctor.text, /There is no noticeboard yet/);
  assert.doesNotMatch(doctor.text, /To connect/);
});

test('the list of assistants promises no work by itself while this version does not offer it', async (t) => {
  const person = new Person(t, 'ada', { runner: { adapters: async () => builtInAdapters() } });
  const { text } = await person.run(['assistants']);
  assert.match(text, /^Claude Code [\s\S]*?By itself: not switched on in this version$/m);
  assert.match(text, /^Codex CLI [\s\S]*?By itself: no$/m);
});

test('a value may start with a dash', () => {
  const parsed = parseCommandLine(['connect', '--login', '-a_b', '--board', 'x'], COMMANDS);
  assert.ok(parsed.kind === 'run');
  assert.deepEqual([parsed.args.text('login'), parsed.args.text('board')], ['-a_b', 'x']);
  assert.throws(() => parseCommandLine(['connect', '--login', '--board', 'x'], COMMANDS), /--login/);
  assert.throws(() => parseCommandLine(['connect', '--login'], COMMANDS), /--login/);
});

test('nothing runs by itself, and asking for it says why not', async (t) => {
  const person = new Person(t, 'ada');
  await piped(person, ...INIT);
  assert.match((await piped(person, 'schedule')).text, /This computer asks you before each job\./);
  const { code, text } = await piped(person, 'schedule', 'on');
  assert.equal(code, 4);
  assert.match(text, /needs a person at a terminal\. There is no option that answers for you/);
  assert.equal(person.config().schedule.enabled, false);
});

test('a board address must be encrypted, except on this computer', async (t) => {
  const person = new Person(t, 'ada');
  for (const [address, code] of [
    ['http://board.example', 2],
    ['https://user:secret@board.example', 2],
    ['ftp://board.example', 2],
    ['http://127.0.0.1:8787', 0],
    ['https://board.example', 0],
  ] as const) {
    const { code: found, text } = await piped(person, ...INIT, '--board', address);
    assert.equal(found, code, address);
    if (code !== 0)
      assert.doesNotMatch(text, /https:\/\/\w/, 'no example that somebody takes for the answer');
  }
});

test('an address without its beginning is understood: this computer without encryption, all others with it', () => {
  for (const [typed, origin] of [
    ['127.0.0.1:56633', 'http://127.0.0.1:56633'],
    ['localhost:3000', 'http://localhost:3000'],
    ['[::1]:3000', 'http://[::1]:3000'],
    ['board.example', 'https://board.example'],
    [' board.example:8443/ ', 'https://board.example:8443'],
    ['127.0.0.1.board.example', 'https://127.0.0.1.board.example'],
  ] as const)
    assert.equal(boardOrigin(typed), origin);
  for (const wrong of [
    'the noticeboard',
    'javascript:alert(1)',
    'ada:secret@127.0.0.1',
    '',
    'http://board.example',
  ])
    assert.throws(() => boardOrigin(wrong), TypeError, wrong);
});

test('reminders are about the questions of an assistant, and a person can switch them off and on', async (t) => {
  const person = new Person(t, 'ada');
  await piped(person, ...INIT);
  assert.match((await person.run(['reminders'])).text, /are on\. Your assistant may ask[\s\S]*reminders off/);
  assert.match((await person.run(['reminders', 'off'])).text, /are off\. Nobody asks you/);
  assert.match((await person.run(['reminders'])).text, /are off/);
  assert.match((await person.run(['reminders', 'on'])).text, /are on/);
});

test('changes are shown in the chat only after a person switched that on', async (t) => {
  const { person } = await reviewWaiting(t);
  assert.equal(person.config().read_in_chat, false);
  assert.match((await person.run(['read-in-chat'])).text, /browser[\s\S]*read-in-chat on/);
  assert.match((await person.run(['read-in-chat', 'on'])).text, /steer what it says[\s\S]*shown in the chat/);
  assert.equal(person.config().read_in_chat, true);
  assert.match((await person.run(['status'])).text, /shown in the chat of your assistant/);
  await person.run(['read-in-chat', 'off']);
  assert.equal(person.config().read_in_chat, false);
});
